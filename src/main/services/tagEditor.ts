import { rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { noChanges, type TagChanges, type TagError, type TagFileInfo, type TagStamp, type TagWriteItem, type TagWriteResult } from '@shared/tags'
import type { TagsReadOutcome, TagsRequest, TagsResponse, TagsWriteOutcome } from '../workers/tagsProtocol'

/** Where tags are read and written: the tags worker in the app, the same code in-process in tests. */
export interface TagsBackend {
  read(paths: string[]): Promise<TagsReadOutcome[]>
  write(path: string, changes: TagChanges, stamp: TagStamp): Promise<TagsWriteOutcome>
  stop(): Promise<void>
}

export class TagCallError extends Error {
  constructor(readonly error: TagError) {
    super(error.message)
  }
}

const toTagError = (e: unknown): TagError =>
  e instanceof TagCallError ? e.error : { code: 'failed', message: e instanceof Error ? e.message : String(e) }

/** A large FLAC without padding is rewritten whole, and copied once before that: allow minutes, not seconds. */
const CALL_TIMEOUT_MS = 180_000
/** The worker goes away a minute after the last edit (it is only needed while the dialog is used). */
const IDLE_MS = 60_000

type Result = TagsReadOutcome[] | TagsWriteOutcome
type Pending = { resolve: (v: Result) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
type Call = { method: 'read'; paths: string[] } | { method: 'write'; path: string; changes: TagChanges; stamp: TagStamp }

/** The tags worker (src/main/workers/tags.worker.ts): started on first use, stopped when idle. */
export class WorkerTagsBackend implements TagsBackend {
  private worker: Worker | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private workerPath: string) {}

  async read(paths: string[]): Promise<TagsReadOutcome[]> {
    const out = await this.call({ method: 'read', paths })
    return Array.isArray(out) ? out : []
  }

  async write(path: string, changes: TagChanges, stamp: TagStamp): Promise<TagsWriteOutcome> {
    const out = await this.call({ method: 'write', path, changes, stamp })
    return Array.isArray(out) ? { leftover: null } : out
  }

  private call(req: Call): Promise<Result> {
    const worker = this.ensureWorker()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new TagCallError({ code: 'failed', message: 'the tags worker took too long' }))
        // a write may still be running: stop it rather than let it finish unseen
        void this.stop()
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      worker.postMessage({ ...req, id } as TagsRequest)
    })
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(this.workerPath)
    worker.on('message', (res: TagsResponse) => {
      const p = this.pending.get(res.id)
      if (!p) return
      this.pending.delete(res.id)
      clearTimeout(p.timer)
      if (res.ok) p.resolve(res.result)
      else p.reject(new TagCallError(res.error))
      if (!this.pending.size) this.scheduleIdle()
    })
    worker.on('error', (err) => console.error('[tags] worker error', err))
    worker.on('exit', (code) => {
      if (this.worker === worker) this.worker = null
      this.failAll(new TagCallError({ code: 'failed', message: `tags worker exited (${code})` }))
    })
    this.worker = worker
    return worker
  }

  private scheduleIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.pending.size) void this.stop()
    }, IDLE_MS)
    this.idleTimer.unref?.()
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  async stop(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const w = this.worker
    this.worker = null
    this.failAll(new TagCallError({ code: 'failed', message: 'tags worker stopped' }))
    await w?.terminate()
  }
}

/** Files read per worker call: an album of hundreds of songs never waits on one long call. */
const READ_CHUNK = 40

export interface TagEditorDeps {
  /** the file of a song that is in the library now (null: not there, or its file is missing) */
  pathOf: (trackId: number) => string | null
  /** re-read files through the scanner, even if their size and mtime look unchanged */
  rescan: (paths: string[]) => void
}

/**
 * Edit tags (D175): song ids → files, reads for the dialog, and the writes the user confirmed — one at a
 * time, each file checked against what the dialog read. Written files go back through the scanner, which
 * updates the library, search, playlists and recommendations like any other change on disk.
 */
export class TagEditorService {
  private queue: Promise<unknown> = Promise.resolve()
  /** originals moved aside that something still held when they were to be deleted (D179) */
  private leftovers = new Set<string>()

  constructor(
    private backend: TagsBackend,
    private deps: TagEditorDeps
  ) {}

  async read(trackIds: number[]): Promise<TagFileInfo[]> {
    const ids = [...new Set(trackIds)]
    const byId = new Map<number, TagFileInfo>()
    const found: { trackId: number; path: string }[] = []
    for (const trackId of ids) {
      const path = this.deps.pathOf(trackId)
      if (path) found.push({ trackId, path })
      else byId.set(trackId, { trackId, path: null, error: { code: 'missing', message: 'not in the library' } })
    }
    for (let i = 0; i < found.length; i += READ_CHUNK) {
      const chunk = found.slice(i, i + READ_CHUNK)
      let outcomes: TagsReadOutcome[]
      try {
        outcomes = await this.backend.read(chunk.map((f) => f.path))
      } catch (e) {
        const error = toTagError(e)
        outcomes = chunk.map(() => ({ ok: false, error }))
      }
      chunk.forEach(({ trackId, path }, k) => {
        const o = outcomes[k] ?? { ok: false, error: { code: 'failed', message: 'no answer' } }
        byId.set(trackId, o.ok ? { trackId, path, values: o.values, multi: o.multi, stamp: o.stamp, error: null } : { trackId, path, error: o.error })
      })
    }
    return ids.map((id) => byId.get(id)!)
  }

  /** Writes queue behind each other: two dialogs never write at once. */
  write(items: TagWriteItem[]): Promise<TagWriteResult> {
    const run = this.queue.then(() => this.writeAll(items))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async writeAll(items: TagWriteItem[]): Promise<TagWriteResult> {
    const result: TagWriteResult = { written: [], failed: [] }
    const paths: string[] = []
    const seen = new Set<number>()
    for (const item of items) {
      if (seen.has(item.trackId) || noChanges(item.changes)) continue
      seen.add(item.trackId)
      const path = this.deps.pathOf(item.trackId)
      if (!path) {
        result.failed.push({ trackId: item.trackId, error: { code: 'missing', message: 'not in the library' } })
        continue
      }
      try {
        const { leftover } = await this.backend.write(path, item.changes, item.stamp)
        result.written.push(item.trackId)
        paths.push(path)
        if (leftover) this.removeLater(leftover)
      } catch (e) {
        result.failed.push({ trackId: item.trackId, error: toTagError(e) })
      }
    }
    if (paths.length) this.deps.rescan(paths)
    return result
  }

  /** Delete an original moved aside once nothing holds it any more: tried now and then, and at quit. */
  private removeLater(path: string, attempt = 1): void {
    this.leftovers.add(path)
    const timer = setTimeout(() => {
      rm(path, { force: true }).then(
        () => this.leftovers.delete(path),
        () => {
          if (attempt < 20) this.removeLater(path, attempt + 1)
          else console.warn('[tags] could not delete the old file', path)
        }
      )
    }, 3000 * attempt)
    timer.unref?.()
  }

  stop(): Promise<void> {
    for (const path of this.leftovers) {
      try {
        rmSync(path, { force: true })
      } catch {
        // still held: it keeps its temp name, which is never indexed
      }
    }
    this.leftovers.clear()
    return this.backend.stop()
  }
}
