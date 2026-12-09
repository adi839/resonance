import Database from 'better-sqlite3'
import { normalize } from '@shared/core/normalize'
import type { DB } from './connection'
import { MIGRATIONS } from './migrations'

export interface TestDb {
  db: DB
  artist(name: string): number
  album(title: string, artistName: string): number
  genre(name: string): number
  track(title: string, artists: string | string[], albumId: number | null, opts?: { genre?: string; durationMs?: number }): number
}

/** In-memory database with the real schema and small helpers to add library rows (unit tests only). */
export function makeTestDb(): TestDb {
  const db: DB = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  for (const m of MIGRATIONS) db.exec(m.sql)
  db.prepare("INSERT INTO folders (id, path, added_at) VALUES (1, 'C:/m', 0)").run()
  let nextTrack = 1

  const artist = (name: string): number => {
    db.prepare('INSERT OR IGNORE INTO artists (name, sort_name, name_norm) VALUES (?, ?, ?)').run(name, normalize(name), normalize(name))
    return (db.prepare('SELECT id FROM artists WHERE name_norm = ?').get(normalize(name)) as { id: number }).id
  }
  const album = (title: string, artistName: string): number => {
    const a = artist(artistName)
    return Number(
      db.prepare('INSERT INTO albums (title, title_norm, album_artist_id, group_key, added_at) VALUES (?, ?, ?, ?, 0)').run(title, normalize(title), a, `${a}:${normalize(title)}`).lastInsertRowid
    )
  }
  const genre = (name: string): number => {
    db.prepare('INSERT OR IGNORE INTO genres (name, name_norm) VALUES (?, ?)').run(name, normalize(name))
    return (db.prepare('SELECT id FROM genres WHERE name_norm = ?').get(normalize(name)) as { id: number }).id
  }
  const track = (title: string, artists: string | string[], albumId: number | null, opts: { genre?: string; durationMs?: number } = {}): number => {
    const id = nextTrack++
    const names = Array.isArray(artists) ? artists : [artists]
    db.prepare(
      `INSERT INTO tracks (id, path, folder_id, size, mtime_ms, title, title_norm, album_id, artist_display, duration_ms, added_at, updated_at)
       VALUES (?, ?, 1, 1, 1, ?, ?, ?, ?, ?, 0, 0)`
    ).run(id, `C:/m/${id}.mp3`, title, normalize(title), albumId, names.join(', '), opts.durationMs ?? 180_000)
    names.forEach((n, i) =>
      db.prepare('INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, ?, ?)').run(id, artist(n), i === 0 ? 'primary' : 'featured', i)
    )
    if (opts.genre) db.prepare('INSERT INTO track_genres (track_id, genre_id) VALUES (?, ?)').run(id, genre(opts.genre))
    return id
  }
  return { db, artist, album, genre, track }
}
