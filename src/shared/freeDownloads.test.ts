import { describe, expect, it } from 'vitest'
import { freeLicenseName, parseLength, safeFileName } from './freeDownloads'

describe('free download licences (D187)', () => {
  it('accepts Creative Commons licences and public domain, by their short name', () => {
    expect(freeLicenseName('http://creativecommons.org/licenses/by-nc-sa/4.0/')).toBe('CC BY-NC-SA 4.0')
    expect(freeLicenseName('https://creativecommons.org/licenses/by/3.0/us/')).toBe('CC BY 3.0')
    expect(freeLicenseName(' https://www.creativecommons.org/licenses/by-nd/2.5 ')).toBe('CC BY-ND 2.5')
    expect(freeLicenseName('http://creativecommons.org/licenses/by-nc/')).toBe('CC BY-NC')
    expect(freeLicenseName('http://creativecommons.org/publicdomain/zero/1.0/')).toBe('CC0 1.0')
    expect(freeLicenseName('http://creativecommons.org/publicdomain/mark/1.0/')).toBe('Public domain')
    expect(freeLicenseName('http://creativecommons.org/licenses/publicdomain/')).toBe('Public domain')
    expect(freeLicenseName('http://creativecommons.org/licenses/sampling+/1.0/')).toBe('CC Sampling+ 1.0')
    expect(freeLicenseName('http://creativecommons.org/licenses/nc-sampling+/1.0/')).toBe('CC NC Sampling+ 1.0')
  })

  it('refuses everything else: no licence, sampling only, other sites, other schemes', () => {
    for (const url of [
      null,
      undefined,
      '',
      'All rights reserved',
      // the old Sampling licence allows using pieces, not copying the song
      'http://creativecommons.org/licenses/sampling/1.0/',
      'https://creativecommons.org.evil.test/licenses/by/4.0/',
      'https://evil.test/creativecommons.org/licenses/by/4.0/',
      'https://creativecommons.org@evil.test/licenses/by/4.0/',
      'https://example.com/licenses/by/4.0/',
      'ftp://creativecommons.org/licenses/by/4.0/',
      'javascript:alert(1)',
      'http://creativecommons.org/',
      'http://creativecommons.org/licenses/',
      'http://creativecommons.org/licenses/by-foo/4.0/',
      'http://creativecommons.org/publicdomain/',
      'http://creativecommons.org/licenses/%E0%A4%A/4.0/',
      `http://creativecommons.org/licenses/by/4.0/${'x'.repeat(400)}`
    ]) {
      expect(freeLicenseName(url), String(url)).toBeNull()
    }
  })
})

describe('lengths and file names', () => {
  it('reads the lengths the sources give', () => {
    expect(parseLength('04:29')).toBe(269_000)
    expect(parseLength('5:19')).toBe(319_000)
    expect(parseLength('1:02:03')).toBe(3_723_000)
    expect(parseLength('264.71')).toBe(264_710)
    expect(parseLength(264.71)).toBe(264_710)
    for (const v of [null, undefined, '', 'abc', '0:00', -5, 0, Number.NaN, '12:3:4:5', '1e9', {}]) expect(parseLength(v), String(v)).toBeNull()
  })

  it('makes names that are safe as one path segment on Windows', () => {
    expect(safeFileName('AC/DC: Live?')).toBe('AC DC Live')
    expect(safeFileName('Song...')).toBe('Song')
    expect(safeFileName('..')).toBe('')
    expect(safeFileName('a\\b|c*d"e<f>g\u0000h')).toBe('a b c d e f g h')
    expect(safeFileName('CON')).toBe('_CON')
    expect(safeFileName('con.mp3')).toBe('_con.mp3')
    expect(safeFileName('Lpt1')).toBe('_Lpt1')
    expect(safeFileName('Concerto')).toBe('Concerto')
    expect(safeFileName('x'.repeat(200))).toHaveLength(120)
    expect(safeFileName('x'.repeat(200), 60)).toHaveLength(60)
    expect(safeFileName(null)).toBe('')
    expect(safeFileName('Café')).toBe('Café')
  })
})
