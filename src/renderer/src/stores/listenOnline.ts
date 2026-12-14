import { create } from 'zustand'
import { listenSearchUrl, searchWords, serviceOfPage, songFromVideo, type ListenHomes, type ListenService } from '@shared/listenOnline'
import type { PlayerCommand } from '@shared/types'
import { useSettings } from './settings'

/** The parts of Electron's <webview> element used here. */
export interface WebviewElement extends HTMLElement {
  /** setting it shows that page (its own value reloads) */
  src: string
  getURL(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

interface ListenState {
  /** the services' home pages (local mocks in tests); null when listening online isn't available */
  homes: ListenHomes | null
  /** the view exists: opened once, then kept while the rest of the app is used, so the music goes on */
  open: boolean
  /** the panel's browser area while the panel is open; the view sits over it. null: the view is hidden */
  anchor: HTMLElement | null
  /** a page to show when the view is created (a search) */
  pending: string | null
  /** the words of the last search, for the panel's search box */
  query: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  /** the page didn't load (no connection) */
  failed: boolean
  /** something plays in the view */
  playing: boolean
  /** the view's music started after Resonance's: media keys go to the view (D198) */
  active: boolean
  /** the last searches, newest first (kept on this computer only) */
  recent: string[]
}

const RECENT_KEY = 'resonance.listen.recent'
const MAX_RECENT = 8

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, MAX_RECENT) : []
  } catch {
    return []
  }
}

export const useListen = create<ListenState>(() => ({
  homes: null,
  open: false,
  anchor: null,
  pending: null,
  query: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
  failed: false,
  playing: false,
  active: false,
  recent: loadRecent()
}))

function saveRecent(recent: string[]): void {
  useListen.setState({ recent })
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent))
  } catch {
    // storage full or unavailable: the list just isn't kept
  }
}

function remember(words: string): void {
  const lower = words.toLowerCase()
  saveRecent([words, ...useListen.getState().recent.filter((w) => w.toLowerCase() !== lower)].slice(0, MAX_RECENT))
}

export const clearRecentSearches = (): void => saveRecent([])

let loaded = false
/** Learn the home pages once (main decides them: the real services, or a test's mocks). */
export function loadListenHome(): void {
  if (loaded) return
  loaded = true
  void window.resonance.listen.homes().then((homes) => useListen.setState({ homes }))
}

/** The service the panel's switch is on (D204). */
export function listenService(): ListenService {
  return useSettings.getState().settings?.online.listenService ?? 'youtube'
}

export function useListenService(): ListenService {
  return useSettings((s) => s.settings?.online.listenService ?? 'youtube')
}

/** Listening online is on: online services and its own switch (D196). */
export function useListenAllowed(): boolean {
  return useSettings((s) => !!s.settings && s.settings.online.enabled && s.settings.online.listenOnline)
}

/** Listening online is on and available (the home pages are known). */
export function useListenOn(): boolean {
  const homes = useListen((s) => s.homes)
  return useListenAllowed() && !!homes
}

/** The Listen online panel is the right column. */
export function useListenPanelOpen(): boolean {
  return useSettings((s) => s.settings?.ui.rightPanel === 'online')
}

let view: WebviewElement | null = null

export function setListenView(el: WebviewElement | null): void {
  view = el
}

/** Show a page in the view: now if it exists, else as its first page. */
export function showInListen(url: string): void {
  if (view) {
    useListen.setState({ failed: false })
    view.src = url
  } else {
    useListen.setState({ pending: url, open: true })
  }
}

function setPanel(on: boolean): void {
  const s = useSettings.getState()
  const current = s.settings?.ui.rightPanel ?? null
  if (on && current !== 'online') void s.update({ ui: { rightPanel: 'online' } })
  else if (!on && current === 'online') void s.update({ ui: { rightPanel: null } })
}

/** Open the Listen online panel, searching for these words if there are any. Without words and before
 * any search it shows its search box only: the service loads when there is something to look for. */
export function openListen(query?: string): void {
  if (!useListen.getState().homes) return
  if (query != null && searchWords(query)) listenNav.search(query)
  setPanel(true)
}

/** Close the panel; what plays in it goes on. */
export const closeListenPanel = (): void => setPanel(false)

export function toggleListenPanel(): void {
  if (useSettings.getState().settings?.ui.rightPanel === 'online') closeListenPanel()
  else openListen()
}

/** The pause button of whatever plays in the view (YouTube's own player follows its media element). */
const PAUSE_MEDIA = "for (const m of document.querySelectorAll('video, audio')) m.pause()"

export function pauseListen(): void {
  void view?.executeJavaScript(PAUSE_MEDIA).catch(() => {})
}

