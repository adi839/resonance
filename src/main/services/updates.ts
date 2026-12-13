import {
  CHECK_TIMEOUT_MS,
  DOWNLOAD_IDLE_MS,
  FIRST_CHECK_DELAY_MS,
  MANUAL_CHECK_GAP_MS,
  TICK_MS,
  autoCheckDue,
  classifyUpdateError,
  compareVersions,
  type UpdateError,
  type UpdateStatus
} from '@shared/updates'

/** What the service needs from electron-updater (main/updater.ts), so tests can stand in for it. */
export interface UpdaterLike {
  /** null when the updater is not active */
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>
  /** resolves once the installer is downloaded (or found in its cache) and matches its SHA-512 */
  downloadUpdate(token: CancelToken): Promise<unknown>
  /** run the downloaded installer (silently); false when there is none */
  install(isSilent: boolean, isForceRunAfter: boolean): boolean
  onProgress(listener: (percent: number) => void): void
}

export interface CancelToken {
  cancel(): void
}

/** What is kept between launches (kv "updates"). */
export interface UpdateMemory {
  /** the last check that reached GitHub */
  lastCheckAt: number | null
  /** the newest version it saw */
  seen: string | null
  /** the version that ran last, to say once that the app was updated */
  ranVersion: string | null
}

export interface UpdateServiceOptions {
  /** null: not an installed copy, nothing to update */
  updater: UpdaterLike | null
  current: string
  /** the online switch */
  online: () => boolean
  /** "Update automatically" */
  autoUpdate: () => boolean
  memory: { load(): Partial<UpdateMemory>; save(m: UpdateMemory): void }
  newToken: () => CancelToken
  /** quit the app: Restart now */
  quit: () => void
  onStatus: (s: UpdateStatus) => void
  now?: () => number
  firstCheckDelayMs?: number
}

class Timeout extends Error {
  constructor() {
    super('timed out')
    this.name = 'Timeout'
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Timeout()), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/**
 * Updates (D213–D218): checks the app's GitHub releases now and then, downloads a newer version in the
 * background and installs it when the app closes, after everything else is saved. The network rules hold:
 * nothing happens with the online switch off; a check gives up after 20 s, a download when no data arrives
 * for 60 s; automatic checks run at most every four hours (the time is kept), "Check now" shortly after a check
 * answers with its result, and the downloaded installer is kept until it is installed.
 */
export class UpdateService {
  private status_: UpdateStatus
  private mem: UpdateMemory
  private now: () => number
  /** a check or download in progress */
  private busy = false
  /** bumped to drop a check or download that was stopped */
  private gen = 0
  private token: CancelToken | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private idleFired = false
  private failedAt: number | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private relaunch = false
  private ending = false
  private wasOnline: boolean
  private wasAuto: boolean

  constructor(private o: UpdateServiceOptions) {
    this.now = o.now ?? Date.now
    const kept = o.memory.load()
    this.mem = { lastCheckAt: kept.lastCheckAt ?? null, seen: kept.seen ?? null, ranVersion: kept.ranVersion ?? null }
    const updatedFrom = this.mem.ranVersion && compareVersions(o.current, this.mem.ranVersion) > 0 ? this.mem.ranVersion : null
    // the last check's answer stands until the next one, unless it saw a newer version (that one resumes)
    const upToDate = this.mem.lastCheckAt != null && (!this.mem.seen || compareVersions(this.mem.seen, o.current) <= 0)
    this.status_ = {
      state: !o.updater ? 'unavailable' : upToDate ? 'upToDate' : 'idle',
      current: o.current,
      version: null,
      percent: null,
      checkedAt: this.mem.lastCheckAt,
      error: null,
      updatedFrom
    }
    if (this.mem.ranVersion !== o.current) {
      this.mem.ranVersion = o.current
      this.save()
    }
    this.wasOnline = o.online()
    this.wasAuto = o.autoUpdate()
    o.updater?.onProgress((p) => this.onProgress(p))
  }

  status(): UpdateStatus {
    return this.status_
  }

  /** The automatic checks: the first one a little after launch, then whenever one is due. */
  start(): void {
    if (!this.o.updater || this.startTimer || this.tickTimer) return
    this.startTimer = setTimeout(() => {
      this.startTimer = null
      this.tick()
      this.tickTimer = setInterval(() => this.tick(), TICK_MS)
    }, this.o.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS)
  }

  stop(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.startTimer = null
    this.tickTimer = null
    this.halt()
  }

