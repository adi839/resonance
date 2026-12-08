import { describe, expect, it } from 'vitest'
import { clean, foldDiacritics, normalize, sortKey } from './normalize'

describe('normalize', () => {
  it('removes diacritics, including Romanian letters', () => {
    expect(normalize('Ștefan Bănică Jr.')).toBe('stefan banica jr')
    expect(normalize('Țară și înapoi')).toBe('tara si inapoi')
    expect(foldDiacritics('Mötley Crüe')).toBe('Motley Crue')
  })

  it('folds special letters', () => {
    expect(normalize('Straße')).toBe('strasse')
    expect(normalize('Sigur Rós Ágætis byrjun')).toBe('sigur ros agaetis byrjun')
    expect(foldDiacritics('Øresund')).toBe('Oresund')
  })

  it('treats & as and and drops punctuation', () => {
    expect(normalize('Simon & Garfunkel')).toBe(normalize('Simon and Garfunkel'))
    expect(normalize("Guns N' Roses")).toBe('guns n roses')
    expect(normalize('AC/DC')).toBe('ac dc')
  })

  it('handles empty input', () => {
    expect(normalize(undefined)).toBe('')
    expect(normalize('   ')).toBe('')
  })

  it('builds sort keys without leading articles', () => {
    expect(sortKey('The Beatles')).toBe('beatles')
    expect(sortKey('A Tribe Called Quest')).toBe('tribe called quest')
    expect(sortKey('The')).toBe('the')
  })

  it('cleans strings', () => {
    expect(clean('  a   b \u0000 ')).toBe('a b')
    expect(clean('   ')).toBeUndefined()
    expect(clean(null)).toBeUndefined()
  })
})
