import { BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import type { ThemeMode } from '@shared/settings'

const BG = '#050506'
const BG_LIGHT = '#e9e9ee'

/** height of the caption-button strip: the full window's top bar, or the mini player's slimmer one */
let titleBarHeight = 44
let lastTheme: ThemeMode = 'dark'

/** Keep the native parts (caption buttons, window background, native menus) in step with the app theme. */
export function applyWindowTheme(win: BrowserWindow | null, theme: ThemeMode): void {
  lastTheme = theme
  nativeTheme.themeSource = theme
  if (!win || win.isDestroyed()) return
  const dark = nativeTheme.shouldUseDarkColors
  win.setBackgroundColor(dark ? BG : BG_LIGHT)
  win.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#d4d4d8' : '#3f3f46', height: titleBarHeight })
}

export function setTitleBarHeight(win: BrowserWindow, height: number): void {
  titleBarHeight = height
  applyWindowTheme(win, lastTheme)
}

/**
 * The hidden analysis window (ARCHITECTURE §2 "Features"): sandboxed, muted, never shown, with a preload that
 * exposes only `analysis.next/done`. Main marks it internal so it gets no app API and no broadcasts.
 */
export function createAnalysisWindow(): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 200,
    skipTaskbar: true,
    focusable: false,
    title: 'Resonance analysis',
    webPreferences: {
      preload: join(__dirname, '../preload/analysis.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // a hidden window's timers are throttled otherwise; the pauses between songs are set by main
      backgroundThrottling: false,
      spellcheck: false
    }
  })
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/analysis.html`)
  else void win.loadFile(join(__dirname, '../renderer/analysis.html'))
  return win
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: BG,
    title: 'Resonance',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#d4d4d8', height: 44 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // audio scheduling must keep running while hidden / minimised
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      spellcheck: false,
      // Listen online (D196): one <webview>, checked and locked down by ListenOnline.guardWindow before it attaches
      webviewTag: true
    }
  })

  // test hook: automated runs show the window without stealing focus from whoever is at the keyboard
  win.once('ready-to-show', () => (process.env.RESONANCE_TEST_INACTIVE ? win.showInactive() : win.show()))

  // never navigate the app window away; open external links in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (!(dev && url.startsWith(dev)) && !url.startsWith('file://')) e.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  return win
}
