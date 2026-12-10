import { stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type { ScanProgress } from '@shared/types'
import type { DB } from '../db/connection'
import { SearchIndexWriter } from '../db/searchIndex'
import { CoverStore } from './covers'
import { readTrack } from './metadata'
import { IDLE_PROGRESS, type ScanJob, type ScanMessage } from './messages'
import { pool, walk, type FileEntry } from './walk'
import { LibraryWriter } from './writer'

type Job = FileEntry & { folderId: number }

const CHUNK = 48
const PARSE_CONCURRENCY = 8
/**
 * A scan that rewrites at least this many already-indexed tracks rebuilds the search index once at the end
 * (≈0.2 s for 20k) instead of re-syncing track by track (≈0.6 s for 20k). New tracks are still indexed per chunk.
 */
const SEARCH_REBUILD_AT = 2000

/**
 * Runs inside the scanner worker thread. Processes jobs one at a time:
 *  - full scan: walk every enabled folder, diff (path, size, mtime) against the DB, parse only what changed;
 *  - path batch from the watcher: re-read changed files, soft-delete removed ones.
 */
export class Scanner {
  private queue: ScanJob[] = []
  private running = false
  private writer: LibraryWriter
  private covers: CoverStore
  private search: SearchIndexWriter
  /** this scan defers updated tracks to one index rebuild at the end */
  private rebuildSearch = false
  private progress: ScanProgress = { ...IDLE_PROGRESS }

  constructor(
    private db: DB,
    coversDir: string,
    private post: (m: ScanMessage) => void
  ) {
    this.writer = new LibraryWriter(db)
    this.covers = new CoverStore(db, coversDir, (m) => this.log('warn', m))
    this.search = new SearchIndexWriter(db)
  }

  /** Build the search index if it is missing or its format changed (first M3 start, or after an upgrade). */
  ensureSearchIndex(): void {
    try {
      const t = performance.now()
      if (this.search.ensureCurrent()) this.log('info', `search index rebuilt in ${Math.round(performance.now() - t)} ms`)
    } catch (e) {
      this.log('error', `search index rebuild failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  enqueue(job: ScanJob): void {
    if (job.type === 'scan') {
      const queued = this.queue.find((j) => j.type === 'scan')
      if (queued && queued.type === 'scan') queued.full ||= job.full
      else this.queue.push(job)
    } else {
      this.queue.push(job)
    }
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      let job: ScanJob | undefined
      while ((job = this.queue.shift())) {
        try {
          if (job.type === 'scan') await this.fullScan(job.full)
          else if (job.type === 'paths') await this.applyPaths(job.changed, job.removed, job.removedDirs, job.force)
          else this.reindex()
        } catch (e) {
          this.log('error', `scan job failed: ${e instanceof Error ? e.stack : String(e)}`)
          // a failed scan may have deferred index updates: rebuild so search doesn't keep stale text
          if (this.rebuildSearch) {
            this.rebuildSearch = false
            try {
              this.search.rebuildAll()
            } catch (err) {
              this.log('error', `search index rebuild failed: ${String(err)}`)
            }
          }
          this.setProgress({ running: false, phase: 'idle', finishedAt: Date.now(), error: String(e) })
        }
      }
    } finally {
      this.running = false
    }
  }

  private enabledFolders(): { id: number; path: string }[] {
    return this.db.prepare('SELECT id, path FROM folders WHERE enabled = 1').all() as { id: number; path: string }[]
  }

  /** Per-phase milliseconds of the current scan (logged at the end). */
  private timing = { walk: 0, diff: 0, parse: 0, covers: 0, write: 0, finalize: 0 }

  private async fullScan(force: boolean): Promise<void> {
    const startedAt = Date.now()
    const timing = (this.timing = { walk: 0, diff: 0, parse: 0, covers: 0, write: 0, finalize: 0 })
    let t = performance.now()
    this.setProgress({ ...IDLE_PROGRESS, running: true, phase: 'walking', startedAt })
    this.covers.resetDirCache()

    const folders = this.enabledFolders()
    const found: Job[] = []
    for (const f of folders) {
      for (const entry of await walk(f.path)) found.push({ ...entry, folderId: f.id })
    }

    timing.walk = performance.now() - t
    t = performance.now()
    const existing = new Map(this.writer.allTracks().map((t) => [t.path, t]))
    const foundPaths = new Set(found.map((f) => f.path))
    const now = Date.now()

    // tracks that disappeared: soft-delete first so moved files can reclaim their ids
    const gone: number[] = []
    const touchedAlbums = new Set<number>()
    for (const t of existing.values()) {
      if (!t.missing && !foundPaths.has(t.path)) {
        gone.push(t.id)
        if (t.album_id != null) touchedAlbums.add(t.album_id)
      }
    }

    const toParse: Job[] = []
    const rehome: { id: number; folderId: number }[] = []
    for (const f of found) {
      const e = existing.get(f.path)
      if (!e || force || e.missing || e.size !== f.size || e.mtime_ms !== f.mtimeMs) toParse.push(f)
      else if (e.folder_id !== f.folderId) rehome.push({ id: e.id, folderId: f.folderId })
    }

    this.rebuildSearch = toParse.filter((f) => existing.has(f.path)).length >= SEARCH_REBUILD_AT
    this.db.transaction(() => {
      this.writer.markMissing(gone, now)
      for (const r of rehome) this.writer.setFolder(r.id, r.folderId)
      this.search.syncTracks(gone)
    })()

    timing.diff = performance.now() - t
    this.setProgress({ phase: 'parsing', total: toParse.length, done: 0 })
    const result = await this.processFiles(toParse, touchedAlbums)

    this.setProgress({ phase: 'finalizing' })
    t = performance.now()
    const stillMissing = this.stillMissing(gone)
    this.db.transaction(() => {
      this.writer.finalizeAlbums(touchedAlbums)
      this.writer.refreshArtistImages()
      this.db.prepare('UPDATE folders SET last_scan_at = ? WHERE enabled = 1').run(Date.now())
      if (!this.rebuildSearch) {
        this.search.dropMissing()
        this.search.syncGroups()
      }
    })()
    if (this.rebuildSearch) this.search.rebuildAll()
    else this.search.optimizeIfNeeded()
    this.rebuildSearch = false
    // keep planner statistics current (cheap; only re-analyzes tables that changed a lot)
    this.db.pragma('optimize')
    timing.finalize = performance.now() - t
    if (stillMissing.length) this.post({ type: 'delta', delta: { added: [], updated: [], removed: stillMissing } })

    this.setProgress({
      running: false,
      phase: 'idle',
      added: result.added,
      updated: result.updated,
      removed: stillMissing.length,
      finishedAt: Date.now()
    })
    const ms = Object.entries(timing).map(([k, v]) => `${k} ${Math.round(v)}`).join(', ')
    this.log('info', `scan done in ${Date.now() - startedAt} ms: ${found.length} files, +${result.added} ~${result.updated} -${stillMissing.length} (${ms})`)
  }

  private async applyPaths(changed: string[], removed: string[], removedDirs: string[], force = false): Promise<void> {
    const startedAt = Date.now()
    const folders = this.enabledFolders()
    const folderFor = (p: string): number | null => {
      const lower = p.toLowerCase()
      const hit = folders.find((f) => lower.startsWith(resolve(f.path).toLowerCase().replace(/[\\/]+$/, '') + sep))
      return hit ? hit.id : null
    }
    const now = Date.now()
    const touchedAlbums = new Set<number>()
    const removedIds: number[] = []

    this.db.transaction(() => {
      for (const p of removed) {
        const t = this.writer.byPath(p)
        if (t && !t.missing) {
          removedIds.push(t.id)
          if (t.album_id != null) touchedAlbums.add(t.album_id)
        }
      }
      for (const dir of removedDirs) {
        for (const t of this.writer.tracksUnder(dir)) {
          removedIds.push(t.id)
          if (t.album_id != null) touchedAlbums.add(t.album_id)
        }
      }
      this.writer.markMissing(removedIds, now)
      this.search.syncTracks(removedIds)
    })()

    const jobs: Job[] = []
    for (const p of changed) {
      const folderId = folderFor(p)
      if (folderId == null) continue
      try {
        const st = await stat(p)
        if (!st.isFile()) continue
        const e = this.writer.byPath(p)
        const mtimeMs = Math.floor(st.mtimeMs)
        if (!force && e && !e.missing && e.size === st.size && e.mtime_ms === mtimeMs) continue
        jobs.push({ path: p, size: st.size, mtimeMs, folderId })
      } catch {
        // vanished before we got to it
      }
    }

    if (jobs.length) this.setProgress({ ...IDLE_PROGRESS, running: true, phase: 'parsing', total: jobs.length, startedAt })
    const result = await this.processFiles(jobs, touchedAlbums)
    const stillMissing = this.stillMissing(removedIds)
    this.db.transaction(() => {
      this.writer.finalizeAlbums(touchedAlbums)
      this.writer.refreshArtistImages()
      if (jobs.length || removedIds.length) this.search.syncGroups()
    })()
    this.search.optimizeIfNeeded()
    if (stillMissing.length) this.post({ type: 'delta', delta: { added: [], updated: [], removed: stillMissing } })
    if (jobs.length || stillMissing.length) {
      this.setProgress({
        running: false,
        phase: 'idle',
        added: result.added,
        updated: result.updated,
        removed: stillMissing.length,
        finishedAt: Date.now()
      })
    }
  }

  private reindex(): void {
    this.db.transaction(() => {
      this.search.dropMissing()
      this.search.syncGroups()
    })()
  }

  private stillMissing(ids: number[]): number[] {
    if (!ids.length) return []
    const q = this.db.prepare('SELECT missing FROM tracks WHERE id = ?')
    return ids.filter((id) => (q.get(id) as { missing: number } | undefined)?.missing === 1)
  }

  private async processFiles(files: Job[], touchedAlbums: Set<number>): Promise<{ added: number; updated: number }> {
    let added = 0
    let updated = 0
    const timing = this.timing
    for (let i = 0; i < files.length; i += CHUNK) {
      const chunk = files.slice(i, i + CHUNK)
      let t = performance.now()
      const parsed = await pool(chunk, PARSE_CONCURRENCY, readTrack)
      timing.parse += performance.now() - t
      t = performance.now()
      const coverIds = await Promise.all(parsed.map((p) => this.covers.forTrack(p.picture, p.path)))
      timing.covers += performance.now() - t
      t = performance.now()
      const addedIds: number[] = []
      const updatedIds: number[] = []
      const now = Date.now()
      this.db.transaction(() => {
        parsed.forEach((p, j) => {
          if (p.error) this.log('warn', `tags unreadable, using file name: ${p.path} (${p.error})`)
          const r = this.writer.upsertTrack(p, chunk[j].folderId, coverIds[j], now)
          if (r.albumId != null) touchedAlbums.add(r.albumId)
          if (r.prevAlbumId != null) touchedAlbums.add(r.prevAlbumId)
          if (r.kind === 'added') addedIds.push(r.id)
          else updatedIds.push(r.id)
        })
        this.search.syncTracks(addedIds)
        if (!this.rebuildSearch) this.search.syncTracks(updatedIds)
      })()
      timing.write += performance.now() - t
      added += addedIds.length
      updated += updatedIds.length
      this.post({ type: 'delta', delta: { added: addedIds, updated: updatedIds, removed: [] } })
      this.setProgress({ done: Math.min(files.length, i + chunk.length), added, updated })
    }
    return { added, updated }
  }

  private setProgress(patch: Partial<ScanProgress>): void {
    this.progress = { ...this.progress, ...patch }
    if (patch.running === true) delete this.progress.error
    this.post({ type: 'progress', progress: this.progress })
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.post({ type: 'log', level, message })
  }
}
