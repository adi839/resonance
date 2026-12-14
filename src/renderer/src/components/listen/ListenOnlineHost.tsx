import { WifiOff } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { LISTEN_PARTITION } from '@shared/listenOnline'
import { usePlayer } from '../../stores/player'
import { listenNav, listenService, loadListenHome, pauseListen, setListenView, useListen, useListenAllowed, type WebviewElement } from '../../stores/listenOnline'
import { Button } from '../common/controls'

type Box = { left: number; top: number; width: number; height: number }

/**
 * Something with sound plays in the view. The muted preview YouTube plays of the video under the mouse doesn't
 * count (D225): passing over its results never stops Resonance's music.
 */
const SOUND = "[...document.querySelectorAll('video, audio')].some((m) => !m.paused && !m.muted && m.volume > 0)"

/**
 * Listen online (D196, D204, D223): the <webview> with YouTube Music, YouTube or Spotify. It lives here, outside the pages and the panel,
 * so its music keeps playing while the rest of the app is used and after the panel closes (the mini player
 * too); the Listen online panel only says where it shows. Dialogs, menus, tooltips and Now Playing sit above it.
 */
export function ListenOnlineHost() {
  useEffect(loadListenHome, [])
  const open = useListen((s) => s.open)
  const homes = useListen((s) => s.homes)
  const allowed = useListenAllowed()
  useEffect(() => {
    // switched off: the view goes, and its music with it; the panel opens it again
    if (!allowed) {
      useListen.setState({ open: false, pending: null, playing: false, active: false, loading: false, failed: false, canGoBack: false, canGoForward: false })
    }
  }, [allowed])
  if (!open || !allowed || !homes) return null
  return <ListenView home={homes[listenService()]} />
}

function ListenView({ home }: { home: string }) {
  const anchor = useListen((s) => s.anchor)
  const failed = useListen((s) => s.failed)
  const ref = useRef<WebviewElement>(null)
  // the first page: a search asked for before the view existed, or the home page
  const [src] = useState(() => useListen.getState().pending ?? home)
  const box = useAnchorBox(anchor)
  // hidden, the view keeps its last size: no relayout of the page while music plays
  const [last, setLast] = useState<Box>({ left: 0, top: 0, width: 440, height: 600 })
  useEffect(() => {
    if (box) setLast(box)
  }, [box])
  const shown = !!anchor && !!box && box.width > 0 && box.height > 0
  const at = box ?? last

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // a search asked for between the first render and now still goes to the view
    const pending = useListen.getState().pending
    if (pending && pending !== src) el.src = pending
    useListen.setState({ pending: null })
    setListenView(el)
    const nav = (): void => useListen.setState({ canGoBack: el.canGoBack(), canGoForward: el.canGoForward() })
    const onStart = (): void => useListen.setState({ loading: true, failed: false })
    const onStop = (): void => {
      useListen.setState({ loading: false })
      nav()
    }
    const onFail = (e: Event): void => {
      const { errorCode, isMainFrame } = e as Event & { errorCode: number; isMainFrame: boolean }
      // -3: a navigation another one replaced, not a failure
      if (isMainFrame && errorCode !== -3) useListen.setState({ failed: true, loading: false })
    }
    // one player at a time (D198): music in the view pauses Resonance's, and media keys follow it…
    const sound = (): Promise<boolean> => el.executeJavaScript(SOUND).then((s) => s === true, () => false)
    const onPlay = (): void => {
      void sound().then((s) => {
        if (!s) return
        useListen.setState({ playing: true, active: true })
        if (usePlayer.getState().isPlaying) usePlayer.getState().pause()
      })
    }
    const onPause = (): void => {
      void sound().then((s) => useListen.setState({ playing: s }))
    }
    const events: [string, (e: Event) => void][] = [
      ['did-start-loading', onStart],
      ['did-stop-loading', onStop],
      ['did-navigate', nav],
      ['did-navigate-in-page', nav],
      ['did-fail-load', onFail],
      ['media-started-playing', onPlay],
      ['media-paused', onPause]
    ]
    for (const [name, fn] of events) el.addEventListener(name, fn)
    // …and Resonance's music pauses the view's, and takes the media keys back
    const off = usePlayer.subscribe((s, prev) => {
      if (!s.isPlaying || prev.isPlaying) return
      if (useListen.getState().playing) pauseListen()
      useListen.setState({ active: false })
    })
    return () => {
      for (const [name, fn] of events) el.removeEventListener(name, fn)
      off()
      setListenView(null)
      useListen.setState({ playing: false, active: false, loading: false, failed: false, canGoBack: false, canGoForward: false })
    }
  }, [src])

  return (
    <div
      data-testid="listen-host"
      data-shown={shown}
      aria-hidden={!shown}
      className="fixed z-[1] overflow-hidden rounded-b-xl bg-elevated"
      style={{ left: at.left, top: at.top, width: at.width, height: at.height, visibility: shown ? 'visible' : 'hidden', pointerEvents: shown ? 'auto' : 'none' }}
    >
      {/* allowpopups: links that open a new tab reach the guest's window-open handler, which sends web pages
          to the browser and never opens a window (ListenOnline.guardGuest) */}
      <webview
        ref={ref}
        src={src}
        partition={LISTEN_PARTITION}
        allowpopups={'true' as unknown as boolean}
        data-testid="listen-view"
        style={{ width: '100%', height: '100%' }}
      />
      {failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-elevated px-8 text-center" data-testid="listen-failed">
          <WifiOff className="h-9 w-9 text-muted" aria-hidden />
          <p className="text-[17px] font-bold">{t('listen.failed', { service: t(`listen.services.${listenService()}`) })}</p>
          <p className="max-w-sm text-sm text-muted">{t('listen.failedHint')}</p>
          <Button onClick={listenNav.reload}>{t('listen.retry')}</Button>
        </div>
      )}
    </div>
  )
}

/** Where the view goes: over the panel's browser area. The panel slides in, so its first frames are followed. */
function useAnchorBox(anchor: HTMLElement | null): Box | null {
  const [box, setBox] = useState<Box | null>(null)
  useLayoutEffect(() => {
    if (!anchor) {
      setBox(null)
      return
    }
    const update = (): void => {
      const r = anchor.getBoundingClientRect()
      const next = { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
      setBox((b) => (b && b.left === next.left && b.top === next.top && b.width === next.width && b.height === next.height ? b : next))
    }
    update()
    let frames = 0
    let raf = requestAnimationFrame(function follow() {
      update()
      if (++frames < 45) raf = requestAnimationFrame(follow)
    })
    const ro = new ResizeObserver(update)
    ro.observe(anchor)
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [anchor])
  return box
}
