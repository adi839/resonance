import { resolve, sep } from 'node:path'
import type { DB } from '../db/connection'

export interface FolderRecord {
  id: number
  path: string
}

function norm(p: string): string {
  return resolve(p).replace(/[\\/]+$/, '').toLowerCase()
}

function isInside(child: string, parent: string): boolean {
  const c = norm(child)
  const p = norm(parent)
  return c !== p && c.startsWith(p + sep.toLowerCase())
}

/** Music-folder bookkeeping. Removing a folder disables it and hides its tracks (history is kept). */
export class FolderService {
  constructor(private db: DB) {}

  enabled(): FolderRecord[] {
    return this.db.prepare('SELECT id, path FROM folders WHERE enabled = 1 ORDER BY path').all() as FolderRecord[]
  }

  /**
   * Add a folder. Returns false if it is already covered by an enabled folder.
   * Enabled folders inside the new one are disabled; their tracks are re-homed by the next scan.
   */
  add(rawPath: string): boolean {
    const path = resolve(rawPath)
    const current = this.enabled()
    if (current.some((f) => norm(f.path) === norm(path) || isInside(path, f.path))) return false
    const now = Date.now()
    this.db.transaction(() => {
      for (const f of current) {
        if (isInside(f.path, path)) this.db.prepare('UPDATE folders SET enabled = 0 WHERE id = ?').run(f.id)
      }
      this.db
        .prepare(
          `INSERT INTO folders (path, enabled, added_at) VALUES (?, 1, ?)
           ON CONFLICT(path) DO UPDATE SET enabled = 1`
        )
        .run(path, now)
    })()
    return true
  }

  /** Whether a folder is one of the music folders, or inside one: its songs are in the library. */
  covers(rawPath: string): boolean {
    const path = resolve(rawPath)
    return this.enabled().some((f) => norm(f.path) === norm(path) || isInside(path, f.path))
  }

  remove(id: number): void {
    const now = Date.now()
    this.db.transaction(() => {
      this.db.prepare('UPDATE folders SET enabled = 0 WHERE id = ?').run(id)
      this.db.prepare('UPDATE tracks SET missing = 1, missing_since = ? WHERE folder_id = ? AND missing = 0').run(now, id)
    })()
  }
}
