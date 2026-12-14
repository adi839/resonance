import { app, BrowserWindow, nativeTheme, net, shell } from 'electron'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import scannerWorkerPath from './workers/scanner.worker?modulePath'
import analyticsWorkerPath from './workers/analytics.worker?modulePath'
import tagsWorkerPath from './workers/tags.worker?modulePath'
import { openDatabase, type DB } from './db/connection'
import { LibraryRepo } from './db/libraryRepo'
import { broadcast, markInternal, registerIpc, testHooks } from './ipc/router'
import { AnalyticsClient } from './services/analytics'
import { HistoryService } from './services/history'
import { FeedbackService } from './services/feedback'
import { FeatureService } from './services/features'
import { LyricsService } from './services/lyrics'
import { LrclibClient } from './net/lrclib'
import { LASTFM_API, LastfmClient } from './net/lastfm'
import { CAA_API, CoverArtClient, MB_API } from './net/coverArt'
import { NetClient } from './net/netClient'
import { IA_BASE, InternetArchiveClient } from './net/internetArchive'
import { CCMIXTER_BASE, CcMixterClient } from './net/ccmixter'
import { FreeDownloadService } from './services/freeDownloads'
import { ListenOnline } from './listenOnline'
import { UpdateService, type UpdateMemory } from './services/updates'
import { createUpdater, newCancelToken } from './updater'
import { LISTEN_HOMES } from '@shared/listenOnline'
import { EnrichmentService } from './services/enrichment'
import { StorageService } from './services/storage'
import { MiniPlayer } from './miniPlayer'
import { TagEditorService, WorkerTagsBackend } from './services/tagEditor'
import { setTrackLyrics } from './db/searchIndex'
import { appPaths } from './paths'
import { registerProtocol, registerSchemePrivileges } from './protocol'
import { FolderService } from './services/folders'
import { SearchService } from './services/search'
import { ScannerController } from './services/scannerController'
import { SettingsService } from './services/settings'
import { LibraryWatcher } from './services/watcher'
import { DesktopIntegration } from './desktop'
import { PlayerStateService } from './services/playerState'
import { PlaylistService } from './services/playlists'
import { CoverStore } from './scan/covers'
import { applyWindowTheme, createAnalysisWindow, createMainWindow, setTitleBarHeight } from './windows'

// Test/dev hook: isolate the profile (used by scripts/smoke.mjs). Must run before `ready`.
if (process.env.RESONANCE_USER_DATA) app.setPath('userData', resolve(process.env.RESONANCE_USER_DATA))

registerSchemePrivileges()
app.setAppUserModelId('app.resonance.player')

let mainWindow: BrowserWindow | null = null
let db: DB | null = null
let scanner: ScannerController | null = null
let watcher: LibraryWatcher | null = null
let playerState: PlayerStateService | null = null
let desktop: DesktopIntegration | null = null
let analytics: AnalyticsClient | null = null
let features: FeatureService | null = null
let enrichment: EnrichmentService | null = null
let tagEditor: TagEditorService | null = null
let freeDownloads: FreeDownloadService | null = null
let updates: UpdateService | null = null

/**
 * Ask the renderer for its final player state and wait for it (or 800 ms) — once per quit.
 * Runs from the window's close (the renderer is still alive there) and from before-quit (tray → Quit).
 */
