import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { PlaylistService } from './playlists'
import { compileRules, sanitizeRules } from './smartRules'
import type { SmartRules } from '@shared/playlists'

const DAY = 86_400_000
const NOW = 1_800_000_000_000

function setup() {
  const t = makeTestDb()
  const album = t.album('Opera', 'Queen')
  const a = t.track('Bohemian Rhapsody', 'Queen', album, { genre: 'Rock', durationMs: 354_000 })
  const b = t.track('Love of My Life', 'Queen', album, { genre: 'Rock', durationMs: 219_000 })
  const c = t.track('Señorita', ['Shawn Mendes', 'Camila Cabello'], null, { genre: 'Pop', durationMs: 191_000 })
  const d = t.track('Strobe', 'deadmau5', null, { genre: 'Electronic', durationMs: 637_000 })
  t.db.prepare('UPDATE tracks SET year = 1975, added_at = ? WHERE album_id = ?').run(NOW - 400 * DAY, album)
  t.db.prepare('UPDATE tracks SET year = 2019, added_at = ? WHERE id = ?').run(NOW - 2 * DAY, c)
  t.db.prepare('UPDATE tracks SET year = 2009, added_at = ?, isrc = ? WHERE id = ?').run(NOW - 40 * DAY, 'USUS10900001', d)
  t.db.prepare('INSERT INTO track_stats (track_id, play_count, skip_count, last_played_at) VALUES (?, 12, 1, ?), (?, 2, 5, ?)').run(a, NOW - DAY, d, NOW - 100 * DAY)
  t.db.prepare('INSERT INTO track_feedback (track_id, liked_at) VALUES (?, ?)').run(b, NOW - DAY)
  let changes = 0
  const svc = new PlaylistService(t.db, { now: () => NOW, onChange: () => changes++ })
  return { t, svc, ids: { a, b, c, d }, changes: () => changes }
}

