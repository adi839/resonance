import { create } from 'zustand'
import { emptyQueue, peekNext, reduce, type QueueAction, type QueueEnv, type QueueItem, type QueueState, type RepeatMode } from '@shared/core/queue'
import type { PlayContext, TrackRow } from '@shared/types'
import type { EndReason } from '@shared/core/playClassifier'
import { normalizationGainDb } from '@shared/core/audioDsp'
import type { OutputDevice } from '@shared/core/audioOutputs'
import { engine } from '../audio/engine'
import { listOutputDevices, overrideOutputDevices } from '../audio/outputDevices'
import { endReasonFor, initPlayTracker, playTracker } from '../audio/playTracker'
import { useButtons } from './buttons'
import { useLibrary } from './library'
import { useSettings } from './settings'

/**
 * Player store: the pure queue core (shared/core/queue.ts) plus the audio engine.
 * Every queue change goes through `apply`, which then (1) tells the engine what to load when the
 * current track changed or must restart, and (2) re-arms the engine's next track for gapless playback.
 */

/** How the engine should react to a queue transition. */
type SyncMode = 'user' | 'auto' | 'restore'

export interface PlayerState {
  queue: QueueState
  /** mirror of queue.context (what the play buttons compare against) */
  context: QueueState['context']
  currentId: number | null
  isPlaying: boolean
  isLoading: boolean
  durationMs: number
  volume: number
  muted: boolean
  error: string | null
  /** tracks that failed to decode during this session (skipped from now on) */
  unplayable: ReadonlySet<number>

  /** play a context; with `startIndex` that track plays first (also when shuffled) */
  playContext(ctx: PlayContext, startIndex?: number, opts?: { shuffle?: boolean }): void
  playTrackIn(ctx: PlayContext, trackId: number): void
  /** play this track right away; the current one goes to history */
  playNow(trackId: number): void
  toggle(): void
  play(): void
  pause(): void
  stop(): void
  next(): void
  prev(): void
  seek(ms: number): void
  seekBy(deltaMs: number): void
  setVolume(v: number): void
  toggleMute(): void
  /** off → shuffle → Smart Shuffle (when offered in Settings) → off */
  toggleShuffle(): void
  setSmart(on: boolean): void
  addSmart(trackIds: number[]): void
  removeSmart(uids: number[]): void
  jumpToSmart(uid: number): void
  appendAutoplay(trackIds: number[]): void
  cycleRepeat(): void
  setRepeat(mode: RepeatMode): void
  playNext(trackIds: number[]): void
  addToQueue(trackIds: number[]): void
  jumpToContext(position: number): void
  jumpToPriority(uid: number): void
  reorderPriority(uids: number[]): void
  removePriority(uids: number[]): void
  removeUpcoming(positions: number[]): void
  clearQueue(): void
}

export function trackOf(id: number | null | undefined): TrackRow | undefined {
  return id == null ? undefined : useLibrary.getState().trackById.get(id)
}

const randomSeed = (): number => (Math.random() * 0x1_0000_0000) >>> 0

let volumeSaveTimer: ReturnType<typeof setTimeout> | null = null
/** whether playback should be running (true between a play request and a pause) */
let wantPlay = false

/* ───────── queue ↔ engine plumbing (module level so engine events can use it too) ───────── */

/** Queue environment: artist/album keys for shuffling and what can be played, from the in-memory library. */
function env(q: QueueState): QueueEnv {
  const lib = useLibrary.getState().trackById
  const bad = usePlayer.getState().unplayable
  let recent: Set<number> | null = null
  return {
    artistOf: (id) => {
      const t = lib.get(id)
      return t ? (t.artistIds[0] != null ? `a${t.artistIds[0]}` : `n${t.artist.toLowerCase()}`) : '?'
    },
    albumOf: (id) => {
      const t = lib.get(id)
      return t?.albumId != null ? `al${t.albumId}` : `t${id}`
    },
    playable: (id) => {
      const t = lib.get(id)
      return !!t && t.playable && !bad.has(id)
    },
    isRecent: (id) => {
      recent ??= new Set(q.history.slice(-50).map((h) => h.trackId))
      return recent.has(id)
    }
  }
}

