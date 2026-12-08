import { watch, type FSWatcher } from 'chokidar'
import { resolve } from 'node:path'
import { isAudioPath } from '@shared/core/audioFormats'
import type { ScannerController } from './scannerController'

const SKIP_DIR_RE = /[\\/](\$RECYCLE\.BIN|System Volume Information|\.git|node_modules|\.Trash-\d+)$/i
const DEBOUNCE_MS = 1500

/**
 * Live folder watching. Events are debounced into batches and handed to the scanner worker,
 * which re-reads tags for added/changed files and soft-deletes removed ones (moves are
 * detected there, so history survives renames).
 */
export class LibraryWatcher {
  private watcher: FSWatcher | null = null
  private changed = new Set<string>()
  private removed = new Set<string>()
  private removedDirs = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private folders: string[] = []

  constructor(private scanner: ScannerController) {}

  async sync(folders: string[]): Promise<void> {
    const next = folders.map((f) => resolve(f)).sort()
    if (this.watcher && next.join('|') === this.folders.join('|')) return
    await this.close()
    this.folders = next
    if (next.length === 0) return
    this.watcher = watch(next, {
      ignoreInitial: true,
      persistent: true,
      ignorePermissionErrors: true,
      awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 250 },
      ignored: (path, stats) => {
        if (SKIP_DIR_RE.test(path)) return true
        if (stats?.isFile()) return !isAudioPath(path)
        return false
      }
    })
    this.watcher
      .on('add', (p) => this.queue('changed', p))
      .on('change', (p) => this.queue('changed', p))
      .on('unlink', (p) => this.queue('removed', p))
      .on('unlinkDir', (p) => this.queue('removedDir', p))
      .on('error', (err) => console.warn('[watcher]', err))
  }

  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const w = this.watcher
    this.watcher = null
    this.folders = []
    if (w) await w.close()
  }

  private queue(kind: 'changed' | 'removed' | 'removedDir', rawPath: string): void {
    const p = resolve(rawPath)
    if (kind === 'changed') {
      if (!isAudioPath(p)) return
      this.removed.delete(p)
      this.changed.add(p)
    } else if (kind === 'removed') {
      if (!isAudioPath(p)) return
      this.changed.delete(p)
      this.removed.add(p)
    } else {
      this.removedDirs.add(p)
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), DEBOUNCE_MS)
  }

  private flush(): void {
    this.timer = null
    const changed = [...this.changed]
    const removed = [...this.removed]
    const removedDirs = [...this.removedDirs]
    this.changed.clear()
    this.removed.clear()
    this.removedDirs.clear()
    this.scanner.paths(changed, removed, removedDirs)
  }
}
