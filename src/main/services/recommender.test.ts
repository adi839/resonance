import { describe, expect, it } from 'vitest'
import { makeTestDb, type TestDb } from '../db/testDb'
import { RecommenderService } from './recommender'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 10, 12)
const GENRES = ['Rock', 'Jazz', 'Techno', 'Folk']

/** 4 genres × 3 artists × 8 songs; history: lots of Rock and Jazz in sessions. */
function setup(opts: { history?: boolean } = {}): { t: TestDb; ids: number[][][]; recs: RecommenderService; clock: { now: number } } {
  const t = makeTestDb()
  const ids: number[][][] = []
  GENRES.forEach((g, gi) => {
    ids.push([])
    for (let a = 0; a < 3; a++) {
      const artist = `${g} Artist ${a}`
      const album = t.album(`${g} Album ${a}`, artist)
      ids[gi].push([])
      for (let s = 0; s < 8; s++) ids[gi][a].push(t.track(`${g} ${a}.${s}`, artist, album, { genre: g }))
    }
  })
  t.db.prepare('UPDATE tracks SET year = 1970 + 10 * ((id - 1) / 24), added_at = ?').run(NOW - 300 * DAY)
  if (opts.history !== false) {
    const ins = t.db.prepare(`INSERT INTO play_events (track_id, session_id, started_at, ended_at, ms_listened, duration_ms, pct_listened,
      outcome, counted, early_skip, end_reason, context_type, context_id, source)
      VALUES (?, ?, ?, ?, 170000, 180000, 0.95, 'completed', 1, 0, 'ended', 'album', '1', 'user')`)
    const ses = t.db.prepare('INSERT INTO sessions (id, started_at, ended_at) VALUES (?, ?, ?)')
    let at = NOW - 25 * DAY
    for (let s = 1; s <= 40; s++) {
      ses.run(s, at, at + 3_600_000)
      const g = s % 2 // Rock, Jazz
      for (let i = 0; i < 6; i++) {
        const a = (s + i) % 3
        ins.run(ids[g][a][(s * 3 + i) % 5], s, at, at + 170_000)
        at += 180_000
      }
      at += 12 * 3_600_000
    }
  }
  const clock = { now: NOW }
  return { t, ids, recs: new RecommenderService(t.db, () => clock.now), clock }
}

