import { beforeEach, describe, expect, it } from 'vitest'
import type { PlayEventInput } from '@shared/types'
import type { DB } from '../db/connection'
import { makeTestDb } from '../db/testDb'
import { HistoryService, SESSION_GAP_MS } from './history'

let db: DB
let paused = false
let history: HistoryService
let ids: { a1: number; a2: number; b1: number; loose: number; albumA: number; albumB: number }
const T0 = new Date(2026, 10, 3, 20, 0, 0).getTime()
const MIN = 60_000

function ev(trackId: number, at: number, msListened: number, endReason: PlayEventInput['endReason'] = 'ended', extra: Partial<PlayEventInput> = {}): PlayEventInput {
  return { trackId, startedAt: at, endedAt: at + msListened, msListened, durationMs: 180_000, endReason, contextType: 'album', contextId: null, source: 'user', ...extra }
}

beforeEach(() => {
  const t = makeTestDb()
  db = t.db
  const albumA = t.album('Neon Coast', 'Kito')
  const albumB = t.album('Abbey Road', 'The Beatles')
  ids = {
    albumA,
    albumB,
    a1: t.track('Arrival', 'Kito', albumA),
    a2: t.track('Night Drive', 'Kito', albumA),
    b1: t.track('Something', 'The Beatles', albumB),
    loose: t.track('Driveway', 'Oslo Rain', null)
  }
  paused = false
  history = new HistoryService(db, () => paused)
})

const stats = (id: number) => db.prepare('SELECT * FROM track_stats WHERE track_id = ?').get(id) as Record<string, number>

describe('HistoryService.log', () => {
  it('classifies in main and keeps track_stats in step', () => {
    const r1 = history.log(ev(ids.a1, T0, 180_000, 'ended'), T0 + 10 * MIN)
    const r2 = history.log(ev(ids.a1, T0 + 4 * MIN, 5_000, 'next'), T0 + 10 * MIN)
    const r3 = history.log(ev(ids.a1, T0 + 5 * MIN, 45_000, 'next'), T0 + 10 * MIN)
    expect(r1).toMatchObject({ counted: true, outcome: 'completed' })
    expect(r2).toMatchObject({ counted: false, outcome: 'skipped', earlySkip: true })
    expect(r3).toMatchObject({ counted: true, outcome: 'partial' })
    expect(stats(ids.a1)).toMatchObject({ play_count: 2, skip_count: 1, early_skip_count: 1, ms_total: 230_000, first_played_at: T0, last_played_at: T0 + 5 * MIN })
    const row = db.prepare('SELECT * FROM play_events WHERE id = ?').get(r1!.id) as Record<string, unknown>
    expect(row).toMatchObject({ outcome: 'completed', end_reason: 'ended', context_type: 'album', source: 'user', tz_offset_min: -new Date(T0).getTimezoneOffset() })
  })

  it('groups plays into sessions split by a 30-minute gap', () => {
    const a = history.log(ev(ids.a1, T0, 180_000), T0 + DAY)
    const b = history.log(ev(ids.a2, T0 + 3 * MIN + SESSION_GAP_MS - 1, 60_000), T0 + DAY)
    const c = history.log(ev(ids.b1, T0 + 3 * MIN + SESSION_GAP_MS + 60_000 + SESSION_GAP_MS + 1, 60_000), T0 + DAY)
    expect(a!.sessionId).toBe(b!.sessionId)
    expect(c!.sessionId).not.toBe(b!.sessionId)
    const s = db.prepare('SELECT * FROM sessions ORDER BY id').all() as { started_at: number; ended_at: number }[]
    expect(s).toHaveLength(2)
    expect(s[0].ended_at).toBe(T0 + 3 * MIN + SESSION_GAP_MS - 1 + 60_000)
  })

  it('logs nothing while history is paused, for unknown tracks, or when nothing was heard', () => {
    paused = true
    expect(history.log(ev(ids.a1, T0, 100_000), T0 + DAY)).toBeNull()
    paused = false
    expect(history.log(ev(9999, T0, 100_000), T0 + DAY)).toBeNull()
    expect(history.log(ev(ids.a1, T0, 400, 'next'), T0 + DAY)).toBeNull()
    expect(history.count()).toBe(0)
  })

  it('caps heard time at the wall time the play spanned and future timestamps at now', () => {
    const r = history.log({ ...ev(ids.a1, T0, 0), endedAt: T0 + 20_000, msListened: 500_000 }, T0 + DAY)
    expect(stats(ids.a1).ms_total).toBe(21_000)
    expect(r!.counted).toBe(false)
    history.log({ ...ev(ids.a2, T0, 50_000), endedAt: T0 + 10 * DAY }, T0 + 60_000)
    const row = db.prepare('SELECT ended_at FROM play_events WHERE track_id = ?').get(ids.a2) as { ended_at: number }
    expect(row.ended_at).toBe(T0 + 120_000)
  })

  it('falls back to the tag duration when the engine did not know it', () => {
    const r = history.log({ ...ev(ids.a1, T0, 100_000), durationMs: 0 }, T0 + DAY)
    expect(r!.pct).toBeCloseTo(100_000 / 180_000, 5)
  })
})

const DAY = 86_400_000

describe('HistoryService.recent', () => {
  it('returns one card per context, newest first, mapping other contexts to the album', () => {
    history.log(ev(ids.a1, T0, 60_000, 'next', { contextType: 'album', contextId: String(ids.albumA) }), T0 + DAY)
    history.log(ev(ids.a2, T0 + MIN, 60_000, 'next', { contextType: 'album', contextId: String(ids.albumA) }), T0 + DAY)
    history.log(ev(ids.b1, T0 + 2 * MIN, 60_000, 'next', { contextType: 'search', contextId: 'q:something' }), T0 + DAY)
    history.log(ev(ids.loose, T0 + 3 * MIN, 60_000, 'next', { contextType: 'library', contextId: 'songs:title:asc' }), T0 + DAY)
    history.log(ev(ids.a1, T0 + 4 * MIN, 60_000, 'next', { contextType: 'artist', contextId: '1' }), T0 + DAY)
    expect(history.recent(10)).toEqual([
      { kind: 'artist', id: 1, trackId: ids.a1, playedAt: T0 + 4 * MIN },
      { kind: 'track', id: ids.loose, trackId: ids.loose, playedAt: T0 + 3 * MIN },
      { kind: 'album', id: ids.albumB, trackId: ids.b1, playedAt: T0 + 2 * MIN },
      { kind: 'album', id: ids.albumA, trackId: ids.a2, playedAt: T0 + MIN }
    ])
    expect(history.recent(2)).toHaveLength(2)
  })

  it('clears everything', () => {
    history.log(ev(ids.a1, T0, 60_000), T0 + DAY)
    history.clear()
    expect(history.count()).toBe(0)
    expect(history.recent(5)).toEqual([])
    expect(db.prepare('SELECT COUNT(*) AS n FROM track_stats').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
  })
})
