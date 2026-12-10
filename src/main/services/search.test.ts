import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { normalize } from '@shared/core/normalize'
import type { DB } from '../db/connection'
import { MIGRATIONS } from '../db/migrations'
import { SearchIndexWriter, setTrackLyrics } from '../db/searchIndex'
import { matchingLine, SearchService } from './search'

let db: DB
let nextTrack = 1

function artist(name: string): number {
  db.prepare('INSERT OR IGNORE INTO artists (name, sort_name, name_norm) VALUES (?, ?, ?)').run(name, normalize(name), normalize(name))
  return (db.prepare('SELECT id FROM artists WHERE name_norm = ?').get(normalize(name)) as { id: number }).id
}
function album(title: string, artistName: string): number {
  const a = artist(artistName)
  return Number(db.prepare('INSERT INTO albums (title, title_norm, album_artist_id, group_key, added_at) VALUES (?, ?, ?, ?, 0)').run(title, normalize(title), a, `${a}:${normalize(title)}`).lastInsertRowid)
}
function track(title: string, artistName: string, albumId: number | null, genre?: string): number {
  const id = nextTrack++
  db.prepare(
    `INSERT INTO tracks (id, path, folder_id, size, mtime_ms, title, title_norm, album_id, artist_display, duration_ms, added_at, updated_at)
     VALUES (?, ?, 1, 1, 1, ?, ?, ?, ?, 180000, 0, 0)`
  ).run(id, `C:/m/${id}.mp3`, title, normalize(title), albumId, artistName)
  db.prepare("INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'primary', 0)").run(id, artist(artistName))
  if (genre) {
    db.prepare('INSERT OR IGNORE INTO genres (name, name_norm) VALUES (?, ?)').run(genre, normalize(genre))
    const g = (db.prepare('SELECT id FROM genres WHERE name_norm = ?').get(normalize(genre)) as { id: number }).id
    db.prepare('INSERT INTO track_genres (track_id, genre_id) VALUES (?, ?)').run(id, g)
  }
  return id
}

beforeEach(() => {
  db = new Database(':memory:')
  for (const m of MIGRATIONS) db.exec(m.sql)
  db.prepare("INSERT INTO folders (id, path, added_at) VALUES (1, 'C:/m', 0)").run()
  nextTrack = 1
  const neon = album('Neon Coast', 'Kito & Mara')
  track('Arrival', 'Kito & Mara', neon, 'Electronic')
  track('Night Drive (feat. Lumen)', 'Kito & Mara', neon, 'Electronic')
  const beatles = album('Abbey Road', 'The Beatles')
  track('Come Together', 'The Beatles', beatles, 'Rock')
  track('Something', 'The Beatles', beatles, 'Rock')
  const eb = album('Lumière', 'Mireille Ébène')
  track('Café Noir', 'Mireille Ébène', eb, 'Chanson')
  track('Driveway', 'Oslo Rain', null)
  new SearchIndexWriter(db).rebuildAll()
})

const search = (q: string) => new SearchService(db).query(q)
const titleOf = (id: number) => (db.prepare('SELECT title FROM tracks WHERE id = ?').get(id) as { title: string }).title