describe('RecommenderService', () => {
  it('builds and stores the day\'s mixes, stable across calls', () => {
    const { recs, t } = setup()
    const home = recs.home(NOW)
    const keys = home.map((m) => m.key)
    expect(keys.filter((k) => k.startsWith('daily-')).length).toBeGreaterThanOrEqual(1)
    expect(keys).toContain('on-repeat')
    expect(home.every((m) => m.trackCount >= 5 && m.coverTrackIds.length >= 1)).toBe(true)
    const daily = home.find((m) => m.key === 'daily-1')!
    expect(daily.coldStart).toBe(false)
    expect(daily.because.length).toBeGreaterThan(0)
    expect(daily.artistIds.length).toBeGreaterThan(0)
    const stored = (t.db.prepare('SELECT COUNT(*) AS n FROM mixes').get() as { n: number }).n
    expect(stored).toBe(home.length)
    // same day, same library → the very same rows
    const again = recs.home(NOW + 3_600_000)
    expect(again.map((m) => m.generatedAt)).toEqual(home.map((m) => m.generatedAt))
    const detail = recs.mix('daily-1', NOW)!
    expect(new Set(detail.trackIds).size).toBe(detail.trackIds.length)
    expect(detail.trackIds.length).toBe(daily.trackCount)
    expect(recs.mix('nope', NOW)).toBeNull()
  })

  it('drops hidden songs and blocked artists from stored mixes at once', () => {
    const { recs, t } = setup()
    const before = recs.mix('on-repeat', NOW)!
    const victim = before.trackIds[0]
    t.db.prepare('INSERT INTO track_feedback (track_id, hidden_at) VALUES (?, ?)').run(victim, NOW)
    const after = recs.mix('on-repeat', NOW)!
    expect(after.trackIds).not.toContain(victim)
    expect(after.trackIds.length).toBe(before.trackIds.length - 1)
    const artistId = (t.db.prepare('SELECT artist_id AS a FROM track_artists WHERE track_id = ?').get(after.trackIds[0]) as { a: number }).a
    t.db.prepare('INSERT INTO artist_feedback (artist_id, not_interested_at) VALUES (?, ?)').run(artistId, NOW)
    const blocked = recs.mix('on-repeat', NOW)
    const artistsLeft = (blocked?.trackIds ?? []).map((id) => (t.db.prepare('SELECT artist_id AS a FROM track_artists WHERE track_id = ?').get(id) as { a: number }).a)
    expect(artistsLeft).not.toContain(artistId)
  })

  it('regenerates on a new day and when the library changes', () => {
    const { recs, t } = setup()
    const first = recs.home(NOW)[0].generatedAt
    expect(recs.home(NOW + DAY)[0].generatedAt).toBe(NOW + DAY)
    t.track('Brand New', 'Rock Artist 0', null, { genre: 'Rock' })
    t.db.prepare('UPDATE tracks SET added_at = ?, updated_at = ? WHERE title = ?').run(NOW + DAY + 1000, NOW + DAY + 1000, 'Brand New')
    const later = recs.home(NOW + DAY + 2000)
    expect(later[0].generatedAt).toBe(NOW + DAY + 2000)
    expect(first).toBe(NOW)
    expect(later.some((m) => m.key === 'recently-added')).toBe(false) // one new song is not a mix
  })

  it('radio: song, artist, album and autoplay seeds', () => {
    const { recs, ids } = setup()
    const seed = ids[0][0][0]
    const r = recs.radio({ type: 'track', id: seed }, { count: 15, exclude: [ids[0][0][1]] })
    expect(r.start).toEqual([seed])
    expect(r.picks).toHaveLength(15)
    expect(r.picks.map((p) => p.id)).not.toContain(seed)
    expect(r.picks.map((p) => p.id)).not.toContain(ids[0][0][1])
    expect(new Set(r.picks.map((p) => p.id)).size).toBe(15)

    const artistId = recs.radio({ type: 'artist', id: 1 }, { count: 5, exclude: [] })
    expect(artistId.start).toHaveLength(1)
    expect(artistId.picks.length).toBe(5)

    const auto = recs.radio({ type: 'tracks', ids: [ids[1][0][0], ids[1][1][0]] }, { count: 10, exclude: [] })
    expect(auto.start).toEqual([])
    expect(auto.picks).toHaveLength(10)
    const jazz = new Set(ids[1].flat())
    expect(auto.picks.filter((p) => jazz.has(p.id)).length).toBeGreaterThanOrEqual(6)

    expect(recs.radio({ type: 'track', id: 99999 }, { count: 5, exclude: [] })).toEqual({ start: [], picks: [] })
  })

  it('smart shuffle never suggests songs from the set; similar lists neighbours', () => {
    const { recs, ids } = setup()
    const album = ids[2][0]
    const picks = recs.smartShuffle({ trackIds: album, exclude: [], count: 6 })
    expect(picks).toHaveLength(6)
    expect(picks.every((p) => !album.includes(p.id))).toBe(true)
    const sim = recs.similar(ids[3][1][2], 5)
    expect(sim).toHaveLength(5)
    expect(sim.every((s) => s.reason === ids[3][1][2])).toBe(true)
  })

  it('cold start: no history → mixes from the library, flagged', () => {
    const { recs } = setup({ history: false })
    const home = recs.home(NOW)
    const daily = home.filter((m) => m.kind === 'daily')
    expect(daily.length).toBeGreaterThanOrEqual(1)
    expect(daily.every((m) => m.coldStart)).toBe(true)
    expect(home.some((m) => m.kind === 'onRepeat')).toBe(false)
  })

  it('an empty library gives no mixes and does not keep trying all day', () => {
    const t = makeTestDb()
    const recs = new RecommenderService(t.db, () => NOW)
    expect(recs.home(NOW)).toEqual([])
    expect(recs.home(NOW + 1000)).toEqual([])
    expect(recs.radio({ type: 'artist', id: 1 }, { count: 5, exclude: [] }).picks).toEqual([])
  })
})
