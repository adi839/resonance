import { app, BrowserWindow, nativeTheme, net } from 'electron'
import { resolve } from 'node:path'
import scannerWorkerPath from './workers/scanner.worker?modulePath'
import analyticsWorkerPath from './workers/analytics.worker?modulePath'
import { openDatabase, type DB } from './db/connection'
import { LibraryRepo } from './db/libraryRepo'
import { broadcast, registerIpc, testHooks } from './ipc/router'
import { AnalyticsClient } from './services/analytics'
import { HistoryService } from './services/history'
import { LyricsService } from './services/lyrics'
import { LrclibClient } from './net/lrclib'
import { NetClient } from './net/netClient'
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
import { applyWindowTheme, createMainWindow } from './windows'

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
    const folders = new FolderService(db)
    const search = new SearchService(db)
    scanner = new ScannerController(scannerWorkerPath, { dbPath: paths.db, coversDir: paths.covers })
    watcher = new LibraryWatcher(scanner)

    const history = new HistoryService(db, () => settings.get().history.paused)
    analytics = new AnalyticsClient(analyticsWorkerPath, { dbPath: paths.db })
    playerState = new PlayerStateService(db)
    // the one way out to the internet (D46): online switch, pacing, timeouts, cache
    const netClient = new NetClient(db, {
      fetch: (url, init) => net.fetch(url, init),
      online: () => settings.get().online.enabled,
      userAgent: () => {
        const contact = settings.get().online.contactUrl.trim()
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
    desktop = new DesktopIntegration({
      getWindow: () => mainWindow,
      send: (cmd) => broadcast('player:command', cmd),
      closeToTray: () => settings.get().ui.closeToTray
    })

    // test hook (scripts/smoke.mjs): reach the desktop integration from Playwright's main-process evaluate
    if (process.env.RESONANCE_TEST_HOOKS) (globalThis as Record<string, unknown>).__resonance = { desktop, playerState, history, testHooks, db, netClient, lyrics }

    registerProtocol(repo, paths.covers)
    registerIpc({ repo, folders, search, settings, scanner, watcher, playerState, desktop, history, analytics, lyrics })

    scanner.on('progress', (p) => {
      broadcast('library:scanProgress', p)
      mainWindow?.setProgressBar(p.running && p.total > 0 ? p.done / p.total : -1)
    })
    scanner.on('delta', (d) => broadcast('library:changed', d))
    settings.on('changed', (s) => {
      broadcast('settings:changed', s)
      applyWindowTheme(mainWindow, s.theme)
      desktop?.setGlobalMediaKeys(s.ui.globalMediaKeys)
    })

    // Test/dev hook: pre-seed folders (semicolon-separated) and skip onboarding.
    const seed = process.env.RESONANCE_TEST_FOLDERS
    if (seed) {
      for (const f of seed.split(';').filter(Boolean)) folders.add(f)
      settings.set({ onboarded: true })
    }

    mainWindow = createMainWindow()
    const win = mainWindow
    desktop.attach(win)
    // save the player state before the renderer goes away (close-to-tray hides instead and never gets here)
    win.on('close', (e) => {
      if (desktop?.hidesOnClose() || flushing) return
      e.preventDefault()
      void flushPlayer().finally(() => {
        if (!win.isDestroyed()) win.close()
      })
    })
    win.on('closed', () => (mainWindow = null))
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
  })
}

app.on('window-all-closed', () => app.quit())

let shuttingDown = false
app.on('before-quit', (e) => {
  if (shuttingDown) return
  shuttingDown = true
  e.preventDefault()
  desktop?.setQuitting()
  void (async () => {
    try {
      await flushPlayer()
      desktop?.dispose()
      await watcher?.close()
      await scanner?.stop()
      await analytics?.stop()
      db?.close()
    } finally {
      app.exit(0)
    }
  })()
})