  /** "Check now", or an automatic check. Resolves once the check is answered (a download goes on by itself). */
  async check(manual: boolean): Promise<UpdateStatus> {
    const updater = this.o.updater
    if (!updater || this.busy || this.status_.state === 'ready') return this.status_
    if (!this.o.online()) {
      if (manual) this.set({ state: 'error', error: 'offline', version: null, percent: null })
      return this.status_
    }
    if (!manual && !this.o.autoUpdate()) return this.status_
    const last = this.mem.lastCheckAt
    if (manual && this.status_.state === 'upToDate' && last != null && this.now() - last >= 0 && this.now() - last < MANUAL_CHECK_GAP_MS) {
      return this.status_
    }
    const gen = ++this.gen
    this.busy = true
    this.set({ state: 'checking', error: null, version: null, percent: null })
    let found: { isUpdateAvailable: boolean; updateInfo: { version: string } } | null
    try {
      found = await withTimeout(updater.checkForUpdates(), CHECK_TIMEOUT_MS)
      if (!found) throw new Error('the updater is not active')
    } catch (e) {
      if (gen === this.gen) this.fail(e instanceof Timeout ? 'timeout' : classifyUpdateError(e))
      return this.status_
    }
    if (gen !== this.gen) return this.status_
    const at = this.now()
    this.mem.lastCheckAt = at
    this.mem.seen = found.updateInfo.version
    this.save()
    this.failedAt = null
    if (!found.isUpdateAvailable) {
      this.busy = false
      this.set({ state: 'upToDate', checkedAt: at })
      return this.status_
    }
    this.set({ state: 'downloading', version: found.updateInfo.version, percent: 0, checkedAt: at })
    void this.download(gen)
    return this.status_
  }

  /** Restart now: close the app (everything saved first), install the update and open the app again. */
  restart(): void {
    if (this.status_.state !== 'ready') return
    this.relaunch = true
    this.o.quit()
  }

  /**
   * The app is closing, its player state saved and its database closed: a downloaded update installs now,
   * silently (it opens the app again after Restart now). Not while Windows itself shuts down or signs out.
   */
  quitting(): boolean {
    if (!this.o.updater || this.status_.state !== 'ready' || this.ending) return false
    return this.o.updater.install(true, this.relaunch)
  }

  /** Windows is shutting down or signing out: an installer could be stopped half way, so none runs. */
  sessionEnding(): void {
    this.ending = true
  }

  /**
   * Settings changed. The online switch going off stops a check or download (a downloaded update needs no
   * network and stays); "Update automatically" going off also forgets a downloaded one; either going on runs a
   * check that is due.
   */
  settingsChanged(): void {
    const online = this.o.online()
    const auto = this.o.autoUpdate()
    const wasOnline = this.wasOnline
    const wasAuto = this.wasAuto
    this.wasOnline = online
    this.wasAuto = auto
    if (!this.o.updater) return
    if (online && this.status_.state === 'error' && this.status_.error === 'offline') this.set({ state: 'idle', error: null })
    if (wasAuto && !auto) {
      this.halt()
      if (this.status_.state === 'ready') this.set({ state: 'idle', version: null, percent: null })
    } else if (wasOnline && !online) {
      this.halt()
    } else if (online && auto && (!wasOnline || !wasAuto) && this.startTimer == null) {
      this.tick()
    }
  }

  private tick(): void {
    if (this.busy || this.status_.state === 'ready' || !this.o.online() || !this.o.autoUpdate()) return
    const due = autoCheckDue({ now: this.now(), lastCheckAt: this.mem.lastCheckAt, failedAt: this.failedAt, seen: this.mem.seen, current: this.o.current })
    if (due) void this.check(false)
  }

  private async download(gen: number): Promise<void> {
    const token = this.o.newToken()
    this.token = token
    this.idleFired = false
    this.armIdle()
    try {
      await this.o.updater!.downloadUpdate(token)
      if (gen !== this.gen) return
      this.busy = false
      this.set({ state: 'ready', percent: 100, error: null })
    } catch (e) {
      if (gen !== this.gen) return
      this.fail(this.idleFired ? 'timeout' : classifyUpdateError(e))
    } finally {
      if (gen === this.gen) {
        this.token = null
        this.disarmIdle()
      }
    }
  }

  private onProgress(percent: number): void {
    if (this.status_.state !== 'downloading') return
    this.armIdle()
    const p = Math.max(0, Math.min(99, Math.floor(percent)))
    if (p !== this.status_.percent) this.set({ percent: p })
  }

  private armIdle(): void {
    this.disarmIdle()
    this.idleTimer = setTimeout(() => {
      this.idleFired = true
      this.token?.cancel()
    }, DOWNLOAD_IDLE_MS)
  }

  private disarmIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private fail(error: UpdateError): void {
    this.busy = false
    this.failedAt = this.now()
    this.set({ state: 'error', error, percent: null })
  }

  /** Stop a check or download in progress; its late answer is dropped. */
  private halt(): void {
    this.gen++
    this.token?.cancel()
    this.token = null
    this.disarmIdle()
    if (this.busy) {
      this.busy = false
      this.set({ state: 'idle', version: null, percent: null, error: null })
    }
  }

  private set(patch: Partial<UpdateStatus>): void {
    this.status_ = { ...this.status_, ...patch }
    this.o.onStatus(this.status_)
  }

  private save(): void {
    try {
      this.o.memory.save(this.mem)
    } catch {
      // the schedule still works for this session
    }
  }
}
