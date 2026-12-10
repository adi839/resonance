import { useEffect } from 'react'
import { create } from 'zustand'
import type { LyricsResult } from '@shared/types'
import { usePlayer } from './player'
import { useSettings } from './settings'
import { useUi } from './ui'

export type LyricsEntry = { status: 'loading'; data?: LyricsResult } | { status: 'ready'; data: LyricsResult } | { status: 'failed' }

interface LyricsState {
  byTrack: Map<number, LyricsEntry>
}

/** Lyrics per track for this session. Main owns the real cache (lyrics table); this just avoids IPC on re-renders. */
export const useLyricsStore = create<LyricsState>(() => ({ byTrack: new Map() }))

const MAX_ENTRIES = 50

function put(trackId: number, entry: LyricsEntry): void {
  useLyricsStore.setState((s) => {
    const byTrack = new Map(s.byTrack)
    byTrack.delete(trackId)
    byTrack.set(trackId, entry)
    // oldest first: drop the least recently loaded
    while (byTrack.size > MAX_ENTRIES) byTrack.delete(byTrack.keys().next().value!)
    return { byTrack }
  })
}

export function loadLyrics(trackId: number, opts: { refetch?: boolean } = {}): Promise<void> {
  const prev = useLyricsStore.getState().byTrack.get(trackId)
  if (prev?.status === 'loading' && !opts.refetch) return Promise.resolve()
  put(trackId, { status: 'loading', data: opts.refetch && prev?.status === 'ready' ? prev.data : undefined })
  const call = opts.refetch ? window.resonance.lyrics.refetch(trackId) : window.resonance.lyrics.get(trackId)
  return call.then(
    (data) => put(trackId, { status: 'ready', data }),
    () => put(trackId, { status: 'failed' })
  )
}

/** Lyrics for a track, fetched when a view that shows them mounts (D128: lookups only while lyrics are on screen). */
export function useLyrics(trackId: number | null): LyricsEntry | undefined {
  const entry = useLyricsStore((s) => (trackId != null ? s.byTrack.get(trackId) : undefined))
  useEffect(() => {
    if (trackId != null && !entry) void loadLyrics(trackId)
  }, [trackId, entry])
  return entry
}

/** Something to read: synced or plain lyrics (an instrumental or a miss has nothing to show beside the cover). */
export function hasLyricsText(entry: LyricsEntry | undefined): boolean {
  const d = entry && entry.status !== 'failed' ? entry.data : undefined
  return !!d && (d.synced || !!d.plain)
}

/** Whether Now Playing shows lyrics beside the cover for this track (fetching them is part of finding out). */
export function useNowPlayingLyricsShown(trackId: number | null): boolean {
  const mode = useUi((s) => s.npLyrics)
  const entry = useLyrics(trackId)
  return trackId != null && (mode === 'on' || (mode === 'auto' && hasLyricsText(entry)))
}

export function toggleNowPlayingLyrics(): void {
  const ui = useUi.getState()
  const id = usePlayer.getState().currentId
  const shown = id != null && (ui.npLyrics === 'on' || (ui.npLyrics === 'auto' && hasLyricsText(useLyricsStore.getState().byTrack.get(id))))
  ui.setNpLyrics(shown ? 'off' : 'on')
}

/* ───────── per-track sync offset: applied at once, saved after a pause ───────── */

const offsetTimers = new Map<number, ReturnType<typeof setTimeout>>()

export function setLyricsOffset(trackId: number, ms: number): void {
  const entry = useLyricsStore.getState().byTrack.get(trackId)
  if (entry?.status !== 'ready') return
  const userOffsetMs = Math.max(-60_000, Math.min(60_000, Math.round(ms)))
  put(trackId, { status: 'ready', data: { ...entry.data, userOffsetMs } })
  clearTimeout(offsetTimers.get(trackId))
  offsetTimers.set(
    trackId,
    setTimeout(() => {
      offsetTimers.delete(trackId)
      void window.resonance.lyrics.setOffset(trackId, userOffsetMs)
    }, 400)
  )
}

/* ───────── when online lyrics are switched on, retry what was missing because they were off ───────── */

let lastOnline: boolean | null = null
useSettings.subscribe((s) => {
  const on = !!s.settings && s.settings.online.enabled && s.settings.online.lyrics
  if (lastOnline === null || on === lastOnline) {
    lastOnline = on
    return
  }
  lastOnline = on
  useLyricsStore.setState((st) => {
    const byTrack = new Map(st.byTrack)
    for (const [id, e] of byTrack) {
      // views showing these tracks reload them (useLyrics refetches a missing entry)
      if (e.status === 'failed' || (e.status === 'ready' && !e.data.synced && !e.data.instrumental)) byTrack.delete(id)
    }
    return { byTrack }
  })
})
