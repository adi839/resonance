import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { normalize } from '@shared/core/normalize'
import { MIGRATIONS } from '../db/migrations'
import { SearchIndexWriter } from '../db/searchIndex'
import { SearchService } from './search'

/** Timing at library scale (ARCHITECTURE §3: < 30 ms for 20k tracks). Run with BENCH=1. */
describe.skipIf(!process.env.BENCH)('search at 20k tracks', () => {
  it('stays under 30 ms per query', () => {
    const db = new Database(':memory:')
    for (const m of MIGRATIONS) db.exec(m.sql)
    db.prepare("INSERT INTO folders (id, path, added_at) VALUES (1, 'C:/m', 0)").run()
    const syl = ['ka', 'lo', 'mi', 'ra', 'ne', 'so', 'tu', 'vi', 'ba', 'de', 'fo', 'gu', 'ri', 'sha', 'mon', 'tel', 'dar', 'quin']
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const word = () => Array.from({ length: 2 + Math.floor(rnd() * 2) }, () => syl[Math.floor(rnd() * syl.length)]).join('')
    const phrase = (n: number) => Array.from({ length: n }, word).join(' ')
    const insA = db.prepare('INSERT INTO artists (name, sort_name, name_norm) VALUES (?, ?, ?)')
    const insAl = db.prepare('INSERT INTO albums (title, title_norm, album_artist_id, group_key, added_at) VALUES (?, ?, ?, ?, 0)')
    const insT = db.prepare(`INSERT INTO tracks (id, path, folder_id, size, mtime_ms, title, title_norm, album_id, artist_display, duration_ms, added_at, updated_at)
       VALUES (?, ?, 1, 1, 1, ?, ?, ?, ?, 1, 0, 0)`)
    const insTA = db.prepare("INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'primary', 0)")
    db.transaction(() => {
      const artists: { id: number; name: string }[] = []
      for (let i = 0; i < 1500; i++) {
        const name = `${phrase(1 + Math.floor(rnd() * 2))} ${i}`
        artists.push({ id: Number(insA.run(name, normalize(name), normalize(name)).lastInsertRowid), name })
      }
      let tid = 1
      for (let al = 0; al < 1700; al++) {
        const a = artists[Math.floor(rnd() * artists.length)]
        const title = phrase(1 + Math.floor(rnd() * 3))
        const alId = Number(insAl.run(title, normalize(title), a.id, `k${al}`).lastInsertRowid)
        for (let k = 0; k < 12 && tid <= 20000; k++, tid++) {
          const tt = phrase(1 + Math.floor(rnd() * 4))
          insT.run(tid, `C:/m/${tid}`, tt, normalize(tt), alId, a.name)
          insTA.run(tid, a.id)
        }
      }
    })()
    let t = performance.now()
    new SearchIndexWriter(db).rebuildAll()
    const buildMs = performance.now() - t
    // what a forced rescan adds: every track re-synced (delete + read + insert), then the groups once
    const w = new SearchIndexWriter(db)
    const ids = Array.from({ length: 20000 }, (_, i) => i + 1)
    t = performance.now()
    db.transaction(() => w.syncTracks(ids))()
    const syncAllMs = performance.now() - t
    t = performance.now()
    db.transaction(() => w.syncGroups())()
    const groupsMs = performance.now() - t
    console.log(`sync 20k existing tracks ${syncAllMs.toFixed(0)} ms; groups ${groupsMs.toFixed(0)} ms`)
    const svc = new SearchService(db)
    const queries = ['ka', 'kalo', 'mira ne', 'sha', 'montel', 'dar quin', 'vibade', 'xqz', 'tel', 'rasotu', 'kalomi', 'a', 'mon tel dar', 'qinn', 'shamon 12']
    const times: number[] = []
    for (let round = 0; round < 3; round++) {
      for (const q of queries) {
        t = performance.now()
        svc.query(q)
        times.push(performance.now() - t)
      }
    }
    times.sort((a, b) => a - b)
    const p50 = times[Math.floor(times.length * 0.5)]
    const p95 = times[Math.floor(times.length * 0.95)]
    const worst: string[] = queries.map((q) => { const s = performance.now(); const r = svc.query(q); return `${q}=${(performance.now() - s).toFixed(1)}ms/${r.tracks.length}t${r.usedTrigram ? '+tri' : ''}` })
    console.log(`index build ${buildMs.toFixed(0)} ms; query p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${times.at(-1)!.toFixed(1)} ms\n${worst.join('  ')}`)
    expect(p95).toBeLessThan(30)
  })
})
