import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_CHECK_EVERY_MS,
  CHECK_TIMEOUT_MS,
  DOWNLOAD_IDLE_MS,
  FIRST_CHECK_DELAY_MS,
  MANUAL_CHECK_GAP_MS,
  RETRY_AFTER_FAILURE_MS,
  compareVersions,
  type UpdateStatus
} from '@shared/updates'
import { UpdateService, type CancelToken, type UpdateMemory, type UpdaterLike } from './updates'

class FakeToken implements CancelToken {
  cancelled = false
  onCancel: (() => void) | null = null
  cancel(): void {
    this.cancelled = true
    this.onCancel?.()
  }
}

/** Stands in for electron-updater: answers checks and downloads as each test says. */
class FakeUpdater implements UpdaterLike {
  current = '1.6.0'
  latest = '1.6.0'
  check: 'answer' | 'hold' | 'fail' = 'answer'
  download: 'finish' | 'hold' | 'damaged' = 'finish'
  checks = 0
  downloads = 0
  installs: Array<[boolean, boolean]> = []
  token: FakeToken | null = null
  /** answers for held checks */
  held: Array<() => void> = []
  private progress: ((p: number) => void) | null = null

  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null> {
    this.checks++
    const answer = { isUpdateAvailable: compareVersions(this.latest, this.current) > 0, updateInfo: { version: this.latest } }
    if (this.check === 'fail') return Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED'))
    if (this.check === 'hold') return new Promise((resolve) => this.held.push(() => resolve(answer)))
    return Promise.resolve(answer)
  }

  downloadUpdate(token: CancelToken): Promise<unknown> {
    this.downloads++
    const t = token as FakeToken
    this.token = t
    return new Promise((resolve, reject) => {
      t.onCancel = () => reject(Object.assign(new Error('cancelled'), { name: 'CancellationError' }))
      if (this.download === 'finish') {
        this.progress?.(42)
        resolve(['installer.exe'])
      } else if (this.download === 'damaged') {
        reject(Object.assign(new Error('sha512 checksum mismatch'), { code: 'ERR_CHECKSUM_MISMATCH' }))
      }
    })
  }

  install(isSilent: boolean, isForceRunAfter: boolean): boolean {
    this.installs.push([isSilent, isForceRunAfter])
    return true
  }

  onProgress(listener: (percent: number) => void): void {
    this.progress = listener
  }

  emitProgress(p: number): void {
    this.progress?.(p)
  }
}

interface SetupOptions {
  memory?: Partial<UpdateMemory>
  online?: boolean
  auto?: boolean
  current?: string
  noUpdater?: boolean
}

function setup(o: SetupOptions = {}) {
  const updater = new FakeUpdater()
  updater.current = o.current ?? '1.6.0'
  const settings = { online: o.online ?? true, auto: o.auto ?? true }
  const statuses: UpdateStatus[] = []
  const kept: { memory: UpdateMemory | null } = { memory: null }
  let quits = 0
  const svc = new UpdateService({
    updater: o.noUpdater ? null : updater,
    current: o.current ?? '1.6.0',
    online: () => settings.online,
    autoUpdate: () => settings.auto,
    memory: {
      load: () => o.memory ?? {},
      save: (m) => {
        kept.memory = { ...m }
      }
    },
    newToken: () => new FakeToken(),
    quit: () => {
      quits++
    },
    onStatus: (s) => statuses.push(s)
  })
  return { svc, updater, settings, statuses, kept, quits: () => quits }
}

