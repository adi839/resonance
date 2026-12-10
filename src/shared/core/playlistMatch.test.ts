import { describe, expect, it } from 'vitest'
import type { ImportItem } from '../playlists'
import { coreTitle, MatchIndex, scoreMatch, similarity, splitArtists, versionTags, type MatchTrack } from './playlistMatch'

const item = (title: string, artist: string | null, durationMs: number | null = null, extra: Partial<ImportItem> = {}): ImportItem => ({
  title,
  artist,
  album: null,
  durationMs,
  isrc: null,
  ...extra
})

const lib: MatchTrack[] = [
  { id: 1, title: 'Bohemian Rhapsody', artists: ['Queen'], album: 'A Night at the Opera', durationMs: 354_000, isrc: 'GBUM71029604', path: 'D:/Music/Queen/01 Bohemian Rhapsody.flac' },
  { id: 2, title: 'Bohemian Rhapsody (Live Aid)', artists: ['Queen'], album: 'Live Aid', durationMs: 330_000, isrc: null, path: null },
  { id: 3, title: 'Live Forever', artists: ['Oasis'], album: 'Definitely Maybe', durationMs: 276_000, isrc: null, path: null },
  { id: 4, title: 'Señorita', artists: ['Shawn Mendes', 'Camila Cabello'], album: null, durationMs: 191_000, isrc: null, path: null },
  { id: 5, title: 'Midnight City', artists: ['M83'], album: 'Hurry Up, We’re Dreaming', durationMs: 243_000, isrc: null, path: null },
  { id: 6, title: 'Midnight City (Eric Prydz Remix)', artists: ['M83'], album: null, durationMs: 412_000, isrc: null, path: null },
  { id: 7, title: 'Strobe', artists: ['deadmau5'], album: 'For Lack of a Better Name', durationMs: 637_000, isrc: null, path: null }
]
const index = new MatchIndex(lib)

describe('title and artist helpers', () => {
  it('finds version words only in the decoration', () => {
    expect(versionTags('Song (Live at Wembley)')).toEqual(['live'])
    expect(versionTags('Song - Radio Edit')).toEqual(['edit'])
    expect(versionTags('Song [Acoustic Version]')).toEqual(['acoustic'])
    expect(versionTags('Live Forever')).toEqual([])
    expect(versionTags('Song - 2011 Remaster')).toEqual([])
  })

  it('strips decoration and featured artists from the core title', () => {
    expect(coreTitle('Song (feat. Someone) - 2011 Remaster')).toBe('song')
    expect(coreTitle('Señorita')).toBe('senorita')
    expect(coreTitle('(Untitled)')).toBe('untitled')
  })

  it('splits artist credits', () => {
    expect(splitArtists('Shawn Mendes, Camila Cabello')).toEqual(['shawn mendes', 'camila cabello', 'shawn mendes camila cabello'])
    expect(splitArtists('Daft Punk feat. Pharrell Williams')).toContain('pharrell williams')
    expect(splitArtists(null)).toEqual([])
  })

  it('scores string similarity', () => {
    expect(similarity('midnight city', 'midnight city')).toBe(1)
    expect(similarity('midnight city', 'midnite city')).toBeGreaterThan(0.7)
    expect(similarity('midnight city', 'midnight cty')).toBeGreaterThan(0.9)
    expect(similarity('strobe', 'bohemian rhapsody')).toBeLessThan(0.3)
  })
})

describe('matching imported songs', () => {
  it('uses the ISRC first, then the file path', () => {
    expect(index.match(item('Something else', 'Nobody', null, { isrc: 'gbum71029604' }))).toMatchObject({ status: 'matched', trackId: 1, by: 'isrc' })
    expect(index.match(item('x', null, null, { path: 'd:\\music\\queen\\01 bohemian rhapsody.flac' }))).toMatchObject({ status: 'matched', trackId: 1, by: 'path' })
  })

  it('matches by title, artist and length, ignoring accents, case and remaster notes', () => {
    expect(index.match(item('Bohemian Rhapsody - Remastered 2011', 'Queen', 355_000))).toMatchObject({ status: 'matched', trackId: 1 })
    expect(index.match(item('senorita', 'Shawn Mendes & Camila Cabello', 190_500))).toMatchObject({ status: 'matched', trackId: 4 })
    expect(index.match(item('Midnight City', 'M83'))).toMatchObject({ status: 'matched', trackId: 5 })
  })

  it('keeps versions apart: a live or remix version is never matched silently', () => {
    expect(index.match(item('Bohemian Rhapsody (Live Aid)', 'Queen', 330_000))).toMatchObject({ status: 'matched', trackId: 2 })
    // only the remix exists for this one
    const remixOnly = new MatchIndex(lib.filter((t) => t.id !== 5))
    const r = remixOnly.match(item('Midnight City', 'M83', 243_000))
    expect(r.status).not.toBe('matched')
    expect(r.score).toBeLessThanOrEqual(0.75)
  })

  it('does not take "Live" in a real title for a live version', () => {
    expect(index.match(item('Live Forever', 'Oasis', 276_000))).toMatchObject({ status: 'matched', trackId: 3 })
  })

  it('asks to confirm when the artist differs or is unknown, and gives up on unrelated songs', () => {
    expect(index.match(item('Strobe', null)).status).toBe('review')
    expect(index.match(item('Strobe', 'Somebody Else', 637_000)).status).not.toBe('matched')
    expect(index.match(item('Never Heard Of It', 'Unknown Band')).status).toBe('missing')
  })

  it('never offers another song by the same artist', () => {
    const r = index.match(item('Bohemian Like You', 'Queen', 354_000))
    expect(r.status).toBe('missing')
    expect(index.match(item('Midnight Town', 'M83')).status).toBe('missing')
  })

  it('survives a typo in the title when the artist is right', () => {
    expect(index.match(item('Bohemian Rapsody', 'Queen', 354_000))).toMatchObject({ trackId: 1 })
  })

  it('a much longer song is less likely the same recording', () => {
    const near = scoreMatch(item('Strobe', 'deadmau5', 637_000), lib[6])
    const far = scoreMatch(item('Strobe', 'deadmau5', 210_000), lib[6])
    expect(near).toBeGreaterThan(far)
  })
})
