import { app, session, type WebContents } from 'electron'
import { isListenPage, isWebUrl, isYouTubeSearch, LISTEN_PARTITION, serviceOfPage, type ListenHomes, type ListenService } from '@shared/listenOnline'

/**
 * Just the music (D200): in the panel, YouTube Music's own top bar (logo, its search box, account) and its
 * side menu are hidden: the panel's search box and buttons stand in for them.
 * Only the songs (D210): its filters and every result that doesn't play (artists, albums, playlists,
 * podcasts, profiles), the rows' menus, the player's tabs (Up next, Lyrics, Comments, Related) and its menu
 * are hidden too, home keeps only its rows of songs, and the names in a row are no longer links to other
 * pages. The songs, their covers, the player and its ads stay: the ads pay for the free music.
 * Sideways scrolling is off on html only (D209): on body too, it cut the home page off after its first lines.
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
html { overflow-x: hidden !important; }
html, body, * { scrollbar-width: thin !important; scrollbar-color: rgba(255, 255, 255, 0.22) transparent !important; }
ytmusic-chip-cloud-renderer,
ytmusic-tabbed-search-results-renderer :is(ytmusic-item-section-renderer, ytmusic-card-shelf-renderer):not(:has(a[href*="watch?v="])),
ytmusic-browse-response ytmusic-carousel-shelf-renderer:not(:has(ytmusic-responsive-list-item-renderer)),
ytmusic-responsive-list-item-renderer ytmusic-menu-renderer,
ytmusic-player-page #side-panel, ytmusic-player-page ytmusic-menu-renderer.context-menu-button { display: none !important; }
ytmusic-responsive-list-item-renderer .secondary-flex-columns a { pointer-events: none !important; }
`

/**
 * Only the songs (D210): on YouTube Music's search page the view presses its own Songs filter, found by
 * YouTube Music's filter code rather than its label (any language), once its filters show; never twice in a
 * row, since a second press would turn it off. Nothing is read out of the page.
 */
export const SONGS_FILTER = `(() => {
  const press = (tries) => {
    if (Date.now() - (window.__resonanceSongsAt || 0) < 3000) return
    const chip = [...document.querySelectorAll('ytmusic-chip-cloud-chip-renderer')].find((c) =>
      String(c.data?.navigationEndpoint?.searchEndpoint?.params ?? '').startsWith('EgWKAQII'))
    if (chip) {
      if (!chip.hasAttribute('is-selected')) { window.__resonanceSongsAt = Date.now(); chip.click() }
      return
    }
    if (tries < 40) setTimeout(() => press(tries + 1), 250)
  }
  press(0)
})()`

/**
 * The same for Spotify (D204), whose narrow layout the panel always gets: its bottom tabs (Home, Search, Your
 * Library, Premium) and the search box of its search page are hidden, as the panel's own buttons and search
 * box stand in for them. Only the songs (D211): its searches open its own Songs page; its filters, top bar
 * (logo, Open App, menu) and footer are hidden (the room the top bar kept goes too), and home keeps only its
 * shelves of songs. Its Premium banner stays (an ad, with its own close button). Looks only.
 */
export const SPOTIFY_STYLE = `
[data-testid="bottom-tab-navigation"] { display: none !important; }
[data-testid="search-page"] div:has(> div > input[data-testid="search-input"]) { display: none !important; }
[data-testid="entity-view-top-bar"], [data-testid="masthead-footer"],
[data-testid="search-page"] > div:has([data-testid="filter-chips-container"]),
div:has(> [data-testid="carousel-mwp"]):not(:has(a[href^="/track/"])) { display: none !important; }
[data-testid="entity-view-top-bar"] + * > :first-child { margin-top: 0 !important; }
[data-testid="search-page"] { padding-top: 6px !important; }
html { overflow-x: hidden !important; }
html, body, * { scrollbar-width: thin !important; scrollbar-color: rgba(255, 255, 255, 0.22) transparent !important; }
`

/**
 * Just the videos (D224), for YouTube itself (D223): as on YouTube Music, its top bar (logo, search box, sign-in)
 * and side menu are hidden, since the panel's search box and buttons stand in for them. Its results keep the
 * videos (with mixes, playlists and channels) and their ads; its filters, Shorts shelves, films for sale and
 * other searches are hidden. A video's page keeps the player, its title and its channel; the buttons under it,
 * its description, comments, shop, live chat and the videos to watch next are hidden. Results get smaller
 * thumbnails, so their titles fit beside them in the narrow panel, and the muted preview YouTube plays under the
 * mouse is hidden (it misplaces itself beside those thumbnails; Resonance's music doesn't stop for it, D225).
 * The page follows the app's dark or light theme, as YouTube follows the system's. Looks only.
 */
