import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { link, mkdir, rename, rm, stat, statfs, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseFile } from 'music-metadata'
import { tagTempName } from '@shared/core/audioFormats'
import { normalize } from '@shared/core/normalize'
import { AUTO_MATCH, REVIEW_MATCH, scoreMatch } from '@shared/core/playlistMatch'
import {
  FREE_MAX_CANDIDATES,
  FREE_MAX_DOWNLOADS,
  FREE_MAX_FILE_BYTES,
  FREE_MAX_SEARCH,
  safeFileName,
  type FreeCandidate,
  type FreeDownloadError,
  type FreeDownloadOutcome,
  type FreeDownloadPick,
  type FreeDownloadsStatus,
  type FreeMatch,
  type FreeSearchResult,
  type FreeSourceId
} from '@shared/freeDownloads'
import type { ImportItem } from '@shared/playlists'
import type { CcMixterClient } from '../net/ccmixter'
import type { IaItem, IaTrack, InternetArchiveClient } from '../net/internetArchive'
import { DownloadCancelled, NetError, OfflineError, type DownloadOptions } from '../net/netClient'

/**
 * Free, legal downloads for playlist placeholders (D186–D195).
 * - **search**: placeholders are grouped by artist; the Internet Archive and ccMixter are asked once per artist
 *   (in parallel, each paced by NetClient), and what they hold is scored against each placeholder with the
 *   import matcher (D76). Nothing is downloaded.
 * - **start**: only picks the user confirmed, by key from the latest search; addresses never come from the
 *   renderer (D191). One file at a time: a temp name in the target folder, the size limit, a check that the
 *   file is audio of the expected kind, then a new name next to it; an existing file is never replaced.
 * - the download folder becomes a music folder; once the scanner has indexed a file, the placeholder it was
 *   picked for points at it (`bindPending`), whatever the matcher would have scored.
 */

export interface Placeholder extends ImportItem {
  entryId: number
}

/** A candidate with what only main keeps: where it downloads from and its pages. */
interface Found extends FreeCandidate {
  url: string
  pageUrl: string
  licenseUrl: string | null
}

export interface FreeDownloadDeps {
  net: { download(url: string, dest: string, o: DownloadOptions): Promise<{ bytes: number; type: string | null }> }
  archive: InternetArchiveClient | null
  ccmixter: CcMixterClient | null
  /** online features and the free downloads switch are both on */
  enabled: () => boolean
  lossless: () => boolean
  folder: () => string
  placeholders: (entryIds: number[]) => Placeholder[]
  /** the folder exists and is one of the music folders (watched) */
  ensureFolder: (dir: string) => Promise<void>
  /** have the scanner read these new files */
  rescan: (paths: string[]) => void
  trackIdByPath: (path: string) => number | null
  /** point placeholders at songs: [entryId, trackId] */
  fill: (pairs: [number, number][]) => void
  onStatus: (s: FreeDownloadsStatus) => void
  /** is this file audio of this kind? (music-metadata by default) */
  verify?: (path: string, ext: string) => Promise<boolean>
  /** free space on the disk holding `dir`, in bytes (null: unknown) */
  freeBytes?: (dir: string) => Promise<number | null>
  log?: (msg: string) => void
}

interface QueueItem {
  found: Found
  entryIds: number[]
}

interface Batch {
  running: boolean
  done: number
  total: number
  title: string | null
  received: number
  size: number | null
  outcomes: FreeDownloadOutcome[]
}

/** groups of artists asked about all their items at once; more than this and each song is searched for */
const FEW_ITEMS = 6
/** items fetched per song when an artist has many (a band's concerts) */
const ITEMS_PER_SONG = 3
/** leave this much room on the disk */
const DISK_MARGIN = 64 * 1024 * 1024
/** a downloaded file the scanner never indexes is forgotten after this long */
const PENDING_TTL_MS = 30 * 60_000
const VARIOUS = new Set(['various artists', 'various', 'va', 'unknown artist', 'unknown'])
/** parts of a song a candidate's title may be, which the placeholder isn't (never ticked by default) */
const PARTS = /\b(a ?cappella|acapella|stems?|samples?|loops?|vocals? only|preview|instrumental|karaoke|remix|mix)\b/