/** D21: never crossfade consecutive tracks of an album played in order. */
function isAlbumFlow(q: QueueState, a: QueueItem | null, b: QueueItem): boolean {
  if (!a || a.origin !== 'context' || b.origin !== 'context' || q.shuffle || a.index == null || b.index == null) return false
  if (b.index !== a.index + 1) return false
  const ta = trackOf(a.trackId)
  const tb = trackOf(b.trackId)
  return !!ta && !!tb && ta.albumId != null && ta.albumId === tb.albumId
}

/* ───────── loudness normalisation (D158) ───────── */

/** Analysed loudness (RMS dBFS) of songs without ReplayGain tags, fetched on demand from main. */
const loudness = new Map<number, number | null>()
const loudnessWanted = new Set<number>()
let loudnessTimer: ReturnType<typeof setTimeout> | null = null

function requestLoudness(trackId: number): void {
  if (loudness.has(trackId) || loudnessWanted.has(trackId)) return
  loudnessWanted.add(trackId)
  loudnessTimer ??= setTimeout(() => {
    loudnessTimer = null
    const ids = [...loudnessWanted].slice(0, 50)
    ids.forEach((id) => loudnessWanted.delete(id))
    void window.resonance.features
      .loudness(ids)
      .then((rows) => {
        const got = new Map(rows)
        for (const id of ids) loudness.set(id, got.get(id) ?? null)
        refreshGains()
      })
      .catch(() => ids.forEach((id) => loudness.set(id, null)))
  }, 30)
}

/** The normalisation gain (dB) for a queue item: album gain when its album plays in order (auto). */
function gainFor(q: QueueState, item: QueueItem): number {
  const playback = useSettings.getState().settings?.playback
  const t = trackOf(item.trackId)
  if (!playback || !t || playback.normalization === 'off') return 0
  if (t.rgTrackGain == null && t.rgAlbumGain == null) requestLoudness(t.id)
  return normalizationGainDb({
    mode: playback.normalization,
    albumFlow: item.origin === 'context' && !q.shuffle && q.context?.type === 'album',
    rgTrackGain: t.rgTrackGain,
    rgTrackPeak: t.rgTrackPeak,
    rgAlbumGain: t.rgAlbumGain,
    rgAlbumPeak: t.rgAlbumPeak,
    loudnessDb: loudness.get(t.id) ?? null
  })
}

/** Re-apply gains to the playing and the armed song (settings changed, loudness arrived). */
function refreshGains(): void {
  const q = usePlayer.getState().queue
  if (!q.current) return
  engine.setTrackGain(q.current.trackId, gainFor(q, q.current))
  const peek = !q.ended ? peekNext(q, env(q)) : null
  if (peek) engine.setTrackGain(peek.trackId, gainFor(q, peek))
}

const gainOf = (trackId: number): number => {
  const q = usePlayer.getState().queue
  return q.current?.trackId === trackId ? gainFor(q, q.current) : 0
}

/** Tell the engine what follows the current track, so it can pre-load it for gapless playback. */
function armNext(): void {
  const q = usePlayer.getState().queue
  const peek = q.current && !q.ended ? peekNext(q, env(q)) : null
  engine.setNext(peek ? { trackId: peek.trackId, allowCrossfade: !isAlbumFlow(q, q.current, peek), gainDb: gainFor(q, peek) } : null)
}

function syncEngine(before: QueueState, after: QueueState, mode: SyncMode): void {
  const cur = after.current
  if (!cur) {
    wantPlay = false
    engine.stop()
    return
  }
  if (after.playId === before.playId) return
  const autoplay = !after.ended && mode !== 'restore'
  wantPlay = autoplay
  if (before.current?.uid === cur.uid && engine.trackId === cur.trackId) {
    engine.seek(0) // restart (prev after 3 s, repeat one)
    if (autoplay && engine.paused) void engine.play()
    return
  }
  void engine.load(cur.trackId, { autoplay, gainDb: gainFor(after, cur) })
}

