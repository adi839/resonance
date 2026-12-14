/**
 * Listen online (D196, D204, D223): a service's own site inside Resonance — YouTube Music, YouTube or Spotify,
 * picked with the panel's switch — in a sandboxed <webview> with its own session. Resonance downloads and keeps
 * nothing from it.
 */

/** The webview's session: its own cookies and cache, apart from the app's (the services share it). */
export const LISTEN_PARTITION = 'persist:listen-online'

/**
 * The services the panel's switch offers (D204, D223). 'youtube' is YouTube Music (its id from before YouTube
 * itself joined, kept so the choice saved in settings still holds); 'videos' is YouTube.
 */
export type ListenService = 'youtube' | 'videos' | 'spotify'
export const LISTEN_SERVICES: readonly ListenService[] = ['youtube', 'videos', 'spotify']

/** Each service's home page: the real ones, or local mocks in tests. */
export type ListenHomes = Record<ListenService, string>

export const YTM_HOME = 'https://music.youtube.com/'
export const YT_HOME = 'https://www.youtube.com/'
export const SPOTIFY_HOME = 'https://open.spotify.com/'
export const LISTEN_HOMES: ListenHomes = { youtube: YTM_HOME, videos: YT_HOME, spotify: SPOTIFY_HOME }

/** YouTube's and Google's sign-in and cookie consent (YouTube's own pages too, for YouTube Music). */
const googlePages = (host: string): boolean =>
  host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'accounts.google.com' || host === 'consent.google.com'

/**
 * Hosts besides a service's own pages that the view may show, over https only: its sign-in and cookie
 * consent. Everything else opens in the browser.
 */
const SIGN_IN_PAGES: Record<ListenService, (host: string) => boolean> = {
  youtube: googlePages,
  videos: googlePages,
  spotify: (host) => host === 'accounts.spotify.com' || host === 'challenge.spotify.com'
}

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/**
 * Whether the listening view may show this page itself; anything else opens in the browser. Both services'
 * pages are allowed whichever the switch shows, so changing it never races the page that follows.
 */
export function isListenPage(url: string, homes: ListenHomes): boolean {
  const u = parse(url)
  if (!u) return false
  const host = u.hostname.toLowerCase()
  return LISTEN_SERVICES.some((s) => {
    const h = parse(homes[s])
    if (!h) return false
    return u.origin === h.origin || (u.protocol === 'https:' && SIGN_IN_PAGES[s](host))
  })
}

/** Which service's own pages these are (where its style sheet applies); null for sign-in, consent and the rest. */
export function serviceOfPage(url: string, homes: ListenHomes): ListenService | null {
  const u = parse(url)
  if (!u) return null
  for (const s of LISTEN_SERVICES) {
    const h = parse(homes[s])
    if (h && u.origin === h.origin && u.pathname.startsWith(h.pathname)) return s
  }
  return null
}

/**
 * Whether this is YouTube Music's own search page. Its Songs filter has no address of its own, so the view
 * presses it there (D210); Spotify's songs have an address (listenSearchUrl).
 */
export function isYouTubeSearch(url: string, homes: ListenHomes): boolean {
  const u = parse(url)
  const h = parse(homes.youtube)
  return !!u && !!h && u.origin === h.origin && u.pathname === new URL('search', h).pathname
}

/** Whether a page may be handed to the system browser (web pages only, never files or app links). */
export function isWebUrl(url: string): boolean {
  const u = parse(url)
  return !!u && (u.protocol === 'https:' || u.protocol === 'http:')
}

/** The words of a search, tidied: one line, single spaces, at most 200 characters. */
export function searchWords(query: string): string {
  return query.replace(/\s+/g, ' ').trim().slice(0, 200).trim()
}

/**
 * The service's own search page for these words (its home page when there are none). On Spotify, its own
 * Songs page, /search/song/<words> (D211): just the songs, in the panel and in a browser alike (its older
 * /search/<words> goes back to recent searches; /search/results/<words> mixes in artists, albums and the rest).
 * On YouTube, its results page (D223).
 */
export function listenSearchUrl(service: ListenService, home: string, query: string): string {
  const words = searchWords(query)
  if (!words) return home
  if (service === 'spotify') return new URL(`search/song/${encodeURIComponent(words)}`, home).toString()
  const u = new URL(service === 'videos' ? 'results' : 'search', home)
  u.searchParams.set(service === 'videos' ? 'search_query' : 'q', words)
  return u.toString()
}

/** Words in brackets that only describe the video, not the song: "(Official Video)", "[Lyrics]", "(4K Remaster)". */
const VIDEO_WORDS = /\s*[([](?=[^)\]]*\b(?:official|officiel|oficial|video|videoclip|audio|lyrics?|letra|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|m\/?v)\b)[^)\]]*[)\]]/gi
const DASH = /\s+[-–—]\s+/

function tidyWords(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * Get this song from a YouTube video (D226): the song's title and artist out of the video's title and channel,
 * as the page gives them to Windows' media controls. "Artist - Title (Official Video)" gives the artist and
 * the title; otherwise the title stays and the channel is the artist, without YouTube's " - Topic", "VEVO" or
 * " Official". What only describes the video goes: words in brackets such as "(Official Video)", and what
 * follows a " | ". The dialog still asks to check it.
 */
export function songFromVideo(videoTitle: string, channel: string): { title: string; artist: string } {
  const raw = tidyWords(videoTitle)
  let title = tidyWords(raw.split(/\s+(?:\||\/\/)\s+/)[0].replace(VIDEO_WORDS, ''))
  let artist = tidyWords(channel)
  const vevo = /vevo$/i.test(artist)
  artist = tidyWords(artist.replace(/\s*-\s*topic$/i, '').replace(/vevo$/i, '').replace(/\s+official$/i, '').replace(/^official\s+/i, ''))
  // "TaylorSwiftVEVO": VEVO channels run the artist's words together
  if (vevo && !artist.includes(' ')) artist = artist.replace(/([a-z])([A-Z])/g, '$1 $2')
  const parts = title.split(DASH)
  if (parts.length > 1 && parts[0] && parts.slice(1).join(' - ')) {
    artist = parts[0]
    title = parts.slice(1).join(' - ')
  }
  title = title.replace(/^["“'‘](.+)["”'’]$/, '$1').trim()
  return { title: title || raw, artist }
}
