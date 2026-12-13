import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray, type NativeImage, type ThumbarButton } from 'electron'
import sharp from 'sharp'
import type { PlayerCommand, PlayerSnapshot } from '@shared/types'

/**
 * Windows desktop integration (ARCHITECTURE §8): taskbar thumbnail buttons, tray icon and menu,
 * close-to-tray, and the opt-in global media-key fallback. The renderer reports player state with
 * `player:broadcast`; buttons and keys send `player:command` back.
 */

const GLYPH = {
  prev: '<path d="M19 5.2v13.6a.8.8 0 0 1-1.25.66L8.4 12.66a.8.8 0 0 1 0-1.32l9.35-6.8A.8.8 0 0 1 19 5.2z"/><rect x="5" y="5" width="2.6" height="14" rx="1.1"/>',
  next: '<path d="M5 5.2v13.6a.8.8 0 0 0 1.25.66l9.35-6.8a.8.8 0 0 0 0-1.32L6.25 4.54A.8.8 0 0 0 5 5.2z"/><rect x="16.4" y="5" width="2.6" height="14" rx="1.1"/>',
  play: '<path d="M7 4.9v14.2a.9.9 0 0 0 1.37.77l11.4-7.1a.9.9 0 0 0 0-1.54L8.37 4.13A.9.9 0 0 0 7 4.9z"/>',
  pause: '<rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/>'
} as const
type Glyph = keyof typeof GLYPH

const LOGO = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a78bfa"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs>
<rect width="32" height="32" rx="9" fill="url(#g)"/><circle cx="11" cy="16" r="2.6" fill="#0b0712"/>
<path d="M15 10.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="#0b0712" stroke-width="2.4" stroke-linecap="round"/>
<path d="M19.2 7a12 12 0 0 1 0 18" fill="none" stroke="#0b0712" stroke-width="2.4" stroke-linecap="round" opacity="0.7"/>`

/** Render an SVG at 100 %, 150 % and 200 % into one multi-resolution NativeImage. */
async function renderIcon(body: string, viewBox: number, base: number, fill?: string): Promise<NativeImage> {
  const img = nativeImage.createEmpty()
  for (const scale of [1, 1.5, 2]) {
    const px = Math.round(base * scale)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${viewBox} ${viewBox}"${fill ? ` fill="${fill}"` : ''}>${body}</svg>`
    const buffer = await sharp(Buffer.from(svg)).png().toBuffer()
    img.addRepresentation({ scaleFactor: scale, buffer })
  }
  return img
}

export interface DesktopOptions {
  getWindow(): BrowserWindow | null
  send(cmd: PlayerCommand): void
  /** setting: hide to the tray instead of quitting when the window is closed */
  closeToTray(): boolean
  /** something else handles this close (the mini player goes back to the full window) */
  interceptsClose?(): boolean
}

export class DesktopIntegration {
  private icons: Partial<Record<Glyph, NativeImage>> = {}
  private trayIcon: NativeImage | null = null
  private tray: Tray | null = null
  private snapshot: PlayerSnapshot = { trackId: null, title: null, artist: null, isPlaying: false, canPrev: false, canNext: false }
  private mediaKeys = false
  private quitting = false
  private lastBlur = 0
  private lastThumbar: { tooltip: string; disabled: boolean }[] = []

  constructor(private opts: DesktopOptions) {}

  async init(): Promise<void> {
    const entries = await Promise.all(
      (Object.keys(GLYPH) as Glyph[]).map(async (k) => [k, await renderIcon(GLYPH[k], 24, 16, '#ffffff')] as const)
    )
    for (const [k, img] of entries) this.icons[k] = img
    this.trayIcon = await renderIcon(LOGO, 32, 16)
    this.createTray()
    this.applyThumbar()
  }

  /** Hook a (new) main window: close-to-tray and re-applying the thumbar after show/restore. */
  attach(win: BrowserWindow): void {
    win.on('close', (e) => {
      if (this.opts.interceptsClose?.()) return
      if (this.hidesOnClose()) {
        e.preventDefault()
        win.hide()
      }
    })
    // Windows drops thumbnail buttons when the taskbar button is re-created
    win.on('show', () => this.applyThumbar())
    win.on('restore', () => this.applyThumbar())
    // clicking the tray icon takes focus away first, so remember when the window lost it
    win.on('blur', () => (this.lastBlur = Date.now()))
  }

  /** True when closing the window only hides it to the tray. */
  hidesOnClose(): boolean {
    return !this.quitting && this.opts.closeToTray()
  }

  /** Called from before-quit, so close-to-tray no longer intercepts the close. */
  setQuitting(): void {
    this.quitting = true
  }

