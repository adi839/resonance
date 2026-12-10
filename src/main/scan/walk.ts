import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isAudioPath } from '@shared/core/audioFormats'

export interface FileEntry {
  path: string
  size: number
  mtimeMs: number
  /** a `.lrc` with the same name sits next to it (from the directory listing; unknown for watcher batches) */
  hasLrc?: boolean
}

const baseKey = (name: string): string => name.slice(0, name.length - extname(name).length).toLowerCase()

const SKIP_DIRS = /^(\$RECYCLE\.BIN|System Volume Information|node_modules|\.git|\.Trash-\d+|@eaDir)$/i
const DIR_CONCURRENCY = 16
const STAT_BATCH = 256

/**
 * Recursively list audio files under `root` with size and mtime. Unreadable directories are skipped.
 * Directories are read concurrently (one readdir call each); ~10× faster than a sequential walk on Windows.
 * Result is sorted by path so scans are deterministic.
 */
export async function walk(root: string): Promise<FileEntry[]> {
  const out: FileEntry[] = []
  const queue = [root]
  let active = 0

  const visit = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return // unreadable or vanished
    }
    const files: string[] = []
    const names: string[] = []
    const lrc = new Set<string>()
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!ent.name.startsWith('.') && !SKIP_DIRS.test(ent.name)) queue.push(join(dir, ent.name))
      } else if (ent.isFile()) {
        if (isAudioPath(ent.name)) {
          files.push(join(dir, ent.name))
          names.push(ent.name)
        } else if (/\.lrc$/i.test(ent.name)) lrc.add(baseKey(ent.name))
      }
    }
    for (let i = 0; i < files.length; i += STAT_BATCH) {
      const batch = files.slice(i, i + STAT_BATCH)
      const stats = await Promise.allSettled(batch.map((f) => stat(f)))
      stats.forEach((r, j) => {
        if (r.status === 'fulfilled') {
          out.push({ path: batch[j], size: r.value.size, mtimeMs: Math.floor(r.value.mtimeMs), hasLrc: lrc.size > 0 && lrc.has(baseKey(names[i + j])) })
        }
      })
    }
  }

  await new Promise<void>((done) => {
    const pump = (): void => {
      if (queue.length === 0 && active === 0) return done()
      while (active < DIR_CONCURRENCY && queue.length) {
        const dir = queue.pop()!
        active++
        void visit(dir).finally(() => {
          active--
          pump()
        })
      }
    }
    pump()
  })

  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** Run `fn` over `items` with at most `limit` in flight, preserving order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  })
  await Promise.all(runners)
  return results
}
