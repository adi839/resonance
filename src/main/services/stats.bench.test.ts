import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { HistoryService } from './history'
import { StatsService } from './stats'

/**
 * Stats on a heavy history: 20k tracks, 100k plays over five years. Skipped unless BENCH=1.
 *   BENCH=1 npx vitest run src/main/services/stats.bench.test.ts
 */
describe.skipIf(!process.env.BENCH)('stats benchmark', () => {
  it('answers overview and Wrapped quickly', () => {
    const { db } = makeTestDb()
    const now = new Date(2026, 11, 2, 15).getTime()
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 0x1_0000_0000)
    db.transaction(() => {
      const ar = db.prepare('INSERT INTO artists (id, name, sort_name, name_norm) VALUES (?, ?, ?, ?)')
      for (let a = 1; a <= 1500; a++) ar.run(a, `Artist ${a}`, `artist ${a}`, `artist ${a}`)
      const al = db.prepare('INSERT INTO albums (id, title, title_norm, album_artist_id, group_key, added_at) VALUES (?, ?, ?, ?, ?, 0)')
      for (let a = 1; a <= 2000; a++) al.run(a, `Album ${a}`, `album ${a}`, 1 + (a % 1500), `k${a}`)
      const g = db.prepare('INSERT INTO genres (id, name, name_norm) VALUES (?, ?, ?)')
      for (let i = 1; i <= 40; i++) g.run(i, `Genre ${i}`, `genre ${i}`)
      const tr = db.prepare(`INSERT INTO tracks (id, path, folder_id, size, mtime_ms, title, title_norm, album_id, artist_display, duration_ms, added_at, updated_at)
        VALUES (?, ?, 1, 1, 1, ?, ?, ?, 'x', 200000, 0, 0)`)
      const ta = db.prepare("INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'primary', 0)")
      const tf = db.prepare("INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'featured', 1)")
      const tg = db.prepare('INSERT INTO track_genres (track_id, genre_id) VALUES (?, ?)')
      for (let t = 1; t <= 20_000; t++) {
        const album = 1 + (t % 2000)
        tr.run(t, `C:/m/${t}.mp3`, `Track ${t}`, `track ${t}`, album)
        ta.run(t, 1 + (album % 1500))
        if (t % 9 === 0) tf.run(t, 1 + ((album + 7) % 1500))
        tg.run(t, 1 + (t % 40))
      }
      // 100k events, skewed towards favourites, in sessions
      const ins = db.prepare(`INSERT INTO play_events (track_id, session_id, started_at, ended_at, ms_listened, duration_ms, pct_listened,
        outcome, counted, early_skip, end_reason, context_type, context_id, source, tz_offset_min)
        VALUES (?, ?, ?, ?, ?, 200000, ?, ?, ?, ?, 'next', 'album', '1', 'user', ?)`)
      const ses = db.prepare('INSERT INTO sessions (id, started_at, ended_at) VALUES (?, ?, ?)')
      let t = now - 5 * 365 * 86_400_000
      let session = 0
      for (let i = 0; i < 100_000; i++) {
        if (i % 12 === 0) {
          t += (0.5 + rnd() * 30) * 3_600_000
          ses.run(++session, t, t + 3_600_000)
        }
        const track = rnd() < 0.6 ? 1 + Math.floor(rnd() ** 3 * 2000) : 1 + Math.floor(rnd() * 20_000)
        const skip = rnd() < 0.2
        const ms = skip ? Math.floor(rnd() * 25_000) : 30_000 + Math.floor(rnd() * 170_000)
        ins.run(track, session, t, t + ms, ms, ms / 200_000, skip ? 'skipped' : ms > 180_000 ? 'completed' : 'partial', skip ? 0 : 1, skip && ms < 10_000 ? 1 : 0, -new Date(t).getTimezoneOffset())
        t += ms + 2_000
      }
      db.exec(`INSERT INTO track_stats (track_id, play_count, skip_count, early_skip_count, ms_total, first_played_at, last_played_at)
        SELECT track_id, SUM(counted), SUM(outcome = 'skipped'), SUM(early_skip), SUM(ms_listened), MIN(started_at), MAX(started_at)
        FROM play_events GROUP BY track_id`)
    })()
    db.exec('ANALYZE')
    new HistoryService(db) // statements compile against the seeded schema
    const stats = new StatsService(db)
    const time = (label: string, fn: () => unknown, runs = 5) => {
      fn()
      const ts: number[] = []
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now()
        fn()
        ts.push(performance.now() - t0)
      }
      ts.sort((a, b) => a - b)
      console.log(`${label}: median ${ts[Math.floor(runs / 2)].toFixed(1)} ms, max ${ts[runs - 1].toFixed(1)} ms`)
      return ts[Math.floor(runs / 2)]
    }
    const o4 = time('overview 4w', () => stats.overview('4w', now))
    const o6 = time('overview 6m', () => stats.overview('6m', now))
    const oa = time('overview all', () => stats.overview('all', now))
    time('forgotten', () => stats.forgotten(now))
    time('periods', () => stats.periods())
    const wm = time('wrapped month', () => stats.wrapped({ year: 2026, month: 11 }))
    const wy = time('wrapped year', () => stats.wrapped({ year: 2025 }))
    console.log('events in last 4w:', stats.overview('4w', now).plays, '| all-time counted:', stats.overview('all', now).totalCountedAllTime)
    expect(Math.max(o4, o6, oa, wm, wy)).toBeLessThan(1000)
  }, 120_000)
})
