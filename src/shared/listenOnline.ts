/**
 * Listen online (D196): YouTube Music's own site inside Resonance, in a sandboxed <webview> with its own
 * session. Songs play there, from YouTube, with its ads; Resonance downloads and keeps nothing from it.
 */

/** The webview's session: its own cookies and cache, apart from the app's. */
export const LISTEN_PARTITION = 'persist:listen-online'

export const YTM_HOME = 'https://music.youtube.com/'

/** Hosts besides the home page's own that the view may show as its page: YouTube, Google sign-in and cookie consent. */
const GOOGLE_PAGES = new Set(['accounts.google.com', 'consent.google.com'])

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Whether the listening view may show this page itself; anything else opens in the browser. */
export function isListenPage(url: string, home: string): boolean {
  const u = parse(url)
  const h = parse(home)
  if (!u || !h) return false
  if (u.origin === h.origin) return true
  if (u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase()
  return host === 'youtube.com' || host.endsWith('.youtube.com') || GOOGLE_PAGES.has(host)
}

/** Whether a page is the service's own (where the panel's style sheet applies), not sign-in or cookie consent. */
export function isServicePage(url: string, home: string): boolean {
  const u = parse(url)
  const h = parse(home)
  return !!u && !!h && u.origin === h.origin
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

/** The service's own search page for these words (its home page when there are none). */
export function listenSearchUrl(home: string, query: string): string {
  const words = searchWords(query)
  if (!words) return home
  const u = new URL('search', home)
  u.searchParams.set('q', words)
  return u.toString()
}
