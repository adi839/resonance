import Database from 'better-sqlite3'
import { MIGRATIONS } from './migrations'

export type DB = Database.Database

/**
 * Open the library database. Main calls with `migrate: true` once at startup;
 * worker threads open their own connections with `migrate: false` (WAL allows concurrent readers).
 */
export function openDatabase(file: string, opts: { migrate: boolean }): DB {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.pragma('temp_store = MEMORY')
  db.pragma('cache_size = -16000')
  if (opts.migrate) migrate(db)
  return db
}

function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number
  const pending = MIGRATIONS.filter((m) => m.version > current).sort((a, b) => a.version - b.version)
  for (const m of pending) {
    db.transaction(() => {
      db.exec(m.sql)
      db.pragma(`user_version = ${m.version}`)
    })()
  }
}