/**
 * Run a queue action. `mode` null = the engine is already where it should be (e.g. after a gapless advance).
 * `reason` = why the current play ends if the track changes (default: from the action).
 */
function apply(action: QueueAction, mode: SyncMode | null, reason?: EndReason): QueueState {
  const before = usePlayer.getState().queue
  const after = reduce(before, action, env(before))
  if (after === before) return before
  const cur = after.current
  const changedTrack = cur?.trackId !== before.current?.trackId || after.playId !== before.playId
  usePlayer.setState({
    queue: after,
    context: after.context,
    currentId: cur?.trackId ?? null,
    ...(changedTrack ? { durationMs: trackOf(cur?.trackId)?.durationMs ?? 0, error: null } : {})
  })
  if (changedTrack) playTracker.transition(after, reason ?? endReasonFor(action))
  if (mode) syncEngine(before, after, mode)
  if (changedTrack) playTracker.afterSync()
  armNext()
  return after
}

export const usePlayer = create<PlayerState>((set, get) => {
  return {
    queue: emptyQueue(randomSeed()),
    context: null,
    currentId: null,
    isPlaying: false,
    isLoading: false,
    durationMs: 0,
    volume: 0.8,
    muted: false,
    error: null,
    unplayable: new Set(),

    playContext(ctx, startIndex, opts) {
      const q = apply({ type: 'playContext', context: ctx, startIndex, seed: randomSeed(), shuffle: opts?.shuffle }, 'user')
      if (!q.current) set({ error: 'unplayable' })
    },

    playTrackIn(ctx, trackId) {
      get().playContext(ctx, Math.max(0, ctx.trackIds.indexOf(trackId)))
    },

    playNow(trackId) {
      apply({ type: 'playNext', trackIds: [trackId] }, null)
      apply({ type: 'next', auto: false }, 'user', 'select')
    },

    toggle() {
      if (engine.paused) get().play()
      else get().pause()
    },

    play() {
      const { currentId } = get()
      if (currentId == null) return
      wantPlay = true
      if (engine.trackId !== currentId) void engine.load(currentId, { autoplay: true, gainDb: gainOf(currentId) })
      else void engine.play()
    },

    pause() {
      wantPlay = false
      engine.pause()
    },

    stop() {
      playTracker.end('stop')
      wantPlay = false
      engine.pause()
      engine.seek(0)
    },

    next() {
      if (get().queue.current) apply({ type: 'next', auto: false }, 'user')
    },

    prev() {
      if (get().queue.current) apply({ type: 'prev', positionMs: engine.positionMs }, 'user')
    },

    seek(ms) {
      playTracker.beforeSeek()
      engine.seek(ms)
      playTracker.afterSeek()
    },

    seekBy(deltaMs) {
      if (get().currentId == null) return
      get().seek(Math.max(0, engine.positionMs + deltaMs))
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
    },

    toggleShuffle() {
      const q = get().queue
      const offerSmart = useSettings.getState().settings?.smartShuffle !== false && q.context?.type !== 'radio'
      if (!q.shuffle) apply({ type: 'setShuffle', on: true, seed: randomSeed() }, null)
      else if (!q.smart && offerSmart) apply({ type: 'setSmart', on: true }, null)
      else apply({ type: 'setShuffle', on: false }, null)
    },

    setSmart(on) {
      apply({ type: 'setSmart', on, seed: randomSeed() }, null)
    },

    addSmart(trackIds) {
      apply({ type: 'addSmart', trackIds }, null)
    },

    removeSmart(uids) {
      apply({ type: 'removeSmart', uids }, null)
    },

    jumpToSmart(uid) {
      apply({ type: 'jumpToSmart', uid }, 'user')
    },

    appendAutoplay(trackIds) {
      apply({ type: 'appendAutoplay', trackIds }, null)
    },

    cycleRepeat() {
      const order: RepeatMode[] = ['off', 'all', 'one']
      const cur = get().queue.repeat
      get().setRepeat(order[(order.indexOf(cur) + 1) % order.length])
    },

    setRepeat(mode) {
      apply({ type: 'setRepeat', mode }, null)
    },

    playNext(ids) {
      const trackIds = ids.filter(Number.isInteger)
      if (!trackIds.length) return
      if (!get().queue.current) {
        // nothing playing: start the selection as its own context
        get().playContext({ type: 'queue', id: `q${Date.now()}`, name: 'Queue', trackIds })
        return
      }
      apply({ type: 'playNext', trackIds }, null)
    },

    addToQueue(ids) {
      const trackIds = ids.filter(Number.isInteger)
      if (!trackIds.length) return
      if (!get().queue.current) {
        get().playContext({ type: 'queue', id: `q${Date.now()}`, name: 'Queue', trackIds })
        return
      }
      apply({ type: 'addToQueue', trackIds }, null)
    },

    jumpToContext(position) {
      apply({ type: 'jumpToContext', position }, 'user')
    },

    jumpToPriority(uid) {
      apply({ type: 'jumpToPriority', uid }, 'user')
    },

    reorderPriority(uids) {
      apply({ type: 'reorderPriority', uids }, null)
    },

    removePriority(uids) {
      apply({ type: 'removePriority', uids }, null)
    },

    removeUpcoming(positions) {
      apply({ type: 'removeUpcoming', positions }, null)
    },

    clearQueue() {
      apply({ type: 'clearPriority' }, null)
    }
  }
})

