import { app, session, type WebContents } from 'electron'
import { isListenPage, isWebUrl, LISTEN_PARTITION, serviceOfPage, type ListenHomes, type ListenService } from '@shared/listenOnline'

/**
 * Just the music (D200): in the panel, YouTube Music's own top bar (logo, its search box, account) and its
 * side menu are hidden: the panel's search box and buttons stand in for them, and the results, artist
 * photos, covers and its player bar get the room. Looks only: ads, the player and its pages are untouched.
 * A user style sheet, so it outranks the page's own; applied again on every page load. If YouTube Music
 * renames these parts, they simply show again.
 */
export const LISTEN_STYLE = `
ytmusic-nav-bar, #nav-bar-background, #nav-bar-divider, #guide-wrapper, #mini-guide, #mini-guide-background,
tp-yt-app-drawer#guide { display: none !important; }
ytmusic-app, ytmusic-app-layout { --ytmusic-nav-bar-height: 0px !important; --ytmusic-guide-width: 0px !important;
  --ytmusic-mini-guide-width: 0px !important; }
ytmusic-search-page, ytmusic-browse-response { padding-top: 6px !important; }
ytmusic-tabbed-search-results-renderer ytmusic-message-renderer:has(yt-button-renderer) { display: none !important; }
html, body { overflow-x: hidden !important; }
html, body, * { scrollbar-width: thin !important; scrollbar-color: rgba(255, 255, 255, 0.22) transparent !important; }
ytmusic-chip-cloud-renderer #chips { scrollbar-width: none !important; }
`

/**
 * The same for Spotify (D204), whose narrow layout the panel always gets: its bottom tabs (Home, Search, Your
 * Library, Premium) and the search box of its search page are hidden, as the panel's own buttons and search
 * box stand in for them; its top bar (sign-in) and its results, photos and filters stay. Looks only.
 */
export const SPOTIFY_STYLE = `
[data-testid="bottom-tab-navigation"] { display: none !important; }
[data-testid="search-page"] div:has(> div > input[data-testid="search-input"]) { display: none !important; }
html, body { overflow-x: hidden !important; }
html, body, * { scrollbar-width: thin !important; scrollbar-color: rgba(255, 255, 255, 0.22) transparent !important; }
`

const STYLES: Record<ListenService, string> = { youtube: LISTEN_STYLE, spotify: SPOTIFY_STYLE }

export interface ListenOnlineDeps {
  /** the services' home pages (local mocks in tests); null when listening online isn't available */
  homes: ListenHomes | null
  /** online services and the Listen online switch are on */
  allowed: () => boolean
  /** hand a web page to the system browser */
  openExternal: (url: string) => void
}

/**
 * Listen online (D196–D199, D204): YouTube Music's or Spotify's own site in a <webview> of the main window.
 * The guest gets no preload and no Node, runs sandboxed in its own session, shows only the services' pages
 * (and their sign-in and cookie consent; other pages open in the browser), is granted no permission but
 * copying a link, downloads nothing, and reaches nothing at all while the feature or online services are off.
 */
export class ListenOnline {
  constructor(private readonly deps: ListenOnlineDeps) {}

  get homes(): ListenHomes | null {
    return this.deps.homes
  }

  available(): boolean {
    return !!this.deps.homes && this.deps.allowed()
  }

  /** The session's rules and the guard on every guest; once, before the first <webview>. */
  init(): void {
    const ses = session.fromPartition(LISTEN_PARTITION)
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')
    ses.on('will-download', (event) => event.preventDefault())
    // switched off (or online services off): the view reaches nothing, whatever is still on screen
    ses.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: !this.available() }))
    ses.setSpellCheckerEnabled(false)
    // every guest page, from the moment it exists (before its first navigation)
    app.on('web-contents-created', (_event, contents) => {
      if (contents.getType() === 'webview') this.guardGuest(contents)
    })
  }

  /** The app window's <webview>s: only the listening view, with safe preferences. */
  guardWindow(contents: WebContents): void {
    contents.on('will-attach-webview', (event, prefs, params) => {
      delete prefs.preload
      delete prefs.enableBlinkFeatures
      prefs.nodeIntegration = false
      prefs.nodeIntegrationInSubFrames = false
      prefs.nodeIntegrationInWorker = false
      prefs.contextIsolation = true
      prefs.sandbox = true
      prefs.webSecurity = true
      prefs.allowRunningInsecureContent = false
      prefs.experimentalFeatures = false
      prefs.spellcheck = false
      // params.allowpopups stays: a link that opens a new tab then reaches the guest's window-open handler,
      // which hands web pages to the browser and never opens a window (guardGuest)
      const homes = this.deps.homes
      if (!homes || !this.deps.allowed() || params.partition !== LISTEN_PARTITION || !isListenPage(params.src ?? '', homes)) {
        event.preventDefault()
      }
    })
  }

  /** Copy a page's address to the browser, when it is one of the view's own pages. */
  openInBrowser(url: string): void {
    const homes = this.deps.homes
    if (homes && isWebUrl(url) && isListenPage(url, homes)) this.deps.openExternal(url)
  }

  /** Cookies, sign-in and cache of the view (Settings); the next page it shows starts afresh. */
  async clearData(): Promise<void> {
    const ses = session.fromPartition(LISTEN_PARTITION)
    await ses.clearStorageData()
    await ses.clearCache()
  }

  /** when pages last went to the browser: a page can't flood it with tabs */
  private sentOut: number[] = []

  private toBrowser(url: string): void {
    if (!isWebUrl(url)) return
    const now = Date.now()
    this.sentOut = this.sentOut.filter((at) => now - at < 10_000)
    if (this.sentOut.length >= 3) return
    this.sentOut.push(now)
    this.deps.openExternal(url)
  }

  private guardGuest(guest: WebContents): void {
    const homes = this.deps.homes
    const elsewhere = (url: string): void => this.toBrowser(url)
    // new windows (links that open a tab, pop-ups): the browser, if they are web pages at all
    guest.setWindowOpenHandler(({ url }) => {
      elsewhere(url)
      return { action: 'deny' }
    })
    guest.on('will-navigate', (event) => {
      if (homes && isListenPage(event.url, homes)) return
      event.preventDefault()
      elsewhere(event.url)
    })
    guest.on('dom-ready', () => {
      const service = homes && serviceOfPage(guest.getURL(), homes)
      if (service) void guest.insertCSS(STYLES[service], { cssOrigin: 'user' }).catch(() => {})
    })
    guest.on('will-redirect', (event) => {
      if (!event.isMainFrame || (homes && isListenPage(event.url, homes))) return
      event.preventDefault()
      elsewhere(event.url)
    })
  }
}
