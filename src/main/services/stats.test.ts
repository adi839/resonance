import { beforeEach, describe, expect, it } from 'vitest'
import { trackAffinity, type AffinityEvent } from '@shared/core/recommender/affinity'
import type { PlayEventInput } from '@shared/types'
import type { DB } from '../db/connection'
import { makeTestDb } from '../db/testDb'
import { HistoryService } from './history'
import { StatsService } from './stats'

let db: DB
let history: HistoryService
let stats: StatsService
let id: Record<'arrival' | 'night' | 'coast' | 'something' | 'come' | 'duet' | 'loose', number>
let artistId: Record<'kito' | 'beatles' | 'lumen' | 'oslo', number>
let albumId: Record<'neon' | 'abbey', number>
let genreId: Record<'electronic' | 'rock', number>

/** "now" for these tests: Wednesday 2 December 2026, 15:00 local time. */
const NOW = new Date(2026, 11, 2, 15, 0, 0).getTime()
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime()
const daysAgo = (n: number, h = 12) => {
  const d = new Date(NOW)
  d.setDate(d.getDate() - n)
  d.setHours(h, 0, 0, 0)
  return d.getTime()
}

function play(trackId: number, startedAt: number, msListened = 180_000, endReason: PlayEventInput['endReason'] = 'ended'): void {
  const r = history.log(
    { trackId, startedAt, endedAt: startedAt + msListened, msListened, durationMs: 180_000, endReason, contextType: null, contextId: null, source: 'user' },
    NOW + 86_400_000
  )
  if (!r) throw new Error('not logged')
}
const skip = (trackId: number, startedAt: number, ms = 4_000) => play(trackId, startedAt, ms, 'next')

beforeEach(() => {
  const t = makeTestDb()
  db = t.db
  albumId = { neon: t.album('Neon Coast', 'Kito'), abbey: t.album('Abbey Road', 'The Beatles') }
  id = {
    arrival: t.track('Arrival', 'Kito', albumId.neon, { genre: 'Electronic' }),
    night: t.track('Night Drive', ['Kito', 'Lumen'], albumId.neon, { genre: 'Electronic' }),
    coast: t.track('Coast', 'Kito', albumId.neon, { genre: 'Electronic' }),
    something: t.track('Something', 'The Beatles', albumId.abbey, { genre: 'Rock' }),
    come: t.track('Come Together', 'The Beatles', albumId.abbey, { genre: 'Rock' }),
    duet: t.track('Duet', ['Lumen', 'Kito'], null),
    loose: t.track('Driveway', 'Oslo Rain', null)
  }
  artistId = { kito: t.artist('Kito'), beatles: t.artist('The Beatles'), lumen: t.artist('Lumen'), oslo: t.artist('Oslo Rain') }
  genreId = { electronic: t.genre('Electronic'), rock: t.genre('Rock') }
  history = new HistoryService(db)
  stats = new StatsService(db)
})