/* ───────── restore and engine events ───────── */

/** Replace the whole queue with a saved one. Loads the current track paused at `positionMs`. */
export function restoreQueue(saved: QueueState, positionMs: number, savedTrackId: number | null): void {
  let q: QueueState = { ...saved, ended: false }
  const e = env(q)
  if (q.current && !e.playable(q.current.trackId)) {
    // the file is gone: move on to whatever would have played next, without starting playback
    q = reduce(q, { type: 'next', auto: true }, e)
    positionMs = 0
  }
  const cur = q.current
  usePlayer.setState({ queue: q, context: q.context, currentId: cur?.trackId ?? null, durationMs: trackOf(cur?.trackId)?.durationMs ?? 0 })
  playTracker.transition(q, 'stop')
  if (cur && !q.ended) {
    wantPlay = false
    const start = savedTrackId === cur.trackId ? positionMs : 0
    void engine.load(cur.trackId, { autoplay: false, startMs: start > 1000 ? start : undefined, gainDb: gainFor(q, cur) })
  }
  armNext()
}

/** Edit tags rewrote these songs' files: playback carries on from the new files (D180). */
export function reloadEdited(trackIds: number[]): void {
  engine.refresh(trackIds)
  armNext()
}

/** Connect engine events to the store; apply volume and engine settings. */
export function initPlayer(): () => void {
  const store = usePlayer
  const offs = [
    initPlayTracker(),
    engine.on('play', () => store.setState({ isPlaying: true, isLoading: false })),
    engine.on('pause', () => store.setState({ isPlaying: false })),
    engine.on('loading', (v) => store.setState({ isLoading: !!v })),
    engine.on('duration', (ms) => {
      if (typeof ms === 'number' && ms > 0) store.setState({ durationMs: ms })
    }),
    // the track ran out without a gapless hand-over: advance and load
    engine.on('ended', () => apply({ type: 'next', auto: true }, 'auto')),
    // gapless/crossfade hand-over: the engine already plays the armed track
    engine.on('advance', (trackId) => {
      const q = apply({ type: 'next', auto: true }, null)
      if (q.current && !q.ended && q.current.trackId !== trackId) void engine.load(q.current.trackId, { autoplay: true, gainDb: gainFor(q, q.current) })
    }),
    engine.on('error', (detail) => {
      const { trackId, message } = (detail ?? {}) as { trackId?: number | null; message?: string }
      console.warn('[player] playback error', trackId, message)
      if (trackId != null) {
        const unplayable = new Set(store.getState().unplayable)
        unplayable.add(trackId)
        store.setState({ unplayable })
      }
      store.setState({ error: String(message ?? 'error'), isPlaying: false })
      // skip broken files instead of stalling (keeping the paused/playing intent)
      const keepPlaying = wantPlay
      setTimeout(() => {
        if (store.getState().currentId === trackId) apply({ type: 'next', auto: true }, keepPlaying ? 'auto' : 'restore')
      }, 300)
    })
  ]

  const applySettings = (): void => {
    const s = useSettings.getState().settings
    if (!s) return
    engine.configure({ crossfadeSec: s.playback.crossfadeSec, gapless: s.playback.gapless })
    engine.setEq({ enabled: s.playback.eqEnabled, bands: s.playback.eqBands, preampDb: s.playback.preampDb })
    engine.setOutputs(s.playback.outputs)
    refreshGains()
  }
  const s = useSettings.getState().settings
  if (s) {
    store.setState({ volume: s.playback.volume, muted: s.playback.muted })
    engine.setVolume(s.playback.volume)
    engine.setMuted(s.playback.muted)
  }
  applySettings()
  offs.push(useSettings.subscribe(applySettings))
  // library reloads can change what is playable: re-arm the gapless next track
  offs.push(useLibrary.subscribe((st, prev) => st.trackById !== prev.trackById && armNext()))
  return () => offs.forEach((off) => off())
}

