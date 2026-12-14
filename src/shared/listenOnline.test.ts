import { describe, expect, it } from 'vitest'
import { isListenPage, isWebUrl, isYouTubeSearch, LISTEN_HOMES, listenSearchUrl, searchWords, serviceOfPage, songFromVideo, SPOTIFY_HOME, YT_HOME, YTM_HOME } from './listenOnline'

describe('listen online: which pages the view shows itself (D197, D204, D223)', () => {
  it('YouTube Music, YouTube and the Google sign-in and consent pages stay in the view', () => {
    for (const url of [
      'https://music.youtube.com/watch?v=abc',
      'https://www.youtube.com/watch?v=abc',
      'https://youtube.com/',
      'https://consent.youtube.com/m?continue=x',
      'https://accounts.google.com/ServiceLogin',
      'https://consent.google.com/ml'
    ]) {
      expect(isListenPage(url, LISTEN_HOMES), url).toBe(true)
    }
  })

  it('Spotify’s player and its sign-in pages stay in the view, whichever service the switch shows', () => {
    for (const url of [
      'https://open.spotify.com/',
      'https://open.spotify.com/search/results/Ian',
      'https://open.spotify.com/artist/3vDUJHQtqT3jFRZqECcAAK',
      'https://accounts.spotify.com/en/login?continue=x',
      'https://challenge.spotify.com/c/abc'
    ]) {
      expect(isListenPage(url, LISTEN_HOMES), url).toBe(true)
    }
  })

  it('anything else goes to the browser, including look-alike and unencrypted hosts', () => {
    for (const url of [
      'https://example.org/',
      'https://notyoutube.com/',
      'https://youtube.com.evil.example/',
      'https://www.google.com/search?q=x',
      'https://support.google.com/youtubemusic',
      'http://music.youtube.com/',
      'https://www.spotify.com/ro/premium/',
      'https://spotify.com/',
      'https://open.spotify.com.evil.example/',
      'http://open.spotify.com/',
      'http://accounts.spotify.com/',
      'https://www.facebook.com/login',
      'spotify:track:abc',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'not a url'
    ]) {
      expect(isListenPage(url, LISTEN_HOMES), url).toBe(false)
    }
  })

  it('test homes (local mocks) are allowed on their own origin only', () => {
    const homes = { youtube: 'http://127.0.0.1:5123/ytm/', videos: 'http://127.0.0.1:5123/yt/', spotify: 'http://127.0.0.1:5123/spotify/' }
    expect(isListenPage('http://127.0.0.1:5123/ytm/search?q=x', homes)).toBe(true)
    expect(isListenPage('http://127.0.0.1:5123/spotify/search/results/x', homes)).toBe(true)
    expect(isListenPage('http://127.0.0.1:5123/yt/watch?v=x', homes)).toBe(true)
    expect(isListenPage('http://127.0.0.1:5124/', homes)).toBe(false)
  })

  it('knows whose own page it is (for that service’s style sheet); sign-in pages are no one’s', () => {
    expect(serviceOfPage('https://music.youtube.com/search?q=x', LISTEN_HOMES)).toBe('youtube')
    expect(serviceOfPage('https://open.spotify.com/album/abc', LISTEN_HOMES)).toBe('spotify')
    expect(serviceOfPage('https://accounts.spotify.com/en/login', LISTEN_HOMES)).toBeNull()
    expect(serviceOfPage('https://accounts.google.com/', LISTEN_HOMES)).toBeNull()
    expect(serviceOfPage('https://www.youtube.com/watch?v=x', LISTEN_HOMES)).toBe('videos')
    expect(serviceOfPage('https://www.youtube.com/results?search_query=x', LISTEN_HOMES)).toBe('videos')
    expect(serviceOfPage('https://consent.youtube.com/m', LISTEN_HOMES)).toBeNull()
    const homes = { youtube: 'http://127.0.0.1:5123/ytm/', videos: 'http://127.0.0.1:5123/yt/', spotify: 'http://127.0.0.1:5123/spotify/' }
    expect(serviceOfPage('http://127.0.0.1:5123/spotify/search/results/x', homes)).toBe('spotify')
    expect(serviceOfPage('http://127.0.0.1:5123/ytm/', homes)).toBe('youtube')
    expect(serviceOfPage('http://127.0.0.1:5123/yt/results?search_query=x', homes)).toBe('videos')
    expect(serviceOfPage('http://127.0.0.1:5123/other', homes)).toBeNull()
  })

  it('only web pages are handed to the browser', () => {
    expect(isWebUrl('https://example.org/a')).toBe(true)
    expect(isWebUrl('http://example.org/a')).toBe(true)
    expect(isWebUrl('file:///C:/x')).toBe(false)
    expect(isWebUrl('ms-settings:privacy')).toBe(false)
    expect(isWebUrl('')).toBe(false)
  })
})