const CONTAINERS: Record<string, RegExp> = {
  mp3: /mpeg/i,
  flac: /flac/i,
  ogg: /ogg/i,
  opus: /ogg|opus/i,
  m4a: /m4a|mp4|isom|iso\d|mp42|aac/i
}

/** music-metadata says the file is audio of this kind, with a length. */
export async function verifyAudio(path: string, ext: string): Promise<boolean> {
  try {
    const meta = await parseFile(path, { duration: true, skipCovers: true })
    const container = `${meta.format.container ?? ''} ${meta.format.codec ?? ''}`
    return (meta.format.duration ?? 0) > 1 && (CONTAINERS[ext]?.test(container) ?? false)
  } catch {
    return false
  }
}

async function diskFree(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/**
 * The artist to search for: the first credited one, without "feat." guests. "A & B" and "AC/DC" stay whole:
 * often one band.
 */
export function searchArtist(artist: string | null): string | null {
  if (!artist) return null
  const main = artist
    .replace(/\s(feat\.?|ft\.?|featuring|with)\s.+$/i, '')
    .split(/\s*[,;]\s*/)[0]
    .trim()
  const n = normalize(main)
  return n && !VARIOUS.has(n) ? main : null
}

class NotAudio extends Error {
  constructor() {
    super('not an audio file of the expected kind')
    this.name = 'NotAudio'
  }
}

function errorOf(e: unknown): FreeDownloadError {
  if (e instanceof NotAudio) return 'notAudio'
  if (e instanceof DownloadCancelled) return 'cancelled'
  if (e instanceof OfflineError) return 'offline'
  const code = (e as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC') return 'noSpace'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'ENOTDIR') return 'folder'
  if (e instanceof NetError) {
    if (e.status === 404 || e.status === 410 || e.status === 403 || e.status === 401) return 'gone'
    if (/too large/.test(e.message)) return 'tooLarge'
    return 'network'
  }
  return 'failed'
}

export class FreeDownloadService {
  /** candidates of the latest search, by key (what `start` accepts) */
  private found = new Map<string, Found>()
  private searchCtrl: AbortController | null = null
  private searchProgress: { done: number; total: number } | null = null
  private queue: QueueItem[] = []
  private batch: Batch | null = null
  private running: Promise<void> | null = null
  /** the file being prepared or downloaded: cancel aborts it */
  private current: AbortController | null = null
  /** temp files being written (removed at quit) */
  private temps = new Set<string>()
  /** downloaded files waiting for the scanner: path → placeholders to fill */
  private pending = new Map<string, { entryIds: number[]; at: number }>()
  private statusTimer: ReturnType<typeof setTimeout> | null = null
  private verify: (path: string, ext: string) => Promise<boolean>
  private freeBytes: (dir: string) => Promise<number | null>

  constructor(private deps: FreeDownloadDeps) {
    this.verify = deps.verify ?? verifyAudio
    this.freeBytes = deps.freeBytes ?? diskFree
  }

  status(): FreeDownloadsStatus {
    const b = this.batch
    return {
      search: this.searchProgress ? { ...this.searchProgress } : null,
      download: b ? { ...b, outcomes: [...b.outcomes] } : null,
      folder: this.deps.folder()
    }
  }

  /* ───────── search ───────── */

  async search(entryIds: number[], again = false): Promise<FreeSearchResult> {
    this.searchCtrl?.abort()
    const ctrl = new AbortController()
    this.searchCtrl = ctrl
    const result: FreeSearchResult = { matches: [], skipped: 0, failed: [], offline: false, cancelled: false }
    if (!this.deps.enabled()) {
      this.searchCtrl = null
      this.searchProgress = null
      this.emit()
      return { ...result, offline: true }
    }

    const ids = [...new Set(entryIds)].slice(0, FREE_MAX_SEARCH)
    const placeholders = this.deps.placeholders(ids)
    // a song whose file went away isn't a placeholder: it comes back with its file
    result.skipped = ids.length - placeholders.length
    const groups = new Map<string, { artist: string; items: Placeholder[] }>()
    const asked: Placeholder[] = []
    for (const p of placeholders) {
      const artist = searchArtist(p.artist)
      if (!artist || !normalize(p.title)) {
        result.skipped++
        continue
      }
      asked.push(p)
      const key = normalize(artist)
      const g = groups.get(key) ?? { artist, items: [] }
      g.items.push(p)
      groups.set(key, g)
    }

    const list = [...groups.values()]
    const candidates = new Map<number, Found[]>()
    const failed = new Set<FreeSourceId>()
    let offline = false
    const progress = { done: 0, total: asked.length }
    this.searchProgress = progress
    this.emit()

    const sources: [FreeSourceId, (g: { artist: string; items: Placeholder[] }) => Promise<void>][] = []
    if (this.deps.archive) sources.push(['archive', (g) => this.searchArchive(g, candidates, again, ctrl.signal)])
    if (this.deps.ccmixter) sources.push(['ccmixter', (g) => this.searchCcMixter(g, candidates, again)])
    const finished = new Map<number, number>()
    const groupDone = (i: number): void => {
      const n = (finished.get(i) ?? 0) + 1
      finished.set(i, n)
      if (n === sources.length) {
        progress.done += list[i].items.length
        this.emitSoon()
      }
    }
    // each source works through the artists on its own (different hosts are paced separately)
    await Promise.all(
      sources.map(async ([id, ask]) => {
        for (const [i, g] of list.entries()) {
          if (ctrl.signal.aborted) return
          if (!offline && !failed.has(id)) {
            try {
              await ask(g)
            } catch (e) {
              if (e instanceof OfflineError) offline = true
              else {
                // network trouble or a rate limit: this source sits out the rest of this search
                failed.add(id)
                this.deps.log?.(`[free downloads] ${id}: ${e instanceof Error ? e.message : String(e)}`)
              }
            }
          }
          groupDone(i)
        }
      })
    )

    if (this.searchCtrl === ctrl) {
      this.searchCtrl = null
      this.searchProgress = null
      this.emit()
    }
    if (ctrl.signal.aborted) return { ...result, cancelled: true }

    this.found = new Map()
    for (const p of asked) {
      const best = this.rank(candidates.get(p.entryId) ?? [])
      for (const c of best) this.found.set(c.key, c)
      result.matches.push({
        entryId: p.entryId,
        title: p.title,
        artist: p.artist,
        album: p.album,
        durationMs: p.durationMs,
        candidates: best.map(publicCandidate)
      } satisfies FreeMatch)
    }
    result.offline = offline
    result.failed = [...failed]
    return result
  }

  /** Stop the running search (the dialog was closed). */
  cancelSearch(): void {
    this.searchCtrl?.abort()
  }

  private async searchArchive(
    g: { artist: string; items: Placeholder[] },
    out: Map<number, Found[]>,
    again: boolean,
    signal: AbortSignal
  ): Promise<void> {
    const ia = this.deps.archive!
    const lossless = this.deps.lossless()
    const items = await ia.artistItems(g.artist, { bypassCache: again })
    if (!items.length) return
    const tracksOf = new Map<string, Promise<IaTrack[]>>()
    const tracks = (item: IaItem): Promise<IaTrack[]> => {
      let p = tracksOf.get(item.identifier)
      if (!p) {
        p = ia.tracks(item, lossless, { bypassCache: again })
        tracksOf.set(item.identifier, p)
      }
      return p
    }
    if (items.length <= FEW_ITEMS) {
      // a netlabel artist with a few releases: look at all of them once
      const all: IaTrack[] = []
      for (const item of items) {
        if (signal.aborted) return
        all.push(...(await tracks(item)))
      }
      for (const p of g.items) this.addArchive(out, p, all)
      return
    }
    // a band with many concerts: the shows that have this song in their set list
    for (const p of g.items) {
      if (signal.aborted) return
      const shows = (await ia.songItems(g.artist, p.title, { bypassCache: again })).slice(0, ITEMS_PER_SONG)
      const found: IaTrack[] = []
      for (const item of shows) {
        if (signal.aborted) return
        found.push(...(await tracks(item)))
      }
      this.addArchive(out, p, found)
    }
  }

  private addArchive(out: Map<number, Found[]>, p: Placeholder, tracks: IaTrack[]): void {
    const ia = this.deps.archive!
    for (const t of tracks) {
      const score = this.score(p, t.title, t.artist ? [t.artist] : [], t.album, t.durationMs)
      if (score < REVIEW_MATCH) continue
      const live = t.item.collection === 'etree'
      this.add(out, p, {
        key: `ia:${t.item.identifier}/${t.file}`,
        collection: t.item.collection,
        title: t.title,
        artist: t.artist || p.artist || '',
        album: t.album,
        durationMs: t.durationMs,
        ext: t.ext,
        sizeBytes: t.sizeBytes,
        license: t.item.license,
        live,
        score,
        sure: !live && score >= AUTO_MATCH && !this.isPart(p, t.title),
        url: ia.fileUrl(t),
        pageUrl: ia.pageUrl(t.item),
        licenseUrl: t.item.licenseUrl
      })
    }
  }

  private async searchCcMixter(g: { artist: string; items: Placeholder[] }, out: Map<number, Found[]>, again: boolean): Promise<void> {
    const tracks = await this.deps.ccmixter!.artistUploads(g.artist, this.deps.lossless(), { bypassCache: again })
    for (const p of g.items) {
      for (const t of tracks) {
        const score = this.score(p, t.title, [t.artist, t.handle], null, t.durationMs)
        if (score < REVIEW_MATCH) continue
        this.add(out, p, {
          key: `cc:${t.uploadId}/${t.fileId}`,
          collection: 'ccmixter',
          title: t.title,
          artist: t.artist,
          album: null,
          durationMs: t.durationMs,
          ext: t.ext,
          sizeBytes: t.sizeBytes,
          license: t.license,
          live: false,
          score,
          sure: score >= AUTO_MATCH && !this.isPart(p, t.title),
          url: t.url,
          pageUrl: t.pageUrl,
          licenseUrl: t.licenseUrl
        })
      }
    }
  }

  private score(p: Placeholder, title: string, artists: string[], album: string | null, durationMs: number | null): number {
    return scoreMatch(p, { id: 0, title, artists, album, durationMs: durationMs ?? 0, isrc: null, path: null })
  }

  /** "Song (a cappella)" is part of a song, not the song the placeholder stands for. */
  private isPart(p: Placeholder, title: string): boolean {
    return PARTS.test(normalize(title)) && !PARTS.test(normalize(p.title))
  }

  /** One candidate per item (a show's best take of the song), the better score kept. */
  private add(out: Map<number, Found[]>, p: Placeholder, c: Found): void {
    const list = out.get(p.entryId) ?? []
    const item = c.key.slice(0, c.key.indexOf('/'))
    const same = list.findIndex((x) => x.key.slice(0, x.key.indexOf('/')) === item)
    if (same >= 0) {
      if (list[same].score >= c.score) return
      list.splice(same, 1)
    }
    list.push(c)
    out.set(p.entryId, list)
  }

  /** Best first: sure studio files, then by score; the few that are kept. */
  private rank(list: Found[]): Found[] {
    return [...list]
      .sort((a, b) => Number(b.sure) - Number(a.sure) || Number(a.live) - Number(b.live) || b.score - a.score || a.key.localeCompare(b.key))
      .slice(0, FREE_MAX_CANDIDATES)
  }

  /* ───────── download ───────── */

  /** Queue what the user confirmed. Picks must come from the latest search. */
  start(picks: FreeDownloadPick[]): FreeDownloadsStatus {
    if (!this.batch?.running) {
      this.batch = { running: false, done: 0, total: 0, title: null, received: 0, size: null, outcomes: [] }
      this.queue = []
    }
    const batch = this.batch!
    for (const pick of picks.slice(0, FREE_MAX_DOWNLOADS)) {
      const found = this.found.get(pick.key)
      if (!found) {
        batch.total++
        batch.done++
        batch.outcomes.push({ entryId: pick.entryId, key: pick.key, title: '', artist: '', ok: false, fileName: null, error: 'expired' })
        continue
      }
      // the same file picked for two placeholders is downloaded once
      const queued = this.queue.find((q) => q.found.key === found.key)
      if (queued) {
        if (!queued.entryIds.includes(pick.entryId)) queued.entryIds.push(pick.entryId)
        continue
      }
      this.queue.push({ found, entryIds: [pick.entryId] })
      batch.total++
    }
    if (!this.running && this.queue.length) this.running = this.run()
    this.emit()
    return this.status()
  }

  /**
   * Stop downloading: the file in progress is abandoned (and deleted), the rest of the queue dropped. Picks
   * confirmed afterwards download normally.
   */
  cancel(): void {
    this.searchCtrl?.abort()
    const batch = this.batch
    if (batch) for (const item of this.queue.splice(0)) this.record(batch, item, null, 'cancelled', '')
    this.current?.abort()
  }

  private async run(): Promise<void> {
    const batch = this.batch!
    batch.running = true
    const folder = this.deps.folder()
    let ready: boolean | null = null
    this.emit()
    while (this.queue.length) {
      const item = this.queue.shift()!
      const ctrl = new AbortController()
      this.current = ctrl
      if (ready === null) {
        try {
          await this.deps.ensureFolder(folder)
          ready = true
        } catch (e) {
          this.deps.log?.(`[free downloads] folder ${folder}: ${e instanceof Error ? e.message : String(e)}`)
          ready = false
        }
      }
      if (ctrl.signal.aborted) {
        this.record(batch, item, null, 'cancelled', folder)
        continue
      }
      if (!ready) {
        this.record(batch, item, null, 'folder', folder)
        continue
      }
      batch.title = item.found.title
      batch.received = 0
      batch.size = item.found.sizeBytes
      this.emit()
      let path: string | null = null
      let error: FreeDownloadError | null = null
      try {
        path = await this.downloadOne(item.found, folder, ctrl.signal, batch)
      } catch (e) {
        error = errorOf(e)
        if (error === 'failed' || error === 'network') this.deps.log?.(`[free downloads] ${item.found.key}: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (path) {
        this.pending.set(path, { entryIds: [...item.entryIds], at: Date.now() })
        this.deps.rescan([path])
        // a file downloaded before is in the library already (the scanner has nothing new to say about it)
        this.bindPending()
      }
      this.record(batch, item, path, error, folder)
    }
    // no await from here on: a pick queued while this batch ends either made the loop above go on, or
    // finds `running` empty and starts a new run
    batch.running = false
    batch.title = null
    batch.received = 0
    batch.size = null
    this.current = null
    this.running = null
    this.emit()
  }

  private record(batch: Batch, item: QueueItem, path: string | null, error: FreeDownloadError | null, folder: string): void {
    batch.done++
    for (const entryId of item.entryIds) {
      batch.outcomes.push({
        entryId,
        key: item.found.key,
        title: item.found.title,
        artist: item.found.artist,
        ok: !!path,
        fileName: path ? relative(folder, path) : null,
        error: path ? null : (error ?? 'failed')
      })
    }
    this.emitSoon()
  }

  /** <folder>/<artist>/<album or source>/<title>.<ext>; returns the saved file. */
  private async downloadOne(f: Found, folder: string, signal: AbortSignal, batch: Batch): Promise<string> {
    // short names: the whole path stays well under Windows' 260 characters
    const dir = join(
      folder,
      safeFileName(f.artist, 60) || 'Unknown artist',
      safeFileName(f.album, 60) || (f.collection === 'ccmixter' ? 'ccMixter' : 'Internet Archive')
    )
    const stem = safeFileName(f.title, 80) || 'Untitled'
    await mkdir(dir, { recursive: true })
    // downloaded before (its name, or a numbered one, with the same size): use that file
    if (f.sizeBytes != null) {
      for (let n = 1; n < 1000; n++) {
        const earlier = join(dir, n === 1 ? `${stem}.${f.ext}` : `${stem} (${n}).${f.ext}`)
        const st = await stat(earlier).catch(() => null)
        if (!st) break
        if (st.isFile() && st.size === f.sizeBytes) return earlier
      }
    }
    if (f.sizeBytes != null) {
      const free = await this.freeBytes(dir)
      if (free != null && free < f.sizeBytes + DISK_MARGIN) throw Object.assign(new Error('not enough space'), { code: 'ENOSPC' })
    }
    const temp = join(dir, tagTempName(`${stem}.${f.ext}`, randomBytes(4).toString('hex')))
    this.temps.add(temp)
    try {
      await this.deps.net.download(f.url, temp, {
        maxBytes: FREE_MAX_FILE_BYTES,
        signal,
        allowHost: (host) => this.allowHost(host),
        onProgress: (received, total) => {
          batch.received = received
          batch.size = total ?? f.sizeBytes
          this.emitSoon()
        }
      })
      if (!(await this.verify(temp, f.ext))) throw new NotAudio()
      return await this.place(temp, dir, stem, f.ext)
    } finally {
      this.temps.delete(temp)
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  /** Give the temp file its name; never replaces a file (a hard link fails if the name is taken). */
  private async place(temp: string, dir: string, stem: string, ext: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
      const target = join(dir, n === 1 ? `${stem}.${ext}` : `${stem} (${n}).${ext}`)
      let linked = false
      try {
        await link(temp, target)
        linked = true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
        // no hard links here (FAT32, exFAT, network drives): check the name, then rename
        if (await stat(target).then(() => true, () => false)) continue
        await rename(temp, target)
        return target
      }
      if (linked) {
        // the temp name goes (the finally in downloadOne tries again if this fails)
        await unlink(temp).catch(() => undefined)
        return target
      }
    }
    throw new Error('no free file name')
  }

  /** Downloads may only come from the sources' own hosts (the archive's data servers are its subdomains). */
  private allowHost(host: string): boolean {
    const ia = this.deps.archive?.host
    const cc = this.deps.ccmixter?.host
    if (ia && (host === ia || (ia === 'archive.org' && host.endsWith('.archive.org')))) return true
    return !!cc && host === cc
  }

  /** The source's page or the licence for a candidate of the latest search (https only, its own sites). */
  pageOf(key: string, what: 'source' | 'license'): string | null {
    const f = this.found.get(key)
    if (!f) return null
    const url = what === 'license' ? f.licenseUrl : f.pageUrl
    if (!url) return what === 'license' ? f.pageUrl : null
    try {
      const u = new URL(url)
      if (u.hostname === 'creativecommons.org' || u.hostname === 'www.creativecommons.org') u.protocol = 'https:'
      return u.protocol === 'https:' || (u.protocol === 'http:' && this.allowHost(u.host)) ? u.toString() : null
    } catch {
      return null
    }
  }

  /** After a scan: point placeholders at the files downloaded for them that are now in the library. */
  bindPending(): void {
    if (!this.pending.size) return
    const pairs: [number, number][] = []
    const now = Date.now()
    for (const [path, p] of this.pending) {
      const id = this.deps.trackIdByPath(path)
      if (id != null) {
        for (const e of p.entryIds) pairs.push([e, id])
        this.pending.delete(path)
      } else if (now - p.at > PENDING_TTL_MS) this.pending.delete(path)
    }
    if (pairs.length) this.deps.fill(pairs)
  }

  /** The app is quitting: stop, and leave no half-written files behind. */
  async stop(): Promise<void> {
    this.cancel()
    await Promise.race([this.running ?? Promise.resolve(), new Promise((r) => setTimeout(r, 2000))])
    for (const t of this.temps) {
      try {
        rmSync(t, { force: true })
      } catch {
        // locked: the next download into that folder doesn't care, the scanner never indexes temp names
      }
    }
    if (this.statusTimer) clearTimeout(this.statusTimer)
  }

  private emit(): void {
    if (this.statusTimer) {
      clearTimeout(this.statusTimer)
      this.statusTimer = null
    }
    this.deps.onStatus(this.status())
  }

  /** at most four status updates a second while bytes arrive */
  private emitSoon(): void {
    if (this.statusTimer) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null
      this.deps.onStatus(this.status())
    }, 250)
  }
}

/** What the renderer sees of a candidate: no addresses (D191). */
function publicCandidate(f: Found): FreeCandidate {
  return {
    key: f.key,
    collection: f.collection,
    title: f.title,
    artist: f.artist,
    album: f.album,
    durationMs: f.durationMs,
    ext: f.ext,
    sizeBytes: f.sizeBytes,
    license: f.license,
    live: f.live,
    score: f.score,
    sure: f.sure
  }
}
