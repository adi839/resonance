import { screen, type BrowserWindow, type Rectangle } from 'electron'

/**
 * Mini player (brief: "a small always-on-top window"; D167): the main window itself turns into a small
 * square that stays on top, so playback, the visualizer and the queue never move to another renderer.
 * The renderer swaps its layout before the window shrinks and after it grows back, so neither layout is
 * ever drawn at the other's size. Closing the mini player goes back to the full window (quitting still
 * works from the tray, or from the full window). Its place on screen is remembered.
 */

export const MINI_SIZE = { width: 320, height: 320 }
export const MINI_MIN = { width: 240, height: 220 }
export const MINI_MAX = { width: 640, height: 640 }
const NORMAL_MIN = { width: 960, height: 620 }
const MARGIN = 24
/** the mini player's slimmer caption-button strip */
export const MINI_TITLEBAR = 32
const FULL_TITLEBAR = 44

export interface MiniPlayerOptions {
  getWindow(): BrowserWindow | null
  loadBounds(): Rectangle | null
  saveBounds(b: Rectangle): void
  setTitleBarHeight(win: BrowserWindow, height: number): void
  /** tell the renderer which layout to show */
  notify(mini: boolean): void
  /** the app is quitting: a close is a close */
  quitting(): boolean
}

function onSomeScreen(b: Rectangle): boolean {
  const x = b.x + b.width / 2
  const y = b.y + 16
  return screen.getAllDisplays().some(({ workArea: a }) => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height)
}

export class MiniPlayer {
  private mini = false
  private normal: { bounds: Rectangle; maximized: boolean } | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private switching: ReturnType<typeof setTimeout> | null = null

  constructor(private o: MiniPlayerOptions) {}

  get active(): boolean {
    return this.mini
  }

  attach(win: BrowserWindow): void {
    win.on('close', (e) => {
      if (!this.mini || this.o.quitting()) return
      e.preventDefault()
      // after the other close handlers, which also see `active` and stand back
      setImmediate(() => this.set(false))
    })
    const remember = (): void => {
      if (!this.mini || this.switching) return
      if (this.saveTimer) clearTimeout(this.saveTimer)
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null
        if (this.mini && !win.isDestroyed()) this.o.saveBounds(win.getBounds())
      }, 400)
    }
    win.on('moved', remember)
    win.on('resized', remember)
  }

  private placement(win: BrowserWindow): Rectangle {
    const raw = this.o.loadBounds()
    const saved = raw && [raw.x, raw.y, raw.width, raw.height].every((v) => typeof v === 'number' && Number.isFinite(v)) ? raw : null
    if (saved && onSomeScreen(saved)) {
      return {
        x: Math.round(saved.x),
        y: Math.round(saved.y),
        width: Math.max(MINI_MIN.width, Math.min(MINI_MAX.width, Math.round(saved.width))),
        height: Math.max(MINI_MIN.height, Math.min(MINI_MAX.height, Math.round(saved.height)))
      }
    }
    const a = screen.getDisplayMatching(win.getBounds()).workArea
    return { x: a.x + a.width - MINI_SIZE.width - MARGIN, y: a.y + a.height - MINI_SIZE.height - MARGIN, ...MINI_SIZE }
  }

  set(on: boolean): void {
    const win = this.o.getWindow()
    if (!win || win.isDestroyed() || on === this.mini || this.switching) return
    if (on) {
      this.normal = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
      this.mini = true
      this.o.notify(true)
      this.switching = setTimeout(() => {
        this.switching = null
        if (win.isDestroyed() || !this.mini) return
        if (win.isFullScreen()) win.setFullScreen(false)
        if (win.isMaximized()) win.unmaximize()
        if (win.isMinimized()) win.restore()
        win.setMinimumSize(MINI_MIN.width, MINI_MIN.height)
        win.setMaximumSize(MINI_MAX.width, MINI_MAX.height)
        win.setMaximizable(false)
        win.setFullScreenable(false)
        win.setBounds(this.placement(win))
        win.setAlwaysOnTop(true, 'floating')
        this.o.setTitleBarHeight(win, MINI_TITLEBAR)
        if (!win.isVisible()) win.show()
      }, 60)
    } else {
      if (this.saveTimer) clearTimeout(this.saveTimer)
      this.saveTimer = null
      this.o.saveBounds(win.getBounds())
      this.mini = false
      win.setAlwaysOnTop(false)
      win.setMaximumSize(0, 0)
      win.setMinimumSize(NORMAL_MIN.width, NORMAL_MIN.height)
      win.setMaximizable(true)
      win.setFullScreenable(true)
      if (this.normal) win.setBounds(this.normal.bounds)
      if (this.normal?.maximized) win.maximize()
      this.o.setTitleBarHeight(win, FULL_TITLEBAR)
      this.switching = setTimeout(() => {
        this.switching = null
        this.o.notify(false)
      }, 60)
    }
  }

  toggle(): void {
    this.set(!this.mini)
  }

  /** test hook */
  debug(): { active: boolean; onTop: boolean; bounds: Rectangle | null; minimum: number[] } {
    const win = this.o.getWindow()
    const alive = !!win && !win.isDestroyed()
    return { active: this.mini, onTop: alive ? win.isAlwaysOnTop() : false, bounds: alive ? win.getBounds() : null, minimum: alive ? win.getMinimumSize() : [] }
  }
}