export const YOUTUBE_STYLE = `
#masthead-container, ytd-masthead, tp-yt-app-drawer#guide, ytd-mini-guide-renderer { display: none !important; }
ytd-app { --ytd-masthead-height: 0px !important; }
ytd-page-manager#page-manager { margin-top: 0 !important; }
ytd-search-header-renderer, ytd-search grid-shelf-view-model, ytd-search ytd-reel-shelf-renderer, ytd-movie-renderer,
ytd-horizontal-card-list-renderer, ytd-universal-watch-card-renderer, ytd-secondary-search-container-renderer,
ytd-browse ytd-feed-filter-chip-bar-renderer, ytd-browse ytd-rich-shelf-renderer[is-shorts], ytd-video-preview { display: none !important; }
ytd-watch-metadata #actions, ytd-watch-metadata #description, ytd-watch-metadata #subscribe-button,
ytd-watch-flexy :is(#comments, #related, #secondary, #playlist, #chat, #clarify-box, #donation-shelf),
ytd-merch-shelf-renderer, ytd-ticket-shelf-renderer, ytd-engagement-panel-section-list-renderer { display: none !important; }
ytd-search ytd-video-renderer ytd-thumbnail.ytd-video-renderer,
ytd-search yt-lockup-view-model :is(.ytLockupViewModelContentImage, .yt-lockup-view-model-wiz__content-image, .yt-lockup-view-model__content-image) {
  min-width: 0 !important; max-width: 168px !important; width: 168px !important; flex: none !important; margin-right: 12px !important;
  align-self: flex-start !important; height: auto !important; }
ytd-search yt-lockup-view-model yt-collection-thumbnail-view-model { height: auto !important; }
html { overflow-x: hidden !important; }
html, body, * { scrollbar-width: thin !important; scrollbar-color: rgba(128, 128, 128, 0.45) transparent !important; }
`

const STYLES: Record<ListenService, string> = { youtube: LISTEN_STYLE, videos: YOUTUBE_STYLE, spotify: SPOTIFY_STYLE }

/**
 * What the view's pages may ask for: copying a link, and full screen for a video (D225), which fills the screen
 * until Esc or the player's own button. Nothing else (camera, microphone, location, notifications…).
 */
const GRANTED = new Set(['clipboard-sanitized-write', 'fullscreen'])

export interface ListenOnlineDeps {
  /** the services' home pages (local mocks in tests); null when listening online isn't available */
  homes: ListenHomes | null
  /** online services and the Listen online switch are on */
  allowed: () => boolean
  /** hand a web page to the system browser */
  openExternal: (url: string) => void
}

/**
 * Listen online (D196–D199, D204, D223): YouTube Music's, YouTube's or Spotify's own site in a <webview> of the
 * main window. The guest gets no preload and no Node, runs sandboxed in its own session, shows only the services'
 * pages (and their sign-in and cookie consent; other pages open in the browser), is granted no permission but
 * copying a link and a video's full screen, downloads nothing, and reaches nothing at all while the feature or
 * online services are off.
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
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(GRANTED.has(permission)))
    ses.setPermissionCheckHandler((_wc, permission) => GRANTED.has(permission))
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
    // a page that asks to stay (YouTube Music while it plays) can't stop the panel's own buttons (D208)
    guest.on('will-prevent-unload', (event) => event.preventDefault())
    const songsOnly = (url: string): void => {
      if (homes && isYouTubeSearch(url, homes)) void guest.executeJavaScript(SONGS_FILTER).catch(() => {})
    }
    guest.on('dom-ready', () => {
      const url = guest.getURL()
      const service = homes && serviceOfPage(url, homes)
      if (service) void guest.insertCSS(STYLES[service], { cssOrigin: 'user' }).catch(() => {})
      songsOnly(url)
    })
    guest.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) songsOnly(url)
    })
    guest.on('will-redirect', (event) => {
      if (!event.isMainFrame || (homes && isListenPage(event.url, homes))) return
      event.preventDefault()
      elsewhere(event.url)
    })
  }
}
