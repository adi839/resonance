import type { PlayerCommand, PlayerSnapshot } from '@shared/types'
import { coverUrl } from '../lib/util'
import { trackOf, usePlayer } from '../stores/player'
import { listenTakesKey } from '../stores/listenOnline'
import { engine } from './engine'

/**
 * Windows integration from the renderer side (ARCHITECTURE §6, §8):
 * - navigator.mediaSession: metadata + artwork for the Windows media flyout / lock screen, position state,
 *   and the hardware media keys (SMTC routes them to these action handlers);
 * - a compact snapshot to main for the taskbar thumbnail buttons and the tray;
 * - commands coming back from the tray, the taskbar buttons and the optional global media keys.
 */

const artworkCache = new Map<string, string>()

/** The flyout needs an image it can fetch on its own, so the cover goes in as a data URL. */
async function artworkFor(hash: string): Promise<string | null> {
  const hit = artworkCache.get(hash)
  if (hit) return hit
  const url = coverUrl(hash, 640)
  if (!url) return null
  try {
    const blob = await (await fetch(url)).blob()
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result))
      r.onerror = () => reject(r.error)
      r.readAsDataURL(blob)
    })
    if (artworkCache.size > 20) artworkCache.delete(artworkCache.keys().next().value!)
    artworkCache.set(hash, data)
    return data
  } catch {
    return null
  }
}

export function runCommand(c: PlayerCommand): void {
  if (listenTakesKey(c)) return
  const p = usePlayer.getState()
  switch (c.type) {
    case 'toggle':
      return p.toggle()
    case 'play':
      return p.play()
    case 'pause':
      return p.pause()
    case 'next':
      return p.next()
    case 'prev':
      return p.prev()
    case 'stop':
      return p.stop()
    case 'seek':
      return p.seek(c.ms)
    case 'volume':
      return p.setVolume(c.value)
  }
}

export function initDesktopBridge(): () => void {
  const offs: (() => void)[] = []
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null

  /* commands from main (tray, thumbar, global keys) */
  offs.push(window.resonance.player.onCommand(runCommand))

  /* media session */
  if (ms) {
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => runCommand({ type: 'play' })],
      ['pause', () => runCommand({ type: 'pause' })],
      ['stop', () => runCommand({ type: 'stop' })],
      ['previoustrack', () => runCommand({ type: 'prev' })],
      ['nexttrack', () => runCommand({ type: 'next' })],
      ['seekto', (d) => d.seekTime != null && usePlayer.getState().seek(d.seekTime * 1000)],
      ['seekbackward', (d) => usePlayer.getState().seekBy(-(d.seekOffset ?? 10) * 1000)],
      ['seekforward', (d) => usePlayer.getState().seekBy((d.seekOffset ?? 10) * 1000)]
    ]
    for (const [action, fn] of handlers) {
      try {
        ms.setActionHandler(action, fn)
      } catch {
        /* action not supported on this platform */
      }
    }
  }

  const updatePosition = (): void => {
    if (!ms?.setPositionState) return
    const duration = engine.durationMs / 1000
    if (!usePlayer.getState().currentId || !(duration > 0)) return
    try {
      ms.setPositionState({ duration, position: Math.min(engine.positionMs / 1000, duration), playbackRate: 1 })
    } catch {
      /* position briefly past duration while switching tracks */
    }
  }

  let metaFor: number | null = null
  const updateMetadata = (): void => {
    const id = usePlayer.getState().currentId
    if (!ms || id === metaFor) return
    metaFor = id
    const t = trackOf(id)
    if (!t) {
      ms.metadata = null
      return
    }
    ms.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album ?? '' })
    if (t.coverHash) {
      const hash = t.coverHash
      void artworkFor(hash).then((src) => {
        if (src && usePlayer.getState().currentId === id && ms.metadata) {
          ms.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album ?? '', artwork: [{ src, sizes: '640x640' }] })
        }
      })
    }
  }

  /* snapshot to main for the taskbar buttons and tray */
  let lastSnap = ''
  const broadcast = (): void => {
    const s = usePlayer.getState()
    const t = trackOf(s.currentId)
    const snap: PlayerSnapshot = {
      trackId: s.currentId,
      title: t?.title ?? null,
      artist: t?.artist ?? null,
      isPlaying: s.isPlaying,
      canPrev: s.currentId != null,
      canNext: s.currentId != null
    }
    const key = JSON.stringify(snap)
    if (key === lastSnap) return
    lastSnap = key
    void window.resonance.player.broadcast(snap).catch(() => undefined)
  }

  const onChange = (): void => {
    updateMetadata()
    if (ms) ms.playbackState = usePlayer.getState().currentId == null ? 'none' : usePlayer.getState().isPlaying ? 'playing' : 'paused'
    updatePosition()
    broadcast()
  }
  offs.push(
    usePlayer.subscribe((s, prev) => {
      if (s.currentId !== prev.currentId || s.isPlaying !== prev.isPlaying || s.durationMs !== prev.durationMs) onChange()
    })
  )
  offs.push(engine.on('seeked', updatePosition))
  offs.push(engine.on('duration', updatePosition))
  onChange()
  return () => offs.forEach((off) => off())
}
