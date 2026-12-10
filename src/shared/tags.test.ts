import { describe, expect, it } from 'vitest'
import { isAudioPath, tagTempName } from './core/audioFormats'
import { EMPTY_TAGS, MIXED, changeLines, cleanTagText, diffTags, expectedText, parseTagNumber, sharedTags, splitTagValues, valuesToWrite, type TagValues } from './tags'

const song: TagValues = {
  title: 'Coastline',
  artist: 'Kito & Mara',
  album: 'Neon Coast',
  albumArtist: 'Kito & Mara',
  genre: 'Synthwave',
  year: 2021,
  trackNo: 4,
  trackTotal: 12,
  discNo: null,
  discTotal: null
}

describe('tag text', () => {
  it('is kept as typed, apart from control characters and the ends', () => {
    expect(cleanTagText('  Night\tDrive\u0000(feat. Lumen) ')).toBe('Night Drive (feat. Lumen)')
    expect(cleanTagText('Two  spaces')).toBe('Two  spaces')
    expect(cleanTagText('AC/DC')).toBe('AC/DC')
  })

  it('becomes several values only where the file already had several (D177)', () => {
    expect(valuesToWrite('Kito; Mara ;', true)).toEqual(['Kito', 'Mara'])
    expect(valuesToWrite('Kito; Mara', false)).toEqual(['Kito; Mara'])
    expect(valuesToWrite('   ', true)).toEqual([])
    expect(splitTagValues(';;A;; B')).toEqual(['A', 'B'])
    expect(expectedText('Kito;Mara', true)).toBe('Kito; Mara')
    expect(expectedText('Kito;Mara', false)).toBe('Kito;Mara')
  })
})

describe('numbers', () => {
  it('accepts empty (remove) and whole numbers in range', () => {
    expect(parseTagNumber('year', '')).toEqual({ ok: true, value: null })
    expect(parseTagNumber('year', ' 2024 ')).toEqual({ ok: true, value: 2024 })
    expect(parseTagNumber('trackNo', '07')).toEqual({ ok: true, value: 7 })
    expect(parseTagNumber('trackNo', '0')).toEqual({ ok: false })
    expect(parseTagNumber('trackNo', '1000')).toEqual({ ok: false })
    expect(parseTagNumber('year', '20.5')).toEqual({ ok: false })
    expect(parseTagNumber('discNo', '-1')).toEqual({ ok: false })
    expect(parseTagNumber('year', '1e3')).toEqual({ ok: false })
  })
})

describe('diffTags', () => {
  it('lists only fields that really change', () => {
    expect(diffTags(song, { ...song, title: ' Coastline ', year: 2021 })).toEqual({})
    expect(diffTags(song, { ...song, title: 'Coastline (Edit)', genre: '', discNo: 1 })).toEqual({ title: 'Coastline (Edit)', genre: '', discNo: 1 })
  })

  it('can be limited to some fields (an album edit)', () => {
    expect(diffTags(song, { ...song, title: 'x', album: 'Neon Coast II' }, ['album', 'year'])).toEqual({ album: 'Neon Coast II' })
  })
})

describe('sharedTags', () => {
  it('gives the shared value, or MIXED where songs differ', () => {
    const shared = sharedTags([song, { ...song, title: 'Arrival', trackNo: 1 }])
    expect(shared.album).toBe('Neon Coast')
    expect(shared.year).toBe(2021)
    expect(shared.title).toBe(MIXED)
    expect(shared.trackNo).toBe(MIXED)
    expect(sharedTags([]).title).toBe(EMPTY_TAGS.title)
  })
})

describe('changeLines', () => {
  it('describes each change for the confirmation list, in field order', () => {
    expect(changeLines(song, { year: null, title: 'Coastline (Edit)', artist: 'Kito;Lumen' }, ['artist'])).toEqual([
      { field: 'title', from: 'Coastline', to: 'Coastline (Edit)' },
      { field: 'artist', from: 'Kito & Mara', to: 'Kito; Lumen' },
      { field: 'year', from: '2021', to: '' }
    ])
  })
})

describe('temp copies (D179)', () => {
  it('are never indexed', () => {
    const name = tagTempName('04 Coastline.mp3', '1a2b3c4d')
    expect(name).toBe('04 Coastline.resonance-tmp-1a2b3c4d.mp3')
    expect(isAudioPath(`C:\\Music\\${name}`)).toBe(false)
    expect(isAudioPath('C:\\Music\\04 Coastline.mp3')).toBe(true)
    expect(isAudioPath('C:\\Music\\my.resonance-tmp-notes.mp3')).toBe(true)
  })
})
