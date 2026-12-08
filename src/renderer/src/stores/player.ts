import { create } from 'zustand'
import type { PlayContext, TrackRow } from '@shared/types'
import { engine } from '../audio/engine'
import { useLibrary } from './library'
import { useSettings } from './settings'

/**
 * M1 player: plays a context (album, artist, list…) in order, with next/prev.
 * M2 replaces `context` + `index` with the full two-layer queue core (priority queue, shuffle, repeat).
 */
interface PlayerState {
  context: PlayContext | null
  index: number
  currentId: number | null
  isPlaying: boolean
  isLoading: boolean
  durationMs: number
  volume: number
  muted: boolean
  error: string | null
  playContext(ctx: PlayContext, index?: number): void
  playTrackIn(ctx: PlayContext, trackId: number): void
  toggle(): void
  next(): void
  prev(): void
  seek(ms: number): void
  setVolume(v: number): void
  toggleMute(): void
}

function track(id: number | null): TrackRow | undefined {
  return id == null ? undefined : useLibrary.getState().trackById.get(id)
}

/** First playable index at or after `from` (stepping by `dir`), or -1. */
function playableIndex(ctx: PlayContext, from: number, dir: 1 | -1): number {
  const lib = useLibrary.getState().trackById
  for (let i = from; i >= 0 && i < ctx.trackIds.length; i += dir) {
    const t = lib.get(ctx.trackIds[i])
    if (t && t.playable) return i
  }
  return -1
}

let volumeSaveTimer: ReturnType<typeof setTimeout> | null = null

export const usePlayer = create<PlayerState>((set, get) => {
  const start = (ctx: PlayContext, index: number): void => {
    const i = playableIndex(ctx, Math.max(0, index), 1)
    if (i < 0) {
      set({ error: 'unplayable' })
      return
    }
    const id = ctx.trackIds[i]
    set({ context: ctx, index: i, currentId: id, error: null, durationMs: track(id)?.durationMs ?? 0 })
    void engine.load(id, { autoplay: true })
  }

  return {
    context: null,
    index: 0,
    currentId: null,
    isPlaying: false,
    isLoading: false,
    durationMs: 0,
    volume: 0.8,
    muted: false,
    error: null,

    playContext(ctx, index = 0) {
      start(ctx, index)
    },

    playTrackIn(ctx, trackId) {
      start(ctx, Math.max(0, ctx.trackIds.indexOf(trackId)))
    },

    toggle() {
      const { currentId, context } = get()
      if (currentId == null) {
        if (context) start(context, 0)
        return
      }
      if (engine.paused) void engine.play()
      else engine.pause()
    },

    next() {
      const { context, index } = get()
      if (!context) return
      const i = playableIndex(context, index + 1, 1)
      if (i < 0) {
        // end of context: stop at the beginning of the last track (M2 adds repeat/autoplay)
        engine.pause()
        engine.seek(0)
        return
      }
      start(context, i)
    },

    prev() {
      const { context, index } = get()
      if (!context) return
      if (engine.positionMs > 3000) {
        engine.seek(0)
        return
      }
      const i = playableIndex(context, index - 1, -1)
      if (i < 0) engine.seek(0)
      else start(context, i)
    },

    seek(ms) {
      engine.seek(ms)
    },

    setVolume(v) {
      const volume = Math.max(0, Math.min(1, v))
      engine.setVolume(volume)
      if (get().muted && volume > 0) {
        engine.setMuted(false)
        set({ muted: false })
      }
      set({ volume })
      if (volumeSaveTimer) clearTimeout(volumeSaveTimer)
      volumeSaveTimer = setTimeout(() => void useSettings.getState().update({ playback: { volume, muted: get().muted } }), 400)
    },

    toggleMute() {
      const muted = !get().muted
      engine.setMuted(muted)
      set({ muted })
      void useSettings.getState().update({ playback: { muted } })
    }
  }
})

/** Connect engine events to the store and restore volume from settings. */
export function initPlayer(): () => void {
  const offs = [
    engine.on('play', () => usePlayer.setState({ isPlaying: true, isLoading: false })),
    engine.on('pause', () => usePlayer.setState({ isPlaying: false })),
    engine.on('loading', (v) => usePlayer.setState({ isLoading: !!v })),
    engine.on('duration', (ms) => {
      if (typeof ms === 'number' && ms > 0) usePlayer.setState({ durationMs: ms })
    }),
    engine.on('ended', () => usePlayer.getState().next()),
    engine.on('error', (msg) => {
      console.warn('[player] error', msg)
      usePlayer.setState({ error: String(msg), isPlaying: false })
      // skip broken files instead of stalling
      setTimeout(() => usePlayer.getState().next(), 400)
    })
  ]
  const s = useSettings.getState().settings
  if (s) {
    usePlayer.setState({ volume: s.playback.volume, muted: s.playback.muted })
    engine.setVolume(s.playback.volume)
    engine.setMuted(s.playback.muted)
  }
  return () => offs.forEach((off) => off())
}

/** Debug/test hook (read-only snapshot). */
declare global {
  interface Window {
    __resonanceDebug?: { player: () => Record<string, unknown> }
  }
}
window.__resonanceDebug = {
  player: () => {
    const s = usePlayer.getState()
    return {
      currentId: s.currentId,
      isPlaying: s.isPlaying,
      positionMs: engine.positionMs,
      durationMs: engine.durationMs,
      contextLength: s.context?.trackIds.length ?? 0,
      index: s.index,
      error: s.error
    }
  }
}