describe('listen online: searches', () => {
  it('opens YouTube Music’s own search for the words', () => {
    expect(listenSearchUrl('youtube', YTM_HOME, 'Ian  Palmat')).toBe('https://music.youtube.com/search?q=Ian+Palmat')
    expect(listenSearchUrl('youtube', YTM_HOME, 'AC/DC & Friends #1')).toBe('https://music.youtube.com/search?q=AC%2FDC+%26+Friends+%231')
  })

  it('opens YouTube’s own results for the words (D223)', () => {
    expect(listenSearchUrl('videos', YT_HOME, 'Ian  Palmat')).toBe('https://www.youtube.com/results?search_query=Ian+Palmat')
    expect(listenSearchUrl('videos', YT_HOME, 'AC/DC & Friends #1')).toBe('https://www.youtube.com/results?search_query=AC%2FDC+%26+Friends+%231')
  })

  it('opens Spotify’s own Songs page for the words: just the songs (D211)', () => {
    expect(listenSearchUrl('spotify', SPOTIFY_HOME, 'Ian  Amuly')).toBe('https://open.spotify.com/search/song/Ian%20Amuly')
    expect(listenSearchUrl('spotify', SPOTIFY_HOME, 'AC/DC & Friends #1?')).toBe('https://open.spotify.com/search/song/AC%2FDC%20%26%20Friends%20%231%3F')
  })

  it('knows YouTube Music’s search page, where the view presses its Songs filter (D210)', () => {
    expect(isYouTubeSearch('https://music.youtube.com/search?q=x', LISTEN_HOMES)).toBe(true)
    expect(isYouTubeSearch('https://music.youtube.com/search', LISTEN_HOMES)).toBe(true)
    expect(isYouTubeSearch('https://music.youtube.com/', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://music.youtube.com/watch?v=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://music.youtube.com/searchx?q=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://open.spotify.com/search/song/x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://www.youtube.com/results?search_query=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://www.youtube.com/search?q=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('https://music.youtube.com.evil.example/search?q=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('http://music.youtube.com/search?q=x', LISTEN_HOMES)).toBe(false)
    expect(isYouTubeSearch('not a url', LISTEN_HOMES)).toBe(false)
    const homes = { youtube: 'http://127.0.0.1:5123/ytm/', videos: 'http://127.0.0.1:5123/yt/', spotify: 'http://127.0.0.1:5123/spotify/' }
    expect(isYouTubeSearch('http://127.0.0.1:5123/ytm/search?q=moss', homes)).toBe(true)
    expect(isYouTubeSearch('http://127.0.0.1:5123/search?q=moss', homes)).toBe(false)
  })

  it('no words: the home page', () => {
    expect(listenSearchUrl('youtube', YTM_HOME, '   ')).toBe(YTM_HOME)
    expect(listenSearchUrl('spotify', SPOTIFY_HOME, '')).toBe(SPOTIFY_HOME)
    expect(listenSearchUrl('videos', YT_HOME, ' ')).toBe(YT_HOME)
  })

  it('tidies the words: one line, at most 200 characters', () => {
    expect(searchWords('  a\nb\t c  ')).toBe('a b c')
    expect(searchWords('x'.repeat(300))).toHaveLength(200)
  })

  it('follows a test home’s path', () => {
    expect(listenSearchUrl('youtube', 'http://127.0.0.1:5123/ytm/', 'moss')).toBe('http://127.0.0.1:5123/ytm/search?q=moss')
    expect(listenSearchUrl('spotify', 'http://127.0.0.1:5123/spotify/', 'moss')).toBe('http://127.0.0.1:5123/spotify/search/song/moss')
    expect(listenSearchUrl('videos', 'http://127.0.0.1:5123/yt/', 'moss')).toBe('http://127.0.0.1:5123/yt/results?search_query=moss')
  })
})

describe('listen online: Get this song from a YouTube video (D226)', () => {
  const song = (title: string, channel: string) => songFromVideo(title, channel)

  it('"Artist - Title (Official Video)": the artist and the title, without what describes the video', () => {
    expect(song('Queen – Bohemian Rhapsody (Official Video Remastered)', 'Queen Official')).toEqual({ title: 'Bohemian Rhapsody', artist: 'Queen' })
    expect(song('The Killers - Mr. Brightside (Official Music Video)', 'TheKillersVEVO')).toEqual({ title: 'Mr. Brightside', artist: 'The Killers' })
    expect(song('a-ha - Take On Me (Official Video) [4K]', 'a-ha')).toEqual({ title: 'Take On Me', artist: 'a-ha' })
    expect(song('Dua Lipa - "Houdini" [Official Music Video]', 'Dua Lipa')).toEqual({ title: 'Houdini', artist: 'Dua Lipa' })
    expect(song('Free Signal — Night Drive (Lyrics)', 'Some Channel')).toEqual({ title: 'Night Drive', artist: 'Free Signal' })
  })

  it('a title alone: the channel is the artist, without " - Topic", "VEVO" or " Official"', () => {
    expect(song('Bohemian Rhapsody (Remastered 2011)', 'Queen - Topic')).toEqual({ title: 'Bohemian Rhapsody', artist: 'Queen' })
    expect(song('Shake It Off (Official Video)', 'TaylorSwiftVEVO')).toEqual({ title: 'Shake It Off', artist: 'Taylor Swift' })
    expect(song('Song Name | Official Lyric Video', 'Some  Channel')).toEqual({ title: 'Song Name', artist: 'Some Channel' })
  })

  it('keeps what names the recording: live, remix, featured artists', () => {
    expect(song('Adele - Hello (Live at the NRJ Awards)', 'Adele')).toEqual({ title: 'Hello (Live at the NRJ Awards)', artist: 'Adele' })
    expect(song('Artist - Song (Remix) (feat. Other)', 'X')).toEqual({ title: 'Song (Remix) (feat. Other)', artist: 'Artist' })
    expect(song('Audioslave - Like a Stone', 'AudioslaveVEVO')).toEqual({ title: 'Like a Stone', artist: 'Audioslave' })
  })

  it('a title that is only words about the video stays as it was', () => {
    expect(song('(Official Video)', 'X')).toEqual({ title: '(Official Video)', artist: 'X' })
  })
})