/** The service's own buttons (YouTube Music's, YouTube's player's or Spotify's), so its player shows the change;
 * a page without them: its media element. YouTube's are looked for under its own app only (ytd-app), so YouTube
 * Music's player, made of the same parts, keeps its own bar's buttons. */
const KEY_ACTIONS: Partial<Record<PlayerCommand['type'], string>> = {
  toggle: `(() => {
    const b = document.querySelector('ytmusic-player-bar #play-pause-button, [data-testid="control-button-playpause"], ytd-app #movie_player .ytp-play-button')
    if (b) return b.click()
    const m = document.querySelector('video, audio')
    if (m) m.paused ? m.play().catch(() => {}) : m.pause()
  })()`,
  next: `document.querySelector('ytmusic-player-bar .next-button, [data-testid="control-button-skip-forward"], ytd-app #movie_player .ytp-next-button')?.click()`,
  prev: `document.querySelector('ytmusic-player-bar .previous-button, [data-testid="control-button-skip-back"], ytd-app #movie_player .ytp-prev-button')?.click()`,
  pause: PAUSE_MEDIA,
  stop: PAUSE_MEDIA
}

/**
 * A media key (play/pause, next, previous) while the view's music was the last to start goes to the view,
 * not to Resonance's player (D198). Returns whether the view took it.
 */
export function listenTakesKey(c: PlayerCommand): boolean {
  if (!c.key || !view || !useListen.getState().active) return false
  const code = KEY_ACTIONS[c.type]
  if (!code) return false
  void view.executeJavaScript(code, true).catch(() => {})
  return true
}

/**
 * Get this song (D220): the title, artist and album of the song in the view, as the page gives them to Windows'
 * media controls (its media session). Read only when the user asks, and nothing else of the page. While an ad
 * plays, YouTube's player is marked "ad-showing" and the media session describes the ad: no song then.
 */
const NOW_PLAYING = `(() => {
  if (document.querySelector('.html5-video-player.ad-showing')) return { ad: true }
  const m = navigator.mediaSession && navigator.mediaSession.metadata
  if (!m) return null
  const s = (v) => String(v == null ? '' : v).slice(0, 400)
  return { title: s(m.title), artist: s(m.artist), album: s(m.album) }
})()`

/**
 * The song the view plays or last played; 'ad' while an ad plays; null when it has none (or no view). On
 * YouTube itself it is a video's title and channel, made into the song's title and artist (D226).
 */
export async function nowPlayingInListen(): Promise<{ title: string; artist: string; album: string | null } | 'ad' | null> {
  const v = view
  if (!v) return null
  try {
    const r = (await v.executeJavaScript(NOW_PLAYING)) as unknown
    if (!r || typeof r !== 'object') return null
    const o = r as Record<string, unknown>
    if (o.ad === true) return 'ad'
    const text = (x: unknown): string => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 200).trim() : '')
    const title = text(o.title)
    if (!title) return null
    const homes = useListen.getState().homes
    if (homes && serviceOfPage(v.getURL(), homes) === 'videos') return { ...songFromVideo(title, text(o.artist)), album: null }
    return { title, artist: text(o.artist), album: text(o.album) || null }
  } catch {
    return null
  }
}

/** This service's own search page for these words. */
function searchOn(service: ListenService, query: string): void {
  const homes = useListen.getState().homes
  const words = searchWords(query)
  if (!homes || !words) return
  useListen.setState({ query: words })
  remember(words)
  showInListen(listenSearchUrl(service, homes[service], words))
}

/**
 * The panel's switch (D204, D223): YouTube Music, YouTube or Spotify. Once something shows, the service picked
 * shows the same search (the words in the box, else the last search), or its home page; before that, nothing
 * loads.
 */
export function setListenService(service: ListenService, words?: string): void {
  if (service === listenService()) return
  void useSettings.getState().update({ online: { listenService: service } })
  const { homes, open, query } = useListen.getState()
  if (!homes || !open) return
  const again = searchWords(words ?? '') || query
  if (again) searchOn(service, again)
  else showInListen(homes[service])
}

export const listenNav = {
  back: (): void => view?.goBack(),
  forward: (): void => view?.goForward(),
  reload: (): void => {
    useListen.setState({ failed: false })
    view?.reload()
  },
  home: (): void => {
    const homes = useListen.getState().homes
    if (homes) showInListen(homes[listenService()])
  },
  /** the service's own search page for these words */
  search: (query: string): void => searchOn(listenService(), query),
  openInBrowser: (): void => {
    const url = view?.getURL()
    if (url) void window.resonance.listen.openInBrowser(url)
  },
  url: (): string | null => view?.getURL() ?? null
}