/** Debug/test hook (read-only snapshot). */
declare global {
  interface Window {
    __resonanceDebug?: {
      player: () => Record<string, unknown>
      store: typeof usePlayer
      media: () => Record<string, unknown>
      tracker: () => Record<string, unknown>
      /** test hook: pretend the system offers these audio outputs (null: the real ones), and read where the sound goes */
      outputs: { pretend: (list: OutputDevice[] | null) => void; devices: () => Promise<OutputDevice[]> }
      /** the last button press (headphones, media key, tray), as Settings shows it */
      button: () => Record<string, unknown> | null
    }
  }
}
window.__resonanceDebug = {
  player: () => {
    const s = usePlayer.getState()
    const q = s.queue
    return {
      currentId: s.currentId,
      isPlaying: s.isPlaying,
      positionMs: engine.positionMs,
      durationMs: engine.durationMs,
      contextLength: q.context?.trackIds.length ?? 0,
      cursor: q.cursor,
      order: q.order,
      priority: q.priority.map((x) => x.trackId),
      history: q.history.map((x) => x.trackId),
      shuffle: q.shuffle,
      smart: q.smart,
      smartQ: q.smartQ.map((e) => ({ after: e.after, trackId: e.item.trackId })),
      autoplay: q.autoplay.map((x) => x.trackId),
      origin: q.current?.origin ?? null,
      contextType: q.context?.type ?? null,
      repeat: q.repeat,
      ended: q.ended,
      error: s.error,
      engine: engine.debug()
    }
  },
  // tests drive setups the UI can't reach directly (e.g. queueing an unplayable file)
  store: usePlayer,
  tracker: () => playTracker.debug(),
  media: () => {
    const m = navigator.mediaSession
    const art = m.metadata?.artwork?.[0]?.src ?? null
    return { title: m.metadata?.title ?? null, artist: m.metadata?.artist ?? null, state: m.playbackState, artwork: art ? art.slice(0, 22) : null }
  },
  outputs: {
    pretend: (list) => {
      overrideOutputDevices(list)
      // the system announces a change of devices; the engine and Settings look again
      navigator.mediaDevices?.dispatchEvent(new Event('devicechange'))
    },
    devices: () => listOutputDevices()
  },
  button: () => (useButtons.getState().last ? { ...useButtons.getState().last } : null)
}