describe('PlaylistService', () => {
  it('creates playlists with default names and lists them by name with counts', () => {
    const { svc, ids } = setup()
    const p1 = svc.create({})
    const p2 = svc.create({ name: '  Road trip  ', trackIds: [ids.a, ids.c] })
    expect(p1.name).toBe('My playlist #1')
    expect(svc.create({}).name).toBe('My playlist #2')
    expect(p2).toMatchObject({ name: 'Road trip', kind: 'manual', trackCount: 2, durationMs: 354_000 + 191_000 })
    expect(svc.list().map((p) => p.name)).toEqual(['My playlist #1', 'My playlist #2', 'Road trip'])
  })

  it('adds songs at the end and skips ones already there', () => {
    const { svc, ids, changes } = setup()
    const p = svc.create({ trackIds: [ids.a] })
    const before = changes()
    expect(svc.addTracks(p.id, [ids.b, ids.a, ids.b, 9999])).toEqual({ added: 1, skipped: 3 })
    expect(changes()).toBe(before + 1)
    expect(svc.addTracks(p.id, [ids.a])).toEqual({ added: 0, skipped: 1 })
    expect(changes()).toBe(before + 1)
    expect(svc.get(p.id)!.entries.map((e) => e.trackId)).toEqual([ids.a, ids.b])
  })

  it('reorders and removes entries', () => {
    const { svc, ids } = setup()
    const p = svc.create({ trackIds: [ids.a, ids.b, ids.c, ids.d] })
    const e = svc.get(p.id)!.entries.map((x) => x.id)
    svc.moveEntries(p.id, [e[3], e[1]], e[0]) // d and b to the top, b first (list order kept)
    expect(svc.get(p.id)!.entries.map((x) => x.trackId)).toEqual([ids.b, ids.d, ids.a, ids.c])
    svc.moveEntries(p.id, [e[1]], null) // b to the end
    expect(svc.get(p.id)!.entries.map((x) => x.trackId)).toEqual([ids.d, ids.a, ids.c, ids.b])
    svc.removeEntries(p.id, [e[0], e[2]])
    expect(svc.get(p.id)!.entries.map((x) => x.trackId)).toEqual([ids.d, ids.b])
  })

  it('keeps a song whose file went away as a placeholder, and the collage skips repeated covers', () => {
    const { t, svc, ids } = setup()
    t.db.prepare("INSERT INTO covers (id, hash, source) VALUES (1, 'h1', 'embedded'), (2, 'h2', 'embedded')").run()
    t.db.prepare('UPDATE tracks SET cover_id = 1 WHERE id IN (?, ?)').run(ids.a, ids.b)
    t.db.prepare('UPDATE tracks SET cover_id = 2 WHERE id = ?').run(ids.d)
    const p = svc.create({ trackIds: [ids.a, ids.b, ids.c, ids.d] })
    expect(svc.list().find((x) => x.id === p.id)!.coverTrackIds).toEqual([ids.a, ids.d])
    t.db.prepare('UPDATE tracks SET missing = 1 WHERE id = ?').run(ids.c)
    const detail = svc.get(p.id)!
    expect(detail.entries[2]).toMatchObject({ trackId: null, title: 'Señorita', artist: 'Shawn Mendes, Camila Cabello' })
    expect(detail).toMatchObject({ trackCount: 3, missingCount: 1 })
    expect(svc.list().find((x) => x.id === p.id)).toMatchObject({ trackCount: 3, missingCount: 1 })
  })

  it('imports playlists with placeholders and fills them in when the song arrives', () => {
    const { t, svc, ids } = setup()
    const [pid] = svc.importPlaylists([
      {
        name: 'From Spotify',
        source: 'spotify',
        items: [
          { title: 'Strobe', artist: 'deadmau5', album: null, durationMs: null, isrc: null },
          { title: 'Midnight City', artist: 'M83', album: 'Hurry Up', durationMs: 243_000, isrc: null }
        ],
        trackIds: [ids.d, null]
      }
    ])
    let detail = svc.get(pid)!
    expect(detail).toMatchObject({ name: 'From Spotify', source: 'spotify', trackCount: 1, missingCount: 1 })
    expect(detail.entries[1]).toMatchObject({ trackId: null, title: 'Midnight City', artist: 'M83', durationMs: 243_000 })
    // free downloads look up only placeholders, in the order asked (D186)
    expect(svc.placeholders([detail.entries[1].id, detail.entries[0].id, 999_999])).toEqual([
      { entryId: detail.entries[1].id, title: 'Midnight City', artist: 'M83', album: 'Hurry Up', durationMs: 243_000, isrc: null }
    ])
    expect(svc.placeholders([])).toEqual([])
    const m83 = t.track('Midnight City', 'M83', null)
    expect(svc.fillPlaceholders([[detail.entries[1].id, m83], [detail.entries[0].id, ids.a]])).toBe(1)
    detail = svc.get(pid)!
    expect(detail.entries.map((e) => e.trackId)).toEqual([ids.d, m83])
  })

  it('renames, describes, deletes; empty names are ignored', () => {
    const { svc } = setup()
    const p = svc.create({ name: 'A' })
    svc.update(p.id, { name: '   ', description: '  Late night  ' })
    expect(svc.get(p.id)).toMatchObject({ name: 'A', description: 'Late night' })
    svc.update(p.id, { name: 'B', description: '' })
    expect(svc.get(p.id)).toMatchObject({ name: 'B', description: null })
    svc.remove(p.id)
    expect(svc.get(p.id)).toBeNull()
  })

  it('writes an extended M3U, leaving out songs it has no file for', () => {
    const { t, svc, ids } = setup()
    const p = svc.create({ name: 'Mix', trackIds: [ids.a, ids.c] })
    t.db.prepare('UPDATE tracks SET missing = 1 WHERE id = ?').run(ids.c)
    const out = svc.toM3u(p.id)!
    expect(out).toMatchObject({ name: 'Mix', written: 1, skipped: 1 })
    expect(out.text).toBe(`#EXTM3U\r\n#PLAYLIST:Mix\r\n#EXTINF:354,Queen - Bohemian Rhapsody\r\nC:/m/${ids.a}.mp3\r\n`)
  })
})

