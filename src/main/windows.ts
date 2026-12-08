import { BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import type { ThemeMode } from '@shared/settings'

const BG = '#050506'
const BG_LIGHT = '#e9e9ee'

/** Keep the native parts (caption buttons, window background, native menus) in step with the app theme. */
export function applyWindowTheme(win: BrowserWindow | null, theme: ThemeMode): void {
  nativeTheme.themeSource = theme
  if (!win || win.isDestroyed()) return
  const dark = nativeTheme.shouldUseDarkColors
  win.setBackgroundColor(dark ? BG : BG_LIGHT)
  win.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#d4d4d8' : '#3f3f46', height: 44 })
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
      spellcheck: false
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