  update(s: PlayerSnapshot): void {
    const changed =
      s.isPlaying !== this.snapshot.isPlaying ||
      s.canPrev !== this.snapshot.canPrev ||
      s.canNext !== this.snapshot.canNext ||
      s.trackId !== this.snapshot.trackId ||
      s.title !== this.snapshot.title
    this.snapshot = s
    if (!changed) return
    this.applyThumbar()
    this.updateTray()
  }

  setGlobalMediaKeys(on: boolean): void {
    if (on === this.mediaKeys) return
    this.mediaKeys = on
    const keys: [string, PlayerCommand][] = [
      ['MediaPlayPause', { type: 'toggle', key: true }],
      ['MediaNextTrack', { type: 'next', key: true }],
      ['MediaPreviousTrack', { type: 'prev', key: true }],
      ['MediaStop', { type: 'stop', key: true }]
    ]
    for (const [accel, cmd] of keys) {
      if (on) {
        if (!globalShortcut.register(accel, () => this.opts.send(cmd))) console.warn(`[desktop] could not register ${accel}`)
      } else if (globalShortcut.isRegistered(accel)) {
        globalShortcut.unregister(accel)
      }
    }
  }

  dispose(): void {
    this.setGlobalMediaKeys(false)
    this.tray?.destroy()
    this.tray = null
  }

  /* ───────── taskbar thumbnail buttons ───────── */

  private applyThumbar(): void {
    const win = this.opts.getWindow()
    const { prev, next, play, pause } = this.icons
    if (!win || win.isDestroyed() || !prev || !next || !play || !pause) return
    const s = this.snapshot
    const has = s.trackId != null
    const buttons: ThumbarButton[] = [
      { tooltip: 'Previous', icon: prev, flags: has && s.canPrev ? [] : ['disabled'], click: () => this.opts.send({ type: 'prev' }) },
      s.isPlaying
        ? { tooltip: 'Pause', icon: pause, flags: [], click: () => this.opts.send({ type: 'pause' }) }
        : { tooltip: 'Play', icon: play, flags: has ? [] : ['disabled'], click: () => this.opts.send({ type: 'play' }) },
      { tooltip: 'Next', icon: next, flags: has && s.canNext ? [] : ['disabled'], click: () => this.opts.send({ type: 'next' }) }
    ]
    win.setThumbarButtons(buttons)
    this.lastThumbar = buttons.map((b) => ({ tooltip: b.tooltip ?? '', disabled: !!b.flags?.includes('disabled') }))
  }

  /** Test hook: what the taskbar buttons and tray currently show. */
  debug(): Record<string, unknown> {
    return { snapshot: this.snapshot, thumbar: this.lastThumbar, tray: !!this.tray, mediaKeys: this.mediaKeys }
  }

  /** Test hook: press a taskbar button. */
  pressThumbar(tooltip: string): boolean {
    const map: Record<string, PlayerCommand> = { Previous: { type: 'prev' }, Next: { type: 'next' }, Play: { type: 'play' }, Pause: { type: 'pause' } }
    const b = this.lastThumbar.find((x) => x.tooltip === tooltip)
    if (!b || b.disabled || !map[tooltip]) return false
    this.opts.send(map[tooltip])
    return true
  }

  /* ───────── tray ───────── */

  private createTray(): void {
    if (this.tray || !this.trayIcon) return
    this.tray = new Tray(this.trayIcon)
    this.tray.on('click', () => this.toggleWindow())
    this.updateTray()
  }

  private updateTray(): void {
    if (!this.tray) return
    const s = this.snapshot
    const has = s.trackId != null
    const playing = has && s.title ? `${s.title}${s.artist ? ` — ${s.artist}` : ''}` : null
    // tooltips are capped at 127 characters on Windows
    this.tray.setToolTip((playing ? `Resonance\n${playing}` : 'Resonance').slice(0, 127))
    const menu = Menu.buildFromTemplate([
      ...(playing ? [{ label: playing.length > 60 ? `${playing.slice(0, 59)}…` : playing, enabled: false }, { type: 'separator' as const }] : []),
      { label: s.isPlaying ? 'Pause' : 'Play', enabled: has, click: () => this.opts.send({ type: s.isPlaying ? 'pause' : 'play' }) },
      { label: 'Next', enabled: has && s.canNext, click: () => this.opts.send({ type: 'next' }) },
      { label: 'Previous', enabled: has && s.canPrev, click: () => this.opts.send({ type: 'prev' }) },
      { type: 'separator' },
      { label: 'Show Resonance', click: () => this.showWindow() },
      { label: 'Quit', click: () => app.quit() }
    ])
    this.tray.setContextMenu(menu)
  }

  private showWindow(): void {
    const win = this.opts.getWindow()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  private toggleWindow(): void {
    const win = this.opts.getWindow()
    if (!win) return
    const wasFocused = win.isFocused() || Date.now() - this.lastBlur < 400
    if (win.isVisible() && !win.isMinimized() && wasFocused) win.hide()
    else this.showWindow()
  }
}