let flushing: Promise<void> | null = null
function flushPlayer(): Promise<void> {
  if (flushing) return flushing
  const win = mainWindow
  if (!win || win.isDestroyed() || !playerState) return Promise.resolve()
  const wait = playerState.waitForFinal(800)
  win.webContents.send('player:flush', null)
  flushing = wait
  return wait
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    const paths = appPaths()
    db = openDatabase(paths.db, { migrate: true })
    const repo = new LibraryRepo(db)
    const settings = new SettingsService(db)
    // Listen online's panel never opens by itself: YouTube Music loads only when the user opens it (D196)
    if (settings.get().ui.rightPanel === 'online') settings.set({ ui: { rightPanel: null } })
    const folders = new FolderService(db)
    const search = new SearchService(db)
    scanner = new ScannerController(scannerWorkerPath, { dbPath: paths.db, coversDir: paths.covers })
    watcher = new LibraryWatcher(scanner)

    const history = new HistoryService(db, () => settings.get().history.paused)
    analytics = new AnalyticsClient(analyticsWorkerPath, { dbPath: paths.db })
    playerState = new PlayerStateService(db)
    // tests point the online services at local mock servers (never the real network); without one, a
    // lookup that has no mock simply never runs
    const testing = !!process.env.RESONANCE_TEST_HOOKS
    const mbBase = testing ? process.env.RESONANCE_MB_URL : MB_API
    const caaBase = testing ? process.env.RESONANCE_CAA_URL : CAA_API
    const lastfmBase = testing ? process.env.RESONANCE_LASTFM_URL : LASTFM_API
    const iaBase = testing ? process.env.RESONANCE_IA_URL : IA_BASE
    const ccBase = testing ? process.env.RESONANCE_CCMIXTER_URL : CCMIXTER_BASE
    const mockIntervals: Record<string, number> = {}
    if (testing) for (const u of [mbBase, caaBase, lastfmBase, iaBase, ccBase]) if (u) mockIntervals[new URL(u).host] = 50
    // the one way out to the internet (D46): online switch, pacing, timeouts, cache
    const netClient = new NetClient(db, {
      fetch: (url, init) => net.fetch(url, init),
      intervals: mockIntervals,
      online: () => settings.get().online.enabled,
      userAgent: () => {
        // a header value: no line breaks, and nothing that would close the comment
        const contact = settings.get().online.contactUrl.replace(/[\r\n();]/g, '').trim().slice(0, 200)
        return `Resonance/${app.getVersion()} (personal desktop music player${contact ? `; ${contact}` : ''})`
      }
    })
    // tests point LRCLIB at a local mock server; never the real network
    const lrclibBase = (process.env.RESONANCE_TEST_HOOKS && process.env.RESONANCE_LRCLIB_URL) || 'https://lrclib.net'
    const mainDb = db
    const lyrics = new LyricsService(db, {
      onlineLyrics: () => settings.get().online.enabled && settings.get().online.lyrics,
      saveLrcFiles: () => settings.get().lyrics.saveLrcFiles,
      lrclib: new LrclibClient(netClient, lrclibBase),
      onText: (trackId, text) => setTrackLyrics(mainDb, trackId, text)
    })
    const feedback = new FeedbackService(db, { onChange: (state) => broadcast('feedback:changed', state) })
    // playlists (M7): every change goes to all windows as the full list (a handful of rows)
    let announcePlaylists = (): void => {}
    const playlists = new PlaylistService(db, { onChange: () => announcePlaylists() })
    announcePlaylists = () => broadcast('playlists:changed', playlists.list())
    const covers = new CoverStore(db, paths.covers, (msg) => console.warn('[covers]', msg))
    let libraryVersion = 0
    const storage = new StorageService(db, { coversDir: paths.covers, dbPath: paths.db })
    // online covers and Last.fm data in the background (M7); progress is announced at most twice a second
    let onlineTimer: ReturnType<typeof setTimeout> | null = null
    const announceOnline = (): void => {
      if (onlineTimer) return
      onlineTimer = setTimeout(() => {
        onlineTimer = null
        if (enrichment) broadcast('online:status', enrichment.status())
      }, 500)
    }
    const scanning = scanner
    enrichment = new EnrichmentService(db, {
      online: () => settings.get().online.enabled,
      coverArt: () => settings.get().online.coverArt,
      lastfmKey: () => settings.get().online.lastfmApiKey,
      lastfm: lastfmBase ? new LastfmClient(netClient, () => settings.get().online.lastfmApiKey, lastfmBase) : null,
      coverArtClient: mbBase && caaBase ? new CoverArtClient(netClient, mbBase, caaBase) : null,
      covers,
      busy: () => scanning.getStatus().running,
      onCovers: (trackIds) => {
        libraryVersion++
        broadcast('library:changed', { added: [], updated: trackIds, removed: [] })
      },
      onStatus: announceOnline
    })
    const online = enrichment
    let lastOnline = JSON.stringify(settings.get().online)
    const mini = new MiniPlayer({
      getWindow: () => mainWindow,
      loadBounds: () => playerState?.getKv<Electron.Rectangle>('ui.miniBounds') ?? null,
      saveBounds: (b) => playerState?.setKv('ui.miniBounds', b),
      setTitleBarHeight,
      notify: (on) => broadcast('window:mini', on),
      quitting: () => shuttingDown
    })
    const analyticsClient = analytics
    // placeholders (imported songs you didn't have) whose song has since been scanned
    const fillPlaceholders = async (): Promise<void> => {
      try {
        playlists.fillPlaceholders(await analyticsClient.call('matchPlaceholders', libraryVersion))
      } catch (err) {
        console.warn('[playlists] placeholder matching failed', err)
      }
    }
    // background audio analysis in a hidden window (D147–D148); progress is announced at most once a second
    let progressTimer: ReturnType<typeof setTimeout> | null = null
    const announceAnalysis = (): void => {
      if (progressTimer) return
      progressTimer = setTimeout(() => {
        progressTimer = null
        if (features) broadcast('features:progress', features.status())
      }, 1000)
    }
    const scan = scanner
    features = new FeatureService(db, {
      enabled: () => settings.get().audioAnalysis,
      busy: () => scan.getStatus().running,
      createWindow: () => {
        const w = createAnalysisWindow()
        markInternal(w)
        return w
      },
      onAnalyzed: announceAnalysis,
      onState: announceAnalysis
    })
    // Edit tags (D175): the tags worker writes what the user confirmed; the scanner then reads those files again
    const rescanning = scanner
    tagEditor = new TagEditorService(new WorkerTagsBackend(tagsWorkerPath), {
      pathOf: (id) => repo.liveTrackPath(id),
      rescan: (paths) => rescanning.paths(paths, [], [], true)
    })
    // free, legal downloads for playlist placeholders (D186–D195): only what the user confirmed, into the
    // download folder, which becomes a music folder
    const defaultDownloads = resolve((testing && process.env.RESONANCE_DOWNLOADS_DIR) || join(app.getPath('music'), 'Resonance Downloads'))
    const watching = watcher
    freeDownloads = new FreeDownloadService({
      net: netClient,
      archive: iaBase ? new InternetArchiveClient(netClient, iaBase) : null,
      ccmixter: ccBase ? new CcMixterClient(netClient, ccBase) : null,
      enabled: () => settings.get().online.enabled && settings.get().online.freeDownloads,
      lossless: () => settings.get().online.losslessDownloads,
      folder: () => resolve(settings.get().online.downloadFolder || defaultDownloads),
      placeholders: (ids) => playlists.placeholders(ids),
      ensureFolder: async (dir) => {
        await mkdir(dir, { recursive: true })
        if (folders.add(dir)) {
          // files from earlier downloads there are read too
          rescanning.scan(false)
          await watching.sync(folders.enabled().map((f) => f.path))
        }
      },
      rescan: (paths) => rescanning.paths(paths, [], []),
      trackIdByPath: (path) => repo.trackIdByPath(path),
      fill: (pairs) => playlists.fillPlaceholders(pairs),
      onStatus: (s) => broadcast('freeDownloads:status', s),
      log: (msg) => console.warn(msg)
    })
    const downloads = freeDownloads
    // Listen online (D196, D204, D223): YouTube Music, YouTube or Spotify in a locked-down <webview>; tests use
    // local mock pages, and links that leave them are only recorded
    const testListen = process.env.RESONANCE_LISTEN_URL
    const listen = new ListenOnline({
      homes: testing
        ? testListen
          ? { youtube: testListen, videos: process.env.RESONANCE_LISTEN_VIDEOS_URL ?? testListen, spotify: process.env.RESONANCE_LISTEN_SPOTIFY_URL ?? testListen }
          : null
        : LISTEN_HOMES,
      allowed: () => settings.get().online.enabled && settings.get().online.listenOnline,
      openExternal: (url) => (testing ? testHooks.external.push(url) : void shell.openExternal(url))
    })
    listen.init()
    // updates from the app's GitHub releases (D213–D218), installed when the app closes; tests use a local
    // mock feed and never install
    const kv = db
    updates = new UpdateService({
      updater: createUpdater({ testing, testFeed: process.env.RESONANCE_UPDATE_URL, pretendVersion: (testing && process.env.RESONANCE_UPDATE_AS) || undefined }),
      current: app.getVersion(),
      online: () => settings.get().online.enabled,
      autoUpdate: () => settings.get().online.autoUpdate,
      memory: {
        load: () => {
          const row = kv.prepare("SELECT value_json FROM kv WHERE key = 'updates'").get() as { value_json: string } | undefined
          let m: Record<string, unknown> = {}
          try {
            m = row ? (JSON.parse(row.value_json) as Record<string, unknown>) : {}
          } catch {
            m = {}
          }
          const text = (v: unknown): string | null => (typeof v === 'string' && v.length <= 64 ? v : null)
          return { lastCheckAt: typeof m.lastCheckAt === 'number' ? m.lastCheckAt : null, seen: text(m.seen), ranVersion: text(m.ranVersion) }
        },
        save: (m: UpdateMemory) => {
          kv.prepare("INSERT INTO kv (key, value_json) VALUES ('updates', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify(m))
        }
      },
      newToken: newCancelToken,
      quit: () => app.quit(),
      onStatus: (s) => broadcast('updates:status', s),
      firstCheckDelayMs: Number(testing && process.env.RESONANCE_UPDATE_DELAY_MS) || undefined
    })
    const updating = updates
    desktop = new DesktopIntegration({
      getWindow: () => mainWindow,
      send: (cmd) => broadcast('player:command', cmd),
      closeToTray: () => settings.get().ui.closeToTray,
      interceptsClose: () => mini.active && !shuttingDown
    })

    // test hook (scripts/smoke.mjs): reach the desktop integration from Playwright's main-process evaluate
    if (process.env.RESONANCE_TEST_HOOKS) (globalThis as Record<string, unknown>).__resonance = { desktop, playerState, history, testHooks, db, netClient, lyrics, feedback, features, playlists, fillPlaceholders, enrichment, storage, mini, tagEditor, freeDownloads: downloads, listen, updates: updating }

    registerProtocol(repo, paths.covers)
    registerIpc({ repo, folders, search, settings, scanner, watcher, playerState, desktop, history, analytics, lyrics, feedback, features, playlists, covers, libraryVersion: () => libraryVersion, storage, enrichment, mini, tags: tagEditor, freeDownloads: downloads, listen, updates: updating, matchMissing: fillPlaceholders })

    let wasScanning = false
    scanner.on('progress', (p) => {
      broadcast('library:scanProgress', p)
      mainWindow?.setProgressBar(p.running && p.total > 0 ? p.done / p.total : -1)
      if (wasScanning && !p.running) {
        // analysis waits for scans (disk + CPU); pick it up again when one ends
        features?.kick()
        // smart playlists and counts follow the library; new songs may fill placeholders
        playlists.invalidate()
        // songs new to a followed folder join its playlist (D201); either way the counts are announced
        if (!playlists.syncFolders()) announcePlaylists()
        downloads.bindPending()
        void fillPlaceholders()
        // new albums may need a cover, new artists their Last.fm data
        online.kick()
      }
      wasScanning = p.running
    })
    scanner.on('delta', (d) => {
      libraryVersion++
      broadcast('library:changed', d)
      // a downloaded song is in the library: its placeholder points at it now (D192)
      if (d.added.length || d.updated.length) downloads.bindPending()
      // a song saved into a followed folder joins its playlist (D201); a scan does this once, at its end
      if ((d.added.length || d.updated.length) && scanner && !scanner.getStatus().running) playlists.syncFolders()
    })
    settings.on('changed', (s) => {
      broadcast('settings:changed', s)
      features?.refresh()
      const nextOnline = JSON.stringify(s.online)
      if (nextOnline !== lastOnline) {
        lastOnline = nextOnline
        online.kick()
      }
      applyWindowTheme(mainWindow, s.theme)
      desktop?.setGlobalMediaKeys(s.ui.globalMediaKeys)
      updating.settingsChanged()
    })

    // Test/dev hook: pre-seed folders (semicolon-separated) and skip onboarding.
    const seed = process.env.RESONANCE_TEST_FOLDERS
    if (seed) {
      for (const f of seed.split(';').filter(Boolean)) folders.add(f)
      settings.set({ onboarded: true })
    }

    mainWindow = createMainWindow()
    const win = mainWindow
    listen.guardWindow(win.webContents)
    desktop.attach(win)
    mini.attach(win)
    // save the player state before the renderer goes away (close-to-tray hides instead and never gets here;
    // closing the mini player only brings the full window back)
    win.on('close', (e) => {
      if (desktop?.hidesOnClose() || flushing || (mini.active && !shuttingDown)) return
      e.preventDefault()
      void flushPlayer().finally(() => {
        if (!win.isDestroyed()) win.close()
      })
    })
    // Windows is shutting down or signing out: no installer may start now (D215)
    win.on('session-end', () => updating.sessionEnding())
    win.on('closed', () => {
      mainWindow = null
      // the hidden analysis window must not keep the app alive
      features?.stop()
    })
    void desktop.init().catch((err) => console.warn('[desktop] init failed', err))
    desktop.setGlobalMediaKeys(settings.get().ui.globalMediaKeys)
    applyWindowTheme(mainWindow, settings.get().theme)
    nativeTheme.on('updated', () => {
      if (settings.get().theme === 'system') applyWindowTheme(mainWindow, 'system')
    })

    const enabled = folders.enabled()
    if (enabled.length) {
      scanner.scan(false)
      void watcher.sync(enabled.map((f) => f.path))
    }
    // analysis starts a little after launch so the first seconds belong to the UI
    setTimeout(() => features?.kick(), Number(process.env.RESONANCE_TEST_HOOKS && process.env.RESONANCE_ANALYSIS_DELAY_MS) || 10_000)
    setTimeout(() => void fillPlaceholders(), 15_000)
    setTimeout(() => online.kick(), Number(testing && process.env.RESONANCE_ONLINE_DELAY_MS) || 20_000)
    updating.start()
  })
}

app.on('window-all-closed', () => app.quit())

let shuttingDown = false
app.on('before-quit', (e) => {
  if (shuttingDown) return
  shuttingDown = true
  e.preventDefault()
  desktop?.setQuitting()
  features?.stop()
  enrichment?.stop()
  freeDownloads?.cancel()
  // no new checks; a download in progress stops (a downloaded update stays, for the end of this)
  updates?.stop()
  void (async () => {
    try {
      await flushPlayer()
      desktop?.dispose()
      await watcher?.close()
      await scanner?.stop()
      await analytics?.stop()
      await tagEditor?.stop()
      await freeDownloads?.stop()
      db?.close()
    } finally {
      // everything is saved and closed: a downloaded update installs now, silently (D215)
      try {
        updates?.quitting()
      } catch (err) {
        console.warn('[updates] install failed', err)
      }
      app.exit(0)
    }
  })()
})
