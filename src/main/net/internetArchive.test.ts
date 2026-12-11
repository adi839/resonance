import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { InternetArchiveClient, artistWords, parseItems, pickTracks, searchQuery, type IaItem } from './internetArchive'
import { NetClient, NetError, type FetchFn } from './netClient'

const CC_BY = 'http://creativecommons.org/licenses/by/4.0/'

const doc = (o: Record<string, unknown>): Record<string, unknown> => ({ identifier: 'item', title: 'Album', creator: 'Artist', collection: ['netlabels'], licenseurl: CC_BY, ...o })
const items = (...docs: Record<string, unknown>[]): IaItem[] => parseItems({ response: { numFound: docs.length, docs } })

const netlabel: IaItem = { identifier: 'fs001', title: 'Netlabel Sampler', creator: 'Free Signal', collection: 'netlabels', licenseUrl: CC_BY, license: 'CC BY 4.0' }
const show: IaItem = { identifier: 'band2001-05-04.sbd', title: 'Band Live at the Hall on 2001-05-04', creator: 'Band', collection: 'etree', licenseUrl: null, license: null }

describe('Internet Archive search', () => {
  it('asks only the two collections, for the artist’s words (and the song)', () => {
    expect(artistWords('The Grateful Dead')).toBe('(grateful AND dead)')
    expect(artistWords('Simon & Garfunkel')).toBe('(simon AND garfunkel)')
    expect(artistWords('The')).toBeNull()
    expect(searchQuery('Free Signal')).toBe('collection:(netlabels OR etree) AND mediatype:audio AND creator:(free AND signal)')
    expect(searchQuery('Grateful Dead', 'Scarlet Begonias (Live)')).toBe(
      'collection:(netlabels OR etree) AND mediatype:audio AND creator:(grateful AND dead) AND (title:("scarlet begonias") OR description:("scarlet begonias"))'
    )
    // nothing the user typed can become search syntax
    const q = searchQuery('a) OR collection:(x', 'b" OR "c')!
    expect(q).toContain('creator:(collection AND x)')
    expect(q).toContain('title:("b or c")')
    expect(searchQuery('', 'Song')).toBeNull()
  })

  it('keeps netlabel releases with a free licence and concerts, nothing restricted (D187)', () => {
    const kept = items(
      doc({ identifier: 'ok-netlabel', collection: ['netlabels', 'fav-someone'] }),
      doc({ identifier: 'no-licence', licenseurl: undefined }),
      doc({ identifier: 'not-free', licenseurl: 'http://example.com/all-rights-reserved' }),
      doc({ identifier: 'sampling-only', licenseurl: 'http://creativecommons.org/licenses/sampling/1.0/' }),
      doc({ identifier: 'show', collection: ['etree', 'GratefulDead'], licenseurl: undefined }),
      doc({ identifier: 'show-not-free', collection: ['etree'], licenseurl: 'http://example.com/no' }),
      doc({ identifier: 'stream', collection: ['etree', 'stream_only'], licenseurl: undefined }),
      doc({ identifier: 'restricted', collection: ['etree'], licenseurl: undefined, 'access-restricted-item': 'true' }),
      doc({ identifier: 'great78', collection: ['78rpm', 'netlabels'] }),
      doc({ identifier: 'elsewhere', collection: ['opensource_audio'] }),
      doc({ identifier: '../escape' }),
      doc({ identifier: 42 }),
      { title: 'no identifier' }
    )
    expect(kept.map((i) => i.identifier)).toEqual(['ok-netlabel', 'show'])
    expect(kept[0]).toMatchObject({ collection: 'netlabels', license: 'CC BY 4.0', licenseUrl: CC_BY })
    expect(kept[1]).toMatchObject({ collection: 'etree', license: null, licenseUrl: null })
    expect(parseItems(null)).toEqual([])
    expect(parseItems({ response: {} })).toEqual([])
  })
})