describe('smart playlists', () => {
  const run = (svc: PlaylistService, rules: Partial<SmartRules>): number[] =>
    svc.evaluate({ match: 'all', rules: [], limit: null, sort: 'title', desc: false, ...rules })

  it('matches text fields ignoring case and accents, across all of a song’s artists', () => {
    const { svc, ids } = setup()
    expect(run(svc, { rules: [{ field: 'artist', op: 'is', value: 'camila cabello' }] })).toEqual([ids.c])
    expect(run(svc, { rules: [{ field: 'title', op: 'contains', value: 'SENOR' }] })).toEqual([ids.c])
    expect(run(svc, { rules: [{ field: 'genre', op: 'isNot', value: 'rock' }] }).sort()).toEqual([ids.c, ids.d].sort())
    expect(run(svc, { rules: [{ field: 'album', op: 'notContains', value: 'opera' }] }).sort()).toEqual([ids.c, ids.d].sort())
    // text that is only punctuation says nothing: the rule is ignored
    expect(run(svc, { rules: [{ field: 'title', op: 'contains', value: '%' }] })).toHaveLength(4)
  })

  it('matches numbers, dates and likes; any/all', () => {
    const { svc, ids } = setup()
    expect(run(svc, { rules: [{ field: 'plays', op: 'gt', value: 5 }] })).toEqual([ids.a])
    expect(run(svc, { rules: [{ field: 'year', op: 'between', value: 2010, value2: 2000 }] })).toEqual([ids.d])
    expect(run(svc, { rules: [{ field: 'duration', op: 'gt', value: 300 }] }).sort()).toEqual([ids.a, ids.d].sort())
    expect(run(svc, { rules: [{ field: 'added', op: 'inLast', value: 30 }] })).toEqual([ids.c])
    expect(run(svc, { rules: [{ field: 'lastPlayed', op: 'notInLast', value: 30 }] }).sort()).toEqual([ids.b, ids.c, ids.d].sort())
    expect(run(svc, { rules: [{ field: 'liked', op: 'isTrue', value: null }] })).toEqual([ids.b])
    expect(
      run(svc, {
        match: 'any',
        rules: [
          { field: 'liked', op: 'isTrue', value: null },
          { field: 'genre', op: 'is', value: 'Pop' }
        ]
      }).sort()
    ).toEqual([ids.b, ids.c].sort())
  })

  it('sorts and limits; random order is the same all day', () => {
    const { svc, ids } = setup()
    expect(run(svc, { sort: 'plays', desc: true, limit: 2 })).toEqual([ids.a, ids.d])
    expect(run(svc, { sort: 'title' })).toEqual([ids.a, ids.b, ids.c, ids.d])
    const r1 = run(svc, { sort: 'random' })
    expect(run(svc, { sort: 'random' })).toEqual(r1)
    expect([...r1].sort()).toEqual([ids.a, ids.b, ids.c, ids.d].sort())
  })

  it('smart playlists list their songs and counts, and are never edited by hand', () => {
    const { svc, ids } = setup()
    const p = svc.create({ kind: 'smart', name: 'Rock', rules: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'rock' }], limit: null, sort: 'title', desc: false } })
    expect(p).toMatchObject({ kind: 'smart', trackCount: 2, durationMs: 354_000 + 219_000 })
    expect(svc.get(p.id)!.entries.map((e) => e.trackId)).toEqual([ids.a, ids.b])
    expect(svc.addTracks(p.id, [ids.c])).toEqual({ added: 0, skipped: 1 })
    svc.update(p.id, { rules: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'pop' }], limit: null, sort: 'title', desc: false } })
    expect(svc.get(p.id)!.entries.map((e) => e.trackId)).toEqual([ids.c])
  })

  it('sanitises rules from outside: unknown fields, wrong operators and bad numbers are dropped', () => {
    const clean = sanitizeRules({
      match: 'whatever',
      rules: [
        { field: 'title; DROP TABLE tracks', op: 'is', value: 'x' },
        { field: 'plays', op: 'contains', value: 3 },
        { field: 'plays', op: 'gt', value: 'abc' },
        { field: 'year', op: 'gt', value: '1999' }
      ],
      limit: -4,
      sort: 'nope'
    })
    expect(clean).toEqual({ match: 'all', rules: [{ field: 'year', op: 'gt', value: 1999 }], limit: null, sort: 'random', desc: false })
    const { sql, params } = compileRules(clean, NOW)
    expect(sql).not.toContain('DROP')
    expect(params).toEqual([1999, Math.floor(NOW / DAY)])
  })
})
