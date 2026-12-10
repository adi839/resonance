import { beforeEach, describe, expect, it } from 'vitest'
import type { FeedbackState } from '@shared/types'
import type { DB } from '../db/connection'
import { makeTestDb } from '../db/testDb'
import { FeedbackService } from './feedback'

let db: DB
let fb: FeedbackService
let now = 1_000
let changes: FeedbackState[] = []
let ids: { a: number; b: number; c: number; kito: number }

beforeEach(() => {
  const t = makeTestDb()
  db = t.db
  const album = t.album('Neon Coast', 'Kito')
  ids = { a: t.track('Arrival', 'Kito', album), b: t.track('Night Drive', 'Kito', album), c: t.track('Driveway', 'Oslo Rain', null), kito: t.artist('Kito') }
  now = 1_000
  changes = []
  fb = new FeedbackService(db, { now: () => now, onChange: (s) => changes.push(s) })
})

const rows = () => (db.prepare('SELECT COUNT(*) AS n FROM track_feedback').get() as { n: number }).n

describe('FeedbackService', () => {
  it('lists liked songs newest first and keeps the first like time', () => {
    fb.setLiked(ids.a, true)
    now = 2_000
    fb.setLiked(ids.c, true)
    now = 3_000
    fb.setLiked(ids.a, true) // liking again keeps the original date
    expect(fb.state().liked).toEqual([
      { id: ids.c, at: 2_000 },
      { id: ids.a, at: 1_000 }
    ])
    expect(changes).toHaveLength(3)
    expect(changes[2].liked.map((l) => l.id)).toEqual([ids.c, ids.a])
  })

  it('unliking removes the song and empty rows are pruned', () => {
    fb.setLiked(ids.a, true)
    fb.setLiked(ids.a, false)
    expect(fb.state().liked).toEqual([])
    expect(rows()).toBe(0)
  })

  it('hiding is independent of liking', () => {
    fb.setLiked(ids.b, true)
    fb.setHidden(ids.b, true)
    expect(fb.state()).toMatchObject({ liked: [{ id: ids.b }], hidden: [ids.b] })
    fb.setHidden(ids.b, false)
    expect(fb.state()).toMatchObject({ liked: [{ id: ids.b }], hidden: [] })
    fb.setLiked(ids.b, false)
    expect(rows()).toBe(0)
  })

  it('blocks and unblocks artists', () => {
    fb.setArtistBlocked(ids.kito, true)
    expect(fb.state().blockedArtists).toEqual([ids.kito])
    fb.setArtistBlocked(ids.kito, false)
    expect(fb.state().blockedArtists).toEqual([])
    expect((db.prepare('SELECT COUNT(*) AS n FROM artist_feedback').get() as { n: number }).n).toBe(0)
  })

  it('ignores unknown ids and forgets feedback with the track', () => {
    fb.setLiked(9999, true)
    fb.setArtistBlocked(9999, true)
    expect(changes).toHaveLength(0)
    fb.setLiked(ids.c, true)
    db.prepare('DELETE FROM tracks WHERE id = ?').run(ids.c)
    expect(fb.state().liked).toEqual([])
  })
})