describe('search', () => {
  it('finds words and prefixes, title matches first', () => {
    const r = search('driv')
    expect(r.tracks.map((h) => titleOf(h.id))).toEqual(['Driveway', 'Night Drive (feat. Lumen)'])
    expect(r.usedTrigram).toBe(true) // few hits, so the trigram index was asked too
  })

  it('matches across title and artist ("kito night")', () => {
    const r = search('kito night')
    expect(r.tracks.map((h) => titleOf(h.id))).toEqual(['Night Drive (feat. Lumen)'])
  })

  it('ignores diacritics and case', () => {
    expect(search('CAFE noir').tracks.map((h) => titleOf(h.id))).toEqual(['Café Noir'])
    expect(search('ebene').artists.length).toBe(1)
  })

  it('forgives typos through the trigram index', () => {
    const r = search('beatls')
    expect(r.top?.kind).toBe('artist')
    expect(r.tracks.length).toBe(2)
    expect(search('abbey rood').albums.length).toBe(1)
  })

  it('prefers the artist as top result when the query names it', () => {
    expect(search('the beatles').top?.kind).toBe('artist')
    expect(search('neon coast').top?.kind).toBe('album')
    expect(search('something').top?.kind).toBe('track')
  })

  it('keeps songs in the results when a word also names many albums', () => {
    // 120 albums called "Bulk Album n" outrank every song in bm25 (title weight): songs must still come back
    for (let i = 0; i < 120; i++) track(`Song ${i}`, 'Bulk Artist', album(`Bulk Album ${i}`, 'Bulk Artist'))
    new SearchIndexWriter(db).rebuildAll()
    const r = search('bulk')
    expect(r.albums.length).toBe(20)
    expect(r.tracks.length).toBe(50)
  })

  it('finds genres', () => {
    expect(search('electro').genres.length).toBe(1)
  })

  it('handles quotes and symbols without throwing', () => {
    expect(() => search('"night" & (drive) *')).not.toThrow()
    expect(search('&&&').tracks.length).toBeGreaterThanOrEqual(0)
  })

  it('returns nothing for nonsense', () => {
    const r = search('qqqzzzxxx')
    expect(r.top).toBeNull()
    expect(r.tracks).toEqual([])
  })

  it('keeps up with changes: removed tracks drop out, renamed ones are found by their new title', () => {
    const w = new SearchIndexWriter(db)
    db.prepare("UPDATE tracks SET missing = 1 WHERE title = 'Driveway'").run()
    db.prepare("UPDATE tracks SET title = 'Morning Drive' WHERE title = 'Arrival'").run()
    w.syncTracks([6, 1])
    w.syncGroups()
    expect(search('driveway').tracks).toEqual([])
    expect(search('morning').tracks.map((h) => titleOf(h.id))).toEqual(['Morning Drive'])
    expect(search('oslo').artists).toEqual([]) // artist with no remaining tracks leaves the index
  })

  it('drops tracks of a removed folder', () => {
    db.prepare('UPDATE tracks SET missing = 1').run()
    const w = new SearchIndexWriter(db)
    w.dropMissing()
    w.syncGroups()
    const r = search('night')
    expect(r.tracks).toEqual([])
    expect(search('beatles').artists).toEqual([])
  })

  it('merges index segments once enough rows changed', () => {
    const w = new SearchIndexWriter(db)
    expect(w.optimizeIfNeeded()).toBe(false)
    for (let i = 0; i < 600; i++) track(`Extra ${i}`, 'Oslo Rain', null)
    w.syncTracks(Array.from({ length: 600 }, (_, i) => i + 7))
    expect(w.optimizeIfNeeded()).toBe(true)
    expect(search('extra 59').tracks.length).toBeGreaterThan(0)
  })

  it('rebuilds only when the index version changes', () => {
    const w = new SearchIndexWriter(db)
    expect(w.ensureCurrent()).toBe(false)
    db.prepare("DELETE FROM kv WHERE key = 'search.version'").run()
    expect(w.ensureCurrent()).toBe(true)
  })

  it('finds songs by their stored lyrics, listed apart with the matching line', () => {
    const moss = track('Moss', 'Aurelia Vance', null)
    const glass = track('Hollow Glass', 'Lumen', null)
    const setLyrics = (id: number, plain: string): void => {
      db.prepare("INSERT INTO lyrics (track_id, source, plain, fetched_at) VALUES (?, 'lrc_file', ?, 0)").run(id, plain)
    }
    setLyrics(moss, 'Soft green over the stone\nWater in the hollow glass\nHolding all the hours that pass')
    setLyrics(glass, 'Nothing about it here')
    new SearchIndexWriter(db).rebuildAll()
    const r = search('hollow glass')
    expect(r.tracks.map((h) => h.id)).toEqual([glass]) // the title match stays a song result
    expect(r.lyrics.map((h) => ({ id: h.id, line: h.line }))).toEqual([{ id: moss, line: 'Water in the hollow glass' }])
    expect(r.top?.id).toBe(glass)
    // last word as a prefix, words anywhere, diacritics ignored
    expect(search('hollow gla').lyrics[0]?.id).toBe(moss)
    expect(search('stone hours').lyrics[0]).toMatchObject({ id: moss })
    expect(search('HÔLLOW').lyrics[0]?.line).toBe('Water in the hollow glass')
    // too short to search lyrics
    expect(search('ho').lyrics).toEqual([])
  })

  it('keeps lyric matches out of song results, so common lyric words cannot crowd them out', () => {
    const ids: number[] = []
    for (let i = 0; i < 5; i++) ids.push(track(`Song ${i}`, 'Lumen', null))
    for (const id of ids) db.prepare("INSERT INTO lyrics (track_id, source, plain, fetched_at) VALUES (?, 'uslt', 'driving all night long', 0)").run(id)
    new SearchIndexWriter(db).rebuildAll()
    const r = search('driv')
    expect(r.tracks.map((h) => titleOf(h.id))).toEqual(['Driveway', 'Night Drive (feat. Lumen)'])
    expect(r.lyrics.map((h) => h.id).sort((a, b) => a - b)).toEqual(ids)
  })

  it('indexes lyrics stored later (by the lyrics view), and forgets them with the track', () => {
    const id = track('Moss', 'Aurelia Vance', null)
    new SearchIndexWriter(db).rebuildAll()
    expect(search('hollow glass').lyrics).toEqual([])
    db.prepare("INSERT INTO lyrics (track_id, source, plain, fetched_at) VALUES (?, 'lrclib', 'Water in the hollow glass', 0)").run(id)
    setTrackLyrics(db, id, 'Water in the hollow glass')
    expect(search('hollow glass').lyrics.map((h) => h.id)).toEqual([id])
    setTrackLyrics(db, id, 'Something else entirely')
    expect(search('hollow glass').lyrics).toEqual([])
    // a missing track is not indexed, and drops out when its folder goes
    setTrackLyrics(db, id, 'Water in the hollow glass')
    db.prepare('UPDATE tracks SET missing = 1 WHERE id = ?').run(id)
    new SearchIndexWriter(db).dropMissing()
    expect(search('hollow glass').lyrics).toEqual([])
    setTrackLyrics(db, id, 'Water in the hollow glass')
    expect(search('hollow glass').lyrics).toEqual([])
  })

  it('picks the matching lyrics line', () => {
    expect(matchingLine('First line\nThe hollow glass\nLast', 'hollow glass')).toBe('The hollow glass')
    expect(matchingLine('First line\nGlass and stone\nHollow', 'hollow glass')).toBe('Glass and stone')
    expect(matchingLine('Only\nlines', 'zzz')).toBe('Only')
    expect(matchingLine('', 'x')).toBe('')
  })

  it('lets often-played songs win near-ties, but not over a clearly better match', () => {
    const a = track('Echo', 'Oslo Rain', null)
    const b = track('Echo', 'Lumen', null)
    const c = track('Echoes', 'Lumen', null)
    new SearchIndexWriter(db).rebuildAll()
    const before = search('echo').tracks.map((h) => h.id)
    expect(new Set(before.slice(0, 2))).toEqual(new Set([a, b]))
    const second = before[1]
    db.prepare('INSERT INTO track_stats (track_id, play_count) VALUES (?, 12), (?, 500)').run(second, c)
    const ids = search('echo').tracks.map((h) => h.id)
    expect(ids[0]).toBe(second) // equal match, played more
    expect(ids.indexOf(c)).toBe(2) // a prefix match stays below exact titles, however popular
  })
})