describe('overview', () => {
  beforeEach(() => {
    // inside the last 4 weeks
    play(id.night, daysAgo(1, 20))
    play(id.night, daysAgo(2, 20))
    play(id.night, daysAgo(3, 9))
    play(id.arrival, daysAgo(1, 21))
    play(id.arrival, daysAgo(2, 21), 60_000, 'next') // counted, partial
    play(id.something, daysAgo(0, 8))
    play(id.duet, daysAgo(5, 13))
    skip(id.coast, daysAgo(1, 22))
    skip(id.coast, daysAgo(2, 22))
    skip(id.coast, daysAgo(3, 22), 15_000)
    // 2 months ago: only in 6 months / all time
    for (let i = 0; i < 5; i++) play(id.come, daysAgo(60 + i, 18))
  })

  it('ranks top tracks by counted plays, then time listened, within the window', () => {
    const o = stats.overview('4w', NOW)
    expect(o.top.tracks.map((e) => e.id)).toEqual([id.night, id.arrival, id.something, id.duet])
    expect(o.top.tracks[1]).toEqual({ id: id.arrival, plays: 2, ms: 240_000 })
    expect(o.plays).toBe(7)
    expect(o.skips).toBe(3)
    expect(o.tracks).toBe(4)
    expect(o.totalMs).toBe(3 * 180_000 + 240_000 + 2 * 180_000 + 4_000 + 4_000 + 15_000)

    const six = stats.overview('6m', NOW)
    expect(six.top.tracks[0]).toEqual({ id: id.come, plays: 5, ms: 900_000 })
  })

  it('credits every artist on a track once, and rolls up albums and genres', () => {
    const o = stats.overview('4w', NOW)
    // Kito: night 3 + arrival 2 + duet 1; Lumen: night 3 + duet 1; Beatles: something 1
    expect(o.top.artists.map((e) => [e.id, e.plays])).toEqual([
      [artistId.kito, 6],
      [artistId.lumen, 4],
      [artistId.beatles, 1]
    ])
    expect(o.artists).toBe(3)
    expect(o.top.albums.map((e) => [e.id, e.plays])).toEqual([
      [albumId.neon, 5],
      [albumId.abbey, 1]
    ])
    expect(o.top.genres.map((e) => [e.id, e.plays])).toEqual([
      [genreId.electronic, 5],
      [genreId.rock, 1]
    ])
  })

  it('lists the most skipped tracks', () => {
    expect(stats.overview('4w', NOW).mostSkipped).toEqual([{ id: id.coast, skips: 3, plays: 0 }])
  })

  it('buckets the heatmap by local weekday and hour, and the series by day / week / month', () => {
    const o = stats.overview('4w', NOW)
    const wd = new Date(daysAgo(1, 20)).getDay()
    expect(o.heatmap[wd][20]).toBe(180_000)
    expect(o.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(o.totalMs)

    expect(o.seriesUnit).toBe('day')
    expect(o.series).toHaveLength(28)
    expect(o.series[27]).toEqual({ start: '2026-12-02', ms: 180_000 })
    expect(o.series[0].start).toBe('2026-11-05')

    const six = stats.overview('6m', NOW)
    expect(six.seriesUnit).toBe('week')
    expect(six.series).toHaveLength(26)
    expect(six.series.reduce((a, b) => a + b.ms, 0)).toBe(six.totalMs)

    const all = stats.overview('all', NOW)
    expect(all.seriesUnit).toBe('month')
    expect(all.series.map((s) => s.start)).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])
    expect(all.series.reduce((a, b) => a + b.ms, 0)).toBe(all.totalMs)
  })

  it('computes the current and longest streaks of local days', () => {
    // counted plays today, 1, 2, 3 and 5 days ago (+ 60–64 days ago, five in a row)
    const o = stats.overview('4w', NOW)
    expect(o.streak.current).toBe(4)
    expect(o.streak.longest).toBe(5)
  })

  it('reports all-time totals for the cold-start note', () => {
    const o = stats.overview('4w', NOW)
    expect(o.totalCountedAllTime).toBe(12)
    expect(o.firstPlayedAt).toBe(daysAgo(64, 18))
  })
})

