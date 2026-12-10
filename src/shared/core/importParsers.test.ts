import { describe, expect, it } from 'vitest'
import { csvRows, ImportFormatError, parseCsv, parseDuration, parseM3u, parsePlaylistFile, parseSpotifyJson, parseText, splitArtistTitle } from './importParsers'

describe('import parsers', () => {
  it('reads durations in any common form', () => {
    expect(parseDuration('3:35')).toBe(215_000)
    expect(parseDuration('1:02:03')).toBe(3_723_000)
    expect(parseDuration('215000')).toBe(215_000)
    expect(parseDuration(215)).toBe(215_000)
    expect(parseDuration('soon')).toBeNull()
  })

  it('splits "Artist - Title" lines', () => {
    expect(splitArtistTitle('01. Daft Punk – One More Time')).toEqual({ artist: 'Daft Punk', title: 'One More Time' })
    expect(splitArtistTitle('Just A Title')).toEqual({ artist: null, title: 'Just A Title' })
  })

  it('reads a Spotify account data export, local files included', () => {
    const json = JSON.stringify({
      playlists: [
        {
          name: 'Road trip',
          items: [
            { track: { trackName: 'Midnight City', artistName: 'M83', albumName: 'Hurry Up', trackUri: 'spotify:track:1' }, episode: null },
            { track: null, episode: { episodeName: 'A podcast' } },
            { track: null, localTrack: { uri: 'spotify:local:The+Band:An+Album:A+Song%21:213' } }
          ]
        },
        { name: 'Empty', items: [] }
      ]
    })
    const [p] = parseSpotifyJson(json, 'Playlist1.json')
    expect(p.name).toBe('Road trip')
    expect(p.source).toBe('spotify')
    expect(p.items).toEqual([
      { title: 'Midnight City', artist: 'M83', album: 'Hurry Up', durationMs: null, isrc: null, path: null },
      { title: 'A Song!', artist: 'The Band', album: 'An Album', durationMs: 213_000, isrc: null, path: null }
    ])
  })

  it('reads liked songs and Web API JSON with ISRCs', () => {
    const liked = parseSpotifyJson(JSON.stringify({ tracks: [{ artist: 'Queen', album: 'Opera', track: 'Bohemian Rhapsody', uri: 'x' }] }), 'YourLibrary.json')
    expect(liked[0]).toMatchObject({ name: 'Liked Songs from Spotify', items: [{ title: 'Bohemian Rhapsody', artist: 'Queen' }] })
    const api = parseSpotifyJson(
      JSON.stringify({ name: 'From the API', tracks: { items: [{ track: { name: 'Strobe', artists: [{ name: 'deadmau5' }], album: { name: 'FLOABN' }, duration_ms: 637000, external_ids: { isrc: 'usus11000001' } } }] } }),
      'x.json'
    )
    expect(api[0].items[0]).toEqual({ title: 'Strobe', artist: 'deadmau5', album: 'FLOABN', durationMs: 637_000, isrc: 'USUS11000001', path: null })
    expect(() => parseSpotifyJson('{"nothing": true}', 'x.json')).toThrow(ImportFormatError)
    expect(() => parseSpotifyJson('not json', 'x.json')).toThrow(ImportFormatError)
  })

  it('parses quoted CSV fields with delimiters, quotes and line breaks', () => {
    expect(csvRows('a,"b,c","say ""hi""","two\nlines"\n1,2,3,4\n', ',')).toEqual([
      ['a', 'b,c', 'say "hi"', 'two\nlines'],
      ['1', '2', '3', '4']
    ])
  })

  it('reads an Exportify CSV', () => {
    const csv = [
      '"Track URI","Track Name","Artist URI(s)","Artist Name(s)","Album Name","Disc Number","Track Number","Track Duration (ms)","ISRC"',
      '"spotify:track:1","Señorita","x","Shawn Mendes,Camila Cabello","Señorita","1","1","190799","USUM71911283"',
      '"spotify:track:2","Strobe","y","deadmau5","For Lack of a Better Name","1","8","637000",""'
    ].join('\r\n')
    const [p] = parseCsv(csv, 'C:/Downloads/my_playlist.csv')
    expect(p.name).toBe('my_playlist')
    expect(p.items[0]).toEqual({ title: 'Señorita', artist: 'Shawn Mendes,Camila Cabello', album: 'Señorita', durationMs: 190_799, isrc: 'USUM71911283', path: null })
    expect(p.items[1].isrc).toBeNull()
  })

  it('splits a TuneMyMusic-style CSV into its playlists; semicolons work too', () => {
    const csv = 'Track name;Artist name;Album;Playlist name\nA;X;;Morning\nB;Y;;Evening\nC;Z;;Morning\n'
    const out = parseCsv(csv, 'export.csv')
    expect(out.map((p) => [p.name, p.items.map((i) => i.title).join('')])).toEqual([
      ['Morning', 'AC'],
      ['Evening', 'B']
    ])
    expect(() => parseCsv('Foo,Bar\n1,2', 'x.csv')).toThrow(/title column/)
  })

  it('reads M3U with #EXTINF, file URLs and plain paths; skips streams', () => {
    const m3u = [
      '#EXTM3U',
      '#PLAYLIST:Night drive',
      '#EXTINF:243,M83 - Midnight City',
      'D:\\Music\\M83\\Midnight City.mp3',
      'http://radio.example/stream',
      'file:///D:/Music/Kavinsky%20-%20Nightcall.flac',
      'Relative/Folder/Daft Punk - Digital Love.mp3'
    ].join('\n')
    const [p] = parseM3u(m3u, 'drive.m3u8')
    expect(p.name).toBe('Night drive')
    expect(p.items).toEqual([
      { title: 'Midnight City', artist: 'M83', album: null, durationMs: 243_000, isrc: null, path: 'D:\\Music\\M83\\Midnight City.mp3' },
      { title: 'Nightcall', artist: 'Kavinsky', album: null, durationMs: null, isrc: null, path: 'D:/Music/Kavinsky - Nightcall.flac' },
      { title: 'Digital Love', artist: 'Daft Punk', album: null, durationMs: null, isrc: null, path: 'Relative/Folder/Daft Punk - Digital Love.mp3' }
    ])
  })

  it('reads plain text lists and picks the reader by extension or content', () => {
    const [p] = parseText('# my list\nQueen - Bohemian Rhapsody\n\nJust A Title\n', 'list.txt')
    expect(p.items.map((i) => [i.artist, i.title])).toEqual([
      ['Queen', 'Bohemian Rhapsody'],
      [null, 'Just A Title']
    ])
    expect(parsePlaylistFile('x.txt', '#EXTM3U\n#EXTINF:1,A - B\nb.mp3')[0].source).toBe('m3u')
    expect(parsePlaylistFile('x.dat', '{"tracks":[{"artist":"A","track":"B"}]}')[0].source).toBe('spotify')
    expect(parsePlaylistFile('x.tsv', 'Title\tArtist\nB\tA')[0].items[0]).toMatchObject({ title: 'B', artist: 'A' })
  })
})