/** let promise callbacks run */
const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-13T10:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('updates: the schedule (D214)', () => {
  it('a copy that isn’t installed has nothing to update', async () => {
    const { svc } = setup({ noUpdater: true })
    svc.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS * 2)
    expect(svc.status().state).toBe('unavailable')
    expect((await svc.check(true)).state).toBe('unavailable')
    expect(svc.quitting()).toBe(false)
  })

  it('checks 30 s after launch, then not again within four hours; a restart keeps that time', async () => {
    const { svc, updater, kept } = setup()
    svc.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1)
    expect(updater.checks).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checks).toBe(1)
    expect(svc.status()).toMatchObject({ state: 'upToDate', checkedAt: Date.now() })
    expect(kept.memory).toMatchObject({ lastCheckAt: Date.now(), seen: '1.6.0', ranVersion: '1.6.0' })
    await vi.advanceTimersByTimeAsync(AUTO_CHECK_EVERY_MS - 20 * 60_000)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(updater.checks).toBe(2)
    svc.stop()

    // after a restart a minute later: the last answer stands, nothing is sent
    const again = setup({ memory: { ...kept.memory!, lastCheckAt: Date.now() - 60_000 } })
    expect(again.svc.status().state).toBe('upToDate')
    again.svc.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS * 4)
    expect(again.updater.checks).toBe(0)
    again.svc.stop()
  })

  it('sends nothing with the online switch off; Check now says so', async () => {
    const { svc, updater, settings } = setup({ online: false })
    svc.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS * 2)
    expect(updater.checks).toBe(0)
    expect(await svc.check(true)).toMatchObject({ state: 'error', error: 'offline' })
    expect(updater.checks).toBe(0)
    // switched on: the note goes and the check that is due runs
    settings.online = true
    svc.settingsChanged()
    await flush()
    expect(updater.checks).toBe(1)
    expect(svc.status().state).toBe('upToDate')
    svc.stop()
  })

  it('with Update automatically off nothing checks by itself, but Check now does', async () => {
    const { svc, updater } = setup({ auto: false })
    svc.start()
    await vi.advanceTimersByTimeAsync(AUTO_CHECK_EVERY_MS * 2)
    expect(updater.checks).toBe(0)
    expect((await svc.check(true)).state).toBe('upToDate')
    expect(updater.checks).toBe(1)
    svc.stop()
  })

  it('Check now right after a check answers with it, and two checks never run at once', async () => {
    const { svc, updater } = setup()
    await svc.check(true)
    await svc.check(true)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(MANUAL_CHECK_GAP_MS)
    await svc.check(true)
    expect(updater.checks).toBe(2)
    updater.check = 'hold'
    await vi.advanceTimersByTimeAsync(MANUAL_CHECK_GAP_MS)
    void svc.check(true)
    void svc.check(true)
    void svc.check(false)
    await flush()
    expect(updater.checks).toBe(3)
    expect(svc.status().state).toBe('checking')
  })

  it('a check gives up after 20 s, and a failed one is tried again after half an hour', async () => {
    const { svc, updater } = setup()
    updater.check = 'hold'
    svc.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    expect(svc.status().state).toBe('checking')
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS)
    expect(svc.status()).toMatchObject({ state: 'error', error: 'timeout' })
    updater.check = 'answer'
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_FAILURE_MS - 60_000)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(updater.checks).toBe(2)
    expect(svc.status().state).toBe('upToDate')
    svc.stop()
  })

  it('no connection is told as such', async () => {
    const { svc, updater } = setup()
    updater.check = 'fail'
    expect(await svc.check(true)).toMatchObject({ state: 'error', error: 'network' })
  })
})

