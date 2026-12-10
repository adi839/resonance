import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { StorageService } from './storage'

const H = (c: string): string => c.repeat(40)
let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('storage', () => {
  it('measures, then clears online data and covers nothing uses, keeping everything else', async () => {
    dir = mkdtempSync(join(tmpdir(), 'resonance-storage-'))
    const t = makeTestDb()
    const used = Number(t.db.prepare("INSERT INTO covers (hash, source) VALUES (?, 'embedded')").run(H('a')).lastInsertRowid)
    t.db.prepare("INSERT INTO covers (hash, source) VALUES (?, 'embedded')").run(H('b'))
    t.db.prepare("INSERT INTO covers (hash, source) VALUES (?, 'custom')").run(H('c'))
    const album = t.album('Neon Coast', 'Kito & Mara')
    const song = t.track('Arrival', 'Kito & Mara', album)
    t.db.prepare('UPDATE tracks SET cover_id = ? WHERE id = ?').run(used, song)
    t.db.prepare("INSERT INTO playlists (name, kind, custom_cover_hash, created_at, updated_at) VALUES ('Mine', 'manual', ?, 0, 0)").run(H('c'))
    for (const h of ['a', 'b', 'c', 'd']) for (const size of [64, 256]) writeFileSync(join(dir, `${H(h)}_${size}.webp`), Buffer.alloc(1000))
    writeFileSync(join(dir, 'notes.txt'), 'not a cover')
    t.db.prepare("INSERT INTO http_cache (key, status, body, fetched_at, expires_at) VALUES ('https://x', 200, '{\"a\":1}', 0, 9e15)").run()
    t.db.prepare("INSERT INTO lyrics (track_id, source, plain, fetched_at) VALUES (?, 'lrclib', 'la la', 0)").run(song)
    t.db.prepare("INSERT INTO online_lookups (kind, entity_id, status, looked_at) VALUES ('cover-album', 1, 'none', 0)").run()
    const storage = new StorageService(t.db, { coversDir: dir, dbPath: join(dir, 'missing.db') })

    const before = await storage.usage()
    expect(before.coverBytes).toBe(8000)
    expect(before.coverImages).toBe(3)
    expect(before.onlineItems).toBe(3)
    expect(before.onlineBytes).toBeGreaterThan(0)

    const r = await storage.clear()
    expect(r.removedCovers).toBe(2) // b (no one uses it) and d (a file without a row)
    expect(r.freedBytes).toBeGreaterThanOrEqual(4000)
    expect(readdirSync(dir).sort()).toEqual([`${H('a')}_256.webp`, `${H('a')}_64.webp`, `${H('c')}_256.webp`, `${H('c')}_64.webp`, 'notes.txt'])
    expect(t.db.prepare('SELECT hash FROM covers ORDER BY hash').pluck().all()).toEqual([H('a'), H('c')])
    const after = await storage.usage()
    expect(after.onlineItems).toBe(0)
    expect(t.db.prepare('SELECT COUNT(*) FROM tracks').pluck().get()).toBe(1)
    expect(t.db.prepare('SELECT COUNT(*) FROM playlists').pluck().get()).toBe(1)
  })
})