describe('forgotten favourites', () => {
  it('finds top tracks not played for 60 days, skipping recent, rare and hidden ones', () => {
    for (let i = 0; i < 7; i++) play(id.come, daysAgo(100 + i))
    for (let i = 0; i < 6; i++) play(id.something, daysAgo(90 + i))
    for (let i = 0; i < 8; i++) play(id.night, daysAgo(i)) // favourite, but recent
    play(id.arrival, daysAgo(200)) // played once: not a favourite yet
    for (let i = 0; i < 6; i++) play(id.coast, daysAgo(120 + i))
    db.prepare('INSERT INTO track_feedback (track_id, hidden_at) VALUES (?, 1)').run(id.coast)
    // pad the library's history so the top 10 % holds three tracks
    const t = db.prepare('SELECT MAX(id) AS m FROM tracks').get() as { m: number }
    for (let k = 0; k < 25; k++) {
      const tid = t.m + 1 + k
      db.prepare(`INSERT INTO tracks (id, path, folder_id, size, mtime_ms, title, title_norm, artist_display, duration_ms, added_at, updated_at)
        VALUES (?, ?, 1, 1, 1, 'pad', 'pad', 'x', 180000, 0, 0)`).run(tid, `C:/m/pad${k}.mp3`)
      play(tid, daysAgo(150), 40_000, 'next')
    }
    const f = stats.forgotten(NOW)
    expect(f.map((x) => x.id)).toEqual([id.come, id.something])
    expect(f[0]).toMatchObject({ plays: 7, lastPlayedAt: daysAgo(100) })
  })

  it("uses the same event weights in SQL as the shared affinity code", async () => {
    play(id.night, daysAgo(10))
    play(id.night, daysAgo(9), 60_000, 'next')
    skip(id.night, daysAgo(8), 3_000)
    skip(id.night, daysAgo(7), 20_000)
    play(id.night, daysAgo(6), 2_000, 'stop')
    const events = (db.prepare('SELECT * FROM play_events').all() as Record<string, number | string>[]).map(
      (r): AffinityEvent => ({ trackId: r.track_id as number, at: r.started_at as number, counted: r.counted === 1, outcome: r.outcome as AffinityEvent['outcome'], earlySkip: r.early_skip === 1, pct: r.pct_listened as number })
    )
    const js = trackAffinity(events, NOW, { halfLifeDays: Infinity }).get(id.night)!
    const sqlRow = db.prepare(`SELECT SUM(${(await import('@shared/core/recommender/affinity')).EVENT_WEIGHT_SQL}) AS w, COUNT(*) AS n, SUM(outcome = 'completed') AS c FROM play_events`).get() as { w: number; n: number; c: number }
    const { affinityFromTotals } = await import('@shared/core/recommender/affinity')
    expect(affinityFromTotals(sqlRow.w, sqlRow.n, sqlRow.c, false)).toBeCloseTo(js, 9)
  })
})

describe('Wrapped', () => {
  beforeEach(() => {
    // October 2026
    play(id.arrival, at(2026, 10, 30, 9))
    play(id.loose, at(2026, 10, 31, 23))
    // November 2026
    play(id.night, at(2026, 11, 1, 8))
    play(id.night, at(2026, 11, 2, 22))
    play(id.night, at(2026, 11, 3, 22))
    play(id.arrival, at(2026, 11, 3, 23))
    play(id.something, at(2026, 11, 3, 23, 30))
    play(id.come, at(2026, 11, 20, 14))
    skip(id.coast, at(2026, 11, 21, 14))
    // December
    play(id.duet, at(2026, 12, 1, 10))
  })

  it('summarises a month', () => {
    const w = stats.wrapped({ year: 2026, month: 11 })
    expect(w.plays).toBe(6)
    expect(w.totalMs).toBe(6 * 180_000 + 4_000)
    expect(w.topTracks[0]).toEqual({ id: id.night, plays: 3, ms: 540_000 })
    expect(w.topArtists[0]).toMatchObject({ id: artistId.kito, plays: 4 })
    expect(w.topAlbums[0]).toMatchObject({ id: albumId.neon, plays: 4 })
    expect(w.tracks).toBe(4)
    expect(w.albums).toBe(2)
    // Arrival was first heard in October; Lumen is first heard with Night Drive
    expect(w.newTracks).toBe(3)
    expect(w.newArtists).toBe(2)
    expect(w.busiestDay).toEqual({ date: '2026-11-03', ms: 540_000 })
    expect(w.longestStreak).toBe(3)
    expect(w.firstTrack).toEqual({ id: id.night, at: at(2026, 11, 1, 8) })
    expect(w.previousMs).toBe(360_000)
    expect(w.hours[22]).toBe(360_000)
    expect(w.topMonth).toBeNull()
  })

  it('summarises a year and lists the periods with plays', () => {
    const y = stats.wrapped({ year: 2026 })
    expect(y.plays).toBe(9)
    expect(y.topMonth).toEqual({ month: 11, ms: 6 * 180_000 + 4_000 })
    expect(y.previousMs).toBeNull()
    expect(stats.periods()).toEqual([{ year: 2026, months: [12, 11, 10] }])
  })

  it('is empty for a period without plays', () => {
    const w = stats.wrapped({ year: 2025, month: 3 })
    expect(w).toMatchObject({ plays: 0, totalMs: 0, topTracks: [], busiestDay: null, firstTrack: null, longestStreak: 0 })
  })
})