describe('updates: download and install (D215)', () => {
  it('a newer version downloads in the background, then installs silently when the app closes', async () => {
    const { svc, updater, statuses } = setup()
    updater.latest = '1.6.1'
    await svc.check(true)
    await flush()
    expect(statuses.map((s) => s.state)).toEqual(['checking', 'downloading', 'downloading', 'ready'])
    expect(statuses.find((s) => s.percent === 42)?.version).toBe('1.6.1')
    expect(svc.status()).toMatchObject({ state: 'ready', version: '1.6.1' })
    // a ready update isn't checked again
    await svc.check(true)
    expect(updater.checks).toBe(1)
    expect(svc.quitting()).toBe(true)
    expect(updater.installs).toEqual([[true, false]])
  })

  it('Restart now closes the app, and the install opens it again', async () => {
    const { svc, updater, quits } = setup()
    svc.restart()
    expect(quits()).toBe(0)
    updater.latest = '1.7.0'
    await svc.check(true)
    await flush()
    svc.restart()
    expect(quits()).toBe(1)
    svc.quitting()
    expect(updater.installs).toEqual([[true, true]])
  })

  it('nothing installs while Windows shuts down or signs out', async () => {
    const { svc, updater } = setup()
    updater.latest = '1.6.1'
    await svc.check(true)
    await flush()
    svc.sessionEnding()
    expect(svc.quitting()).toBe(false)
    expect(updater.installs).toEqual([])
  })

  it('a download that stalls for a minute stops; progress keeps it going', async () => {
    const { svc, updater } = setup()
    updater.latest = '1.6.1'
    updater.download = 'hold'
    await svc.check(true)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS - 10_000)
    updater.emitProgress(30.7)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_IDLE_MS - 10_000)
    expect(svc.status()).toMatchObject({ state: 'downloading', percent: 30 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(updater.token?.cancelled).toBe(true)
    expect(svc.status()).toMatchObject({ state: 'error', error: 'timeout' })
    expect(svc.quitting()).toBe(false)
  })

  it('a damaged download is never installed', async () => {
    const { svc, updater } = setup()
    updater.latest = '1.6.1'
    updater.download = 'damaged'
    await svc.check(true)
    await flush()
    expect(svc.status()).toMatchObject({ state: 'error', error: 'damaged' })
    expect(svc.quitting()).toBe(false)
    expect(updater.installs).toEqual([])
  })

  it('turning Update automatically off stops a download and forgets a ready one; on again picks it up', async () => {
    const { svc, updater, settings } = setup()
    updater.latest = '1.6.1'
    updater.download = 'hold'
    await svc.check(true)
    settings.auto = false
    svc.settingsChanged()
    await flush()
    expect(updater.token?.cancelled).toBe(true)
    expect(svc.status().state).toBe('idle')

    // on again: the version seen is newer than this one, so it is fetched now
    updater.download = 'finish'
    settings.auto = true
    svc.settingsChanged()
    await flush()
    expect(svc.status().state).toBe('ready')
    settings.auto = false
    svc.settingsChanged()
    expect(svc.status().state).toBe('idle')
    expect(svc.quitting()).toBe(false)

    // and again: back now (electron-updater finds it in its download cache)
    settings.auto = true
    svc.settingsChanged()
    await flush()
    expect(svc.status()).toMatchObject({ state: 'ready', version: '1.6.1' })
    expect(updater.downloads).toBe(3)
  })

  it('the online switch going off stops a download, but a downloaded update stays', async () => {
    const { svc, updater, settings } = setup()
    updater.latest = '1.6.1'
    updater.download = 'hold'
    await svc.check(true)
    settings.online = false
    svc.settingsChanged()
    await flush()
    expect(svc.status().state).toBe('idle')

    settings.online = true
    svc.settingsChanged()
    updater.download = 'finish'
    await flush()
    expect(svc.status().state).toBe('ready')
    settings.online = false
    svc.settingsChanged()
    expect(svc.status().state).toBe('ready')
    expect(svc.quitting()).toBe(true)
  })

  it('an answer that comes after a stop is dropped', async () => {
    const { svc, updater, settings } = setup()
    updater.latest = '1.6.1'
    updater.check = 'hold'
    void svc.check(true)
    await flush()
    settings.auto = false
    svc.settingsChanged()
    updater.held.forEach((answer) => answer())
    await flush()
    expect(svc.status().state).toBe('idle')
    expect(updater.downloads).toBe(0)
  })
})

describe('updates: after an update (D217)', () => {
  it('says once which version this is now', () => {
    const { svc, kept } = setup({ memory: { ranVersion: '1.5.0' } })
    expect(svc.status().updatedFrom).toBe('1.5.0')
    expect(kept.memory?.ranVersion).toBe('1.6.0')
    expect(setup({ memory: { ranVersion: '1.6.0' } }).svc.status().updatedFrom).toBeNull()
    expect(setup({ memory: { ranVersion: '1.7.0' } }).svc.status().updatedFrom).toBeNull()
    expect(setup().svc.status().updatedFrom).toBeNull()
  })
})
