import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import type { LibraryDelta, ScanProgress } from '@shared/types'
import { IDLE_PROGRESS, type ScanJob, type ScanMessage, type ScanWorkerData } from '../scan/messages'

/**
 * Owns the scanner worker thread. Jobs are queued inside the worker; this class relays
 * progress (throttled) and library deltas, and respawns the worker if it crashes.
 */
export class ScannerController extends EventEmitter {
  private worker: Worker | null = null
  private status: ScanProgress = { ...IDLE_PROGRESS }
  private stopping = false
  private lastProgressEmit = 0
  private progressTimer: NodeJS.Timeout | null = null

  constructor(
    private workerPath: string,
    private data: ScanWorkerData
  ) {
    super()
  }

  getStatus(): ScanProgress {
    return this.status
  }

  scan(full = false): void {
    this.post({ type: 'scan', full })
  }

  /** tracks went missing outside a scan (folder removed): drop them from the search index */
  reindex(): void {
    this.post({ type: 'reindex' })
  }

  /** `force`: re-read `changed` even when size and mtime match the library (files Edit tags rewrote) */
  paths(changed: string[], removed: string[], removedDirs: string[], force = false): void {
    if (!changed.length && !removed.length && !removedDirs.length) return
    this.post({ type: 'paths', changed, removed, removedDirs, force })
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.progressTimer) clearTimeout(this.progressTimer)
    await this.worker?.terminate()
    this.worker = null
  }

  private post(job: ScanJob): void {
    this.ensureWorker().postMessage(job)
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(this.workerPath, { workerData: this.data })
    worker.on('message', (msg: ScanMessage) => this.onMessage(msg))
    worker.on('error', (err: unknown) => {
      console.error('[scanner] worker error', err)
      const message = err instanceof Error ? err.message : String(err)
      this.status = { ...this.status, running: false, phase: 'idle', error: message }
      this.emitProgress(true)
    })
    worker.on('exit', (code) => {
      this.worker = null
      if (!this.stopping && code !== 0) {
        console.warn(`[scanner] worker exited with code ${code}; will restart on next job`)
      }
    })
    this.worker = worker
    return worker
  }

  private onMessage(msg: ScanMessage): void {
    switch (msg.type) {
      case 'progress':
        this.status = msg.progress
        this.emitProgress(!msg.progress.running || msg.progress.phase !== 'parsing')
        break
      case 'delta':
        this.emit('delta', msg.delta satisfies LibraryDelta)
        break
      case 'log':
        console[msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : 'log'](`[scanner] ${msg.message}`)
        break
    }
  }

  /** Emit at most ~8×/s while parsing; phase changes and completion go out immediately. */
  private emitProgress(immediate: boolean): void {
    const now = Date.now()
    if (immediate || now - this.lastProgressEmit > 120) {
      if (this.progressTimer) {
        clearTimeout(this.progressTimer)
        this.progressTimer = null
      }
      this.lastProgressEmit = now
      this.emit('progress', this.status)
      return
    }
    if (!this.progressTimer) {
      this.progressTimer = setTimeout(() => {
        this.progressTimer = null
        this.lastProgressEmit = Date.now()
        this.emit('progress', this.status)
      }, 120)
    }
  }
}
