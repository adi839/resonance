import { describe, expect, it } from 'vitest'
import { parseArtistCredits } from './artists'

const names = (r: ReturnType<typeof parseArtistCredits>, role?: 'primary' | 'featured'): string[] =>
  r.credits.filter((c) => !role || c.role === role).map((c) => c.name)

describe('parseArtistCredits', () => {
  it('keeps a single artist', () => {
    const r = parseArtistCredits({ artist: 'Radiohead' })
    expect(r.credits).toEqual([{ name: 'Radiohead', role: 'primary' }])
    expect(r.display).toBe('Radiohead')
  })

  it('never splits on & or comma in the primary credit', () => {
    expect(names(parseArtistCredits({ artist: 'Simon & Garfunkel' }))).toEqual(['Simon & Garfunkel'])
    expect(names(parseArtistCredits({ artist: 'Crosby, Stills & Nash' }))).toEqual(['Crosby, Stills & Nash'])
    expect(names(parseArtistCredits({ artist: 'Kito & Mara' }))).toEqual(['Kito & Mara'])
  })

  it('extracts featured artists from the artist string', () => {
    const r = parseArtistCredits({ artist: 'The Velvet Static feat. Aurora Lane' })
    expect(names(r, 'primary')).toEqual(['The Velvet Static'])
    expect(names(r, 'featured')).toEqual(['Aurora Lane'])
    expect(r.display).toBe('The Velvet Static feat. Aurora Lane')
  })

  it('extracts featured lists with commas and ampersands', () => {
    const r = parseArtistCredits({ artist: 'DJ Main ft. A, B & C' })
    expect(names(r, 'primary')).toEqual(['DJ Main'])
    expect(names(r, 'featured')).toEqual(['A', 'B', 'C'])
  })

  it('extracts featured artists from the title', () => {
    const r = parseArtistCredits({ artist: 'Artist', title: 'Song (feat. Guest One & Guest Two)' })
    expect(names(r, 'featured')).toEqual(['Guest One', 'Guest Two'])
    const w = parseArtistCredits({ artist: 'Artist', title: 'Song [with Someone]' })
    expect(names(w, 'featured')).toEqual(['Someone'])
  })

  it('does not treat "with" outside parentheses as a feature', () => {
    expect(names(parseArtistCredits({ artist: 'Artist', title: 'Dance With Me' }), 'featured')).toEqual([])
  })

  it('splits co-artists on semicolons and spaced slashes', () => {
    expect(names(parseArtistCredits({ artist: 'Artist A; Artist B' }))).toEqual(['Artist A', 'Artist B'])
    expect(names(parseArtistCredits({ artist: 'Artist A / Artist B' }))).toEqual(['Artist A', 'Artist B'])
    expect(names(parseArtistCredits({ artist: 'AC/DC' }))).toEqual(['AC/DC'])
  })

  it('prefers the multi-value artists tag', () => {
    const r = parseArtistCredits({ artist: 'A feat. B', artists: ['A', 'B'] })
    expect(names(r, 'primary')).toEqual(['A', 'B'])
    expect(r.display).toBe('A feat. B')
  })

  it('dedupes case and diacritic variants', () => {
    const r = parseArtistCredits({ artist: 'Beyoncé', title: 'Song (feat. Beyonce)' })
    expect(names(r)).toEqual(['Beyoncé'])
  })

  it('returns no credits when nothing is tagged', () => {
    expect(parseArtistCredits({}).credits).toEqual([])
  })
})
