import { app, BrowserWindow, nativeTheme } from 'electron'
import { resolve } from 'node:path'
import scannerWorkerPath from './workers/scanner.worker?modulePath'
import { openDatabase, type DB } from './db/connection'
import { LibraryRepo } from './db/libraryRepo'
import { broadcast, registerIpc } from './ipc/router'
import { appPaths } from './paths'
import { registerProtocol, registerSchemePrivileges } from './protocol'
import { FolderService } from './services/folders'
import { ScannerController } from './services/scannerController'
import { SettingsService } from './services/settings'
import { LibraryWatcher } from './services/watcher'
import { applyWindowTheme, createMainWindow } from './windows'

// Test/dev hook: isolate the profile (used by scripts/smoke.mjs). Must run before `ready`.
if (process.env.RESONANCE_USER_DATA) app.setPath('userData', resolve(process.env.RESONANCE_USER_DATA))

registerSchemePrivileges()
app.setAppUserModelId('app.resonance.player')

let mainWindow: BrowserWindow | null = null
let db: DB | null = null
let scanner: ScannerController | null = null
let watcher: LibraryWatcher | null = null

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
    scanner = new ScannerController(scannerWorkerPath, { dbPath: paths.db, coversDir: paths.covers })
    watcher = new LibraryWatcher(scanner)

    registerProtocol(repo, paths.covers)
    registerIpc({ repo, folders, settings, scanner, watcher })

    scanner.on('progress', (p) => {
      broadcast('library:scanProgress', p)
      mainWindow?.setProgressBar(p.running && p.total > 0 ? p.done / p.total : -1)
    })
    scanner.on('delta', (d) => broadcast('library:changed', d))
    settings.on('changed', (s) => {
      broadcast('settings:changed', s)
      applyWindowTheme(mainWindow, s.theme)
    })

    // Test/dev hook: pre-seed folders (semicolon-separated) and skip onboarding.
    const seed = process.env.RESONANCE_TEST_FOLDERS
    if (seed) {
      for (const f of seed.split(';').filter(Boolean)) folders.add(f)
      settings.set({ onboarded: true })
    }

    mainWindow = createMainWindow()
    mainWindow.on('closed', () => (mainWindow = null))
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
  void (async () => {
    try {
      await watcher?.close()
      await scanner?.stop()
      db?.close()
    } finally {
      app.exit(0)
    }
  })()
})