describe('Internet Archive files (D189)', () => {
  const lma = {
    result: [
      { name: 'band01.flac', source: 'original', format: 'Flac', length: '264.71', size: '34512345', title: 'Scarlet Begonias' },
      { name: 'band01.mp3', source: 'derivative', format: 'VBR MP3', original: 'band01.flac', length: '04:24', size: '8234567', title: 'Scarlet Begonias', creator: 'Band', album: 'Live at the Hall' },
      { name: 'band01.ogg', source: 'derivative', format: 'Ogg Vorbis', original: 'band01.flac', size: '5234567' },
      { name: 'band01.png', source: 'derivative', format: 'PNG', original: 'band01.flac' },
      { name: 'band02.shn', source: 'original', format: 'Shorten', title: 'Fire on the Mountain' },
      { name: 'band02_64kb.mp3', source: 'derivative', format: '64Kbps MP3', original: 'band02.shn', length: '600.1', size: '4800000' },
      { name: 'band03.flac', source: 'original', format: 'Flac', private: 'true', title: 'Private' },
      { name: 'band04.m4a', source: 'original', format: 'Apple Lossless Audio', title: 'ALAC only' },
      { name: 'band.ffp', source: 'original', format: 'Flac FingerPrint' },
      { name: '../evil.mp3', source: 'original', format: 'VBR MP3', title: 'Evil' },
      { name: 'sub/../../evil2.mp3', source: 'original', format: 'VBR MP3', title: 'Evil 2' },
      { name: 'band.txt', source: 'original', format: 'Text' }
    ]
  }

  it('picks one playable file per song: lossy first, FLAC when asked, never private or unplayable files', () => {
    const lossy = pickTracks(show, lma, false)
    expect(lossy.map((t) => [t.file, t.title])).toEqual([
      ['band01.mp3', 'Scarlet Begonias'],
      ['band02_64kb.mp3', 'Fire on the Mountain']
    ])
    expect(lossy[0]).toMatchObject({ artist: 'Band', album: 'Live at the Hall', durationMs: 264_000, ext: 'mp3', sizeBytes: 8_234_567 })
    // no creator or album on the file: the item's
    expect(lossy[1]).toMatchObject({ artist: 'Band', album: show.title, durationMs: 600_100 })
    const lossless = pickTracks(show, lma, true)
    expect(lossless.map((t) => t.file)).toEqual(['band01.flac', 'band02_64kb.mp3'])
    expect(lossless[0]).toMatchObject({ ext: 'flac', sizeBytes: 34_512_345, durationMs: 264_710 })
  })

  it('uses a netlabel’s own MP3s, keeps one copy of a song uploaded twice, and names untitled files', () => {
    const files = {
      result: [
        { name: 'FS001_-_01_-_Open_Road.mp3', source: 'original', format: 'VBR MP3', title: 'Open Road', length: '201.3', size: '4000000' },
        { name: 'FS001_-_01_-_Open_Road.flac', source: 'original', format: 'Flac', title: 'Open Road', length: '201.4', size: '24000000' },
        { name: 'FS001_-_01_-_Open_Road.ogg', source: 'derivative', format: 'Ogg Vorbis', original: 'FS001_-_01_-_Open_Road.mp3' },
        { name: 'FS001_-_02_-_Quiet_Harbour.mp3', source: 'original', format: 'VBR MP3', size: 'n/a' }
      ]
    }
    const tracks = pickTracks(netlabel, files, false)
    expect(tracks.map((t) => [t.file, t.title, t.sizeBytes])).toEqual([
      ['FS001_-_01_-_Open_Road.mp3', 'Open Road', 4_000_000],
      ['FS001_-_02_-_Quiet_Harbour.mp3', 'FS001 - 02 - Quiet Harbour', null]
    ])
    expect(tracks[0]).toMatchObject({ artist: 'Free Signal', album: 'Netlabel Sampler' })
    expect(pickTracks(netlabel, files, true)[0].file).toBe('FS001_-_01_-_Open_Road.flac')
    expect(pickTracks(netlabel, {}, false)).toEqual([])
    expect(pickTracks(netlabel, { result: 'x' }, false)).toEqual([])
  })
})

describe('InternetArchiveClient', () => {
  function client(reply: (url: string) => { status?: number; body?: unknown }) {
    const { db } = makeTestDb()
    const urls: string[] = []
    const fetch: FetchFn = (url) => {
      urls.push(url)
      const r = reply(url)
      return Promise.resolve({ status: r.status ?? 200, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(r.body ?? {})) })
    }
    const net = new NetClient(db, { fetch, online: () => true, userAgent: () => 'test', intervals: { 'ia.test': 1 } })
    return { ia: new InternetArchiveClient(net, 'http://ia.test'), urls }
  }

  it('builds the search and files requests and the download address', async () => {
    const { ia, urls } = client((url) =>
      url.includes('advancedsearch') ? { body: { response: { docs: [doc({ identifier: 'fs001' })] } } } : { body: { result: [{ name: 'Open Road #1 (été).mp3', source: 'original', format: 'VBR MP3', title: 'Open Road' }] } }
    )
    const found = await ia.artistItems('Free Signal')
    expect(found.map((i) => i.identifier)).toEqual(['fs001'])
    const search = new URL(urls[0])
    expect(search.pathname).toBe('/advancedsearch.php')
    expect(search.searchParams.get('q')).toBe('collection:(netlabels OR etree) AND mediatype:audio AND creator:(free AND signal)')
    expect(search.searchParams.getAll('fl[]')).toEqual(['identifier', 'title', 'creator', 'licenseurl', 'collection', 'access-restricted-item'])
    expect(search.searchParams.get('sort[]')).toBe('downloads desc')
    expect(search.searchParams.get('output')).toBe('json')
    const tracks = await ia.tracks(found[0], false)
    expect(urls[1]).toBe('http://ia.test/metadata/fs001/files')
    expect(ia.fileUrl(tracks[0])).toBe('http://ia.test/download/fs001/Open%20Road%20%231%20(%C3%A9t%C3%A9).mp3')
    expect(ia.pageUrl(found[0])).toBe('http://ia.test/details/fs001')
    expect(ia.host).toBe('ia.test')
  })

  it('reports the archive being down instead of finding nothing', async () => {
    const { ia } = client(() => ({ status: 502, body: {} }))
    await expect(ia.artistItems('Free Signal')).rejects.toBeInstanceOf(NetError)
    const { ia: empty } = client(() => ({ status: 404, body: {} }))
    expect(await empty.artistItems('Free Signal')).toEqual([])
  })
})
