import { describe, expect, it } from 'vitest'
import { allowedEdits, matchScore, osaDistance, trigrams } from './fuzzy'
import { normalize } from './normalize'

const s = (q: string, text: string): number => matchScore(normalize(q), normalize(text))

describe('osaDistance', () => {
  it('counts insertions, deletions, substitutions and adjacent swaps as one edit', () => {
    expect(osaDistance('beatles', 'beatles')).toBe(0)
    expect(osaDistance('beatls', 'beatles')).toBe(1) // deletion
    expect(osaDistance('nirvanna', 'nirvana')).toBe(1) // insertion
    expect(osaDistance('metallika', 'metallica')).toBe(1) // substitution
    expect(osaDistance('nigth', 'night')).toBe(1) // transposition
    expect(osaDistance('kitten', 'sitting')).toBe(3)
  })

  it('stops early past the limit', () => {
    expect(osaDistance('abcdefgh', 'zzzzzzzz', 2)).toBe(3)
    expect(osaDistance('a', 'abcdef', 2)).toBe(3)
  })
})

describe('matchScore', () => {
  it('ranks exact > prefix > word start > every word matched > typo > nothing', () => {
    const exact = s('night drive', 'Night Drive')
    const prefix = s('night', 'Night Drive')
    const wordStart = s('drive', 'Night Drive')
    const words = s('drive night', 'Night Drive')
    const typo = s('nigth drvie', 'Night Drive')
    const none = s('xylophone', 'Night Drive')
    expect(exact).toBe(1)
    expect(prefix).toBeLessThan(exact)
    expect(wordStart).toBeLessThan(prefix)
    expect(words).toBeLessThan(wordStart)
    expect(typo).toBeLessThan(words)
    expect(typo).toBeGreaterThan(0)
    expect(none).toBe(0)
  })

  it('forgives common typos', () => {
    expect(s('beatls', 'The Beatles')).toBeGreaterThan(0)
    expect(s('nirvna', 'Nirvana')).toBeGreaterThan(0)
    expect(s('metalica', 'Metallica')).toBeGreaterThan(0)
    expect(s('beatel', 'The Beatles')).toBeGreaterThan(0) // still typing, with a swap
  })

  it('does not forgive typos in very short words', () => {
    expect(allowedEdits(3)).toBe(0)
    expect(s('teh', 'The Low Hum')).toBe(0)
  })

  it('ignores diacritics and case', () => {
    expect(s('ebene', 'Mireille Ébène')).toBeGreaterThan(0.7)
    expect(s('STEFAN banica', 'Ștefan Bănică')).toBe(1)
  })

  it('matches words typed without spaces', () => {
    expect(s('nightdrive', 'Night Drive')).toBe(0.5)
  })

  it('needs every query word to match something', () => {
    expect(s('night pizza', 'Night Drive')).toBe(0)
  })
})

describe('trigrams', () => {
  it('lists the unique three-letter windows', () => {
    expect(trigrams('abcab')).toEqual(['abc', 'bca', 'cab'])
    expect(trigrams('ab')).toEqual([])
  })
})
