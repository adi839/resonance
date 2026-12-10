import { readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ClearCacheResult, StorageUsage } from '@shared/online'
import type { DB } from '../db/connection'

/**
 * Settings → Storage (brief: "cache size and a cache-clear button"). The cache is what Resonance can get
 * again: online answers (lookups, lyrics found online, Last.fm data) and cover images nothing uses any more.
 * Covers of songs in the library, playlists, history and settings are never touched.
 */

const ONLINE_BYTES_SQL = `SELECT
  (SELECT COALESCE(SUM(LENGTH(key) + COALESCE(LENGTH(body), 0)), 0) FROM http_cache) +
  (SELECT COALESCE(SUM(COALESCE(LENGTH(synced), 0) + COALESCE(LENGTH(plain), 0) + 32), 0) FROM lyrics WHERE source IN ('lrclib', 'none')) +
  (SELECT COUNT(*) * 40 FROM external_similar) + (SELECT COALESCE(SUM(LENGTH(tag) + 32), 0) FROM external_tags) +
  (SELECT COUNT(*) * 32 FROM online_lookups) AS bytes,
  (SELECT COUNT(*) FROM http_cache) + (SELECT COUNT(*) FROM lyrics WHERE source IN ('lrclib', 'none')) +
  (SELECT COUNT(*) FROM external_similar) + (SELECT COUNT(*) FROM external_tags) + (SELECT COUNT(*) FROM online_lookups) AS items`

const COVER_FILE = /^([0-9a-f]{40})_(\d+)\.webp$/

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

async function inBatches<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  return out
}

export class StorageService {
  private clearOnline

  constructor(
    private db: DB,
    private o: { coversDir: string; dbPath: string }
  ) {
    this.clearOnline = db.transaction(() => {
      db.prepare('DELETE FROM http_cache').run()
      db.prepare("DELETE FROM lyrics WHERE source IN ('lrclib', 'none')").run()
      db.prepare("DELETE FROM external_similar WHERE source = 'lastfm'").run()
      db.prepare("DELETE FROM external_tags WHERE source = 'lastfm'").run()
      db.prepare('DELETE FROM online_lookups').run()
    })
  }

  private async coverFiles(): Promise<{ name: string; hash: string; bytes: number }[]> {
    let names: string[] = []
    try {
      names = await readdir(this.o.coversDir)
    } catch {
      return []
    }
    const files = names.map((name) => ({ name, m: COVER_FILE.exec(name) })).filter((f) => f.m)
    return inBatches(files, 128, async (f) => ({ name: f.name, hash: f.m![1], bytes: await sizeOf(join(this.o.coversDir, f.name)) }))
  }

  async usage(): Promise<StorageUsage> {
    const files = await this.coverFiles()
    const online = this.db.prepare(ONLINE_BYTES_SQL).get() as { bytes: number; items: number }
    const covers = this.db.prepare('SELECT COUNT(*) AS n FROM covers').get() as { n: number }
    const databaseBytes = (await sizeOf(this.o.dbPath)) + (await sizeOf(`${this.o.dbPath}-wal`))
    return {
      coverBytes: files.reduce((s, f) => s + f.bytes, 0),
      coverImages: covers.n,
      onlineBytes: online.bytes,
      onlineItems: online.items,
      databaseBytes
    }
  }

  /** Covers that no song, album, artist or playlist points at (songs gone from the library leave these). */
  private unusedCovers(): { id: number; hash: string }[] {
    const used = new Set<number>()
    for (const sql of [
      'SELECT DISTINCT cover_id AS id FROM tracks WHERE cover_id IS NOT NULL',
      'SELECT DISTINCT cover_id AS id FROM albums WHERE cover_id IS NOT NULL',
      'SELECT DISTINCT image_cover_id AS id FROM artists WHERE image_cover_id IS NOT NULL'
    ]) {
      for (const r of this.db.prepare(sql).all() as { id: number }[]) used.add(r.id)
    }
    const playlistHashes = new Set(
      (this.db.prepare('SELECT custom_cover_hash AS h FROM playlists WHERE custom_cover_hash IS NOT NULL').all() as { h: string }[]).map((r) => r.h)
    )
    return (this.db.prepare('SELECT id, hash FROM covers').all() as { id: number; hash: string }[]).filter(
      (c) => !used.has(c.id) && !playlistHashes.has(c.hash)
    )
  }

  async clear(): Promise<ClearCacheResult> {
    const before = this.db.prepare(ONLINE_BYTES_SQL).get() as { bytes: number }
    this.clearOnline()
    const after = this.db.prepare(ONLINE_BYTES_SQL).get() as { bytes: number }
    let freedBytes = Math.max(0, before.bytes - after.bytes)

    // covers: rows nothing uses, then every file without a row (leftovers of those, or of failed imports)
    const unused = this.unusedCovers()
    const del = this.db.prepare('DELETE FROM covers WHERE id = ?')
    this.db.transaction(() => {
      for (const c of unused) del.run(c.id)
    })()
    const known = new Set((this.db.prepare('SELECT hash FROM covers').all() as { hash: string }[]).map((r) => r.hash))
    const stray = (await this.coverFiles()).filter((f) => !known.has(f.hash))
    await inBatches(stray, 64, async (f) => {
      try {
        await unlink(join(this.o.coversDir, f.name))
        freedBytes += f.bytes
      } catch {
        /* in use or gone: the next clear takes it */
      }
    })
    return { freedBytes, removedCovers: new Set([...unused.map((c) => c.hash), ...stray.map((f) => f.hash)]).size }
  }
}
