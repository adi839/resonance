import { mediaUrl } from '../lib/util'

export type EngineEvent = 'play' | 'pause' | 'ended' | 'error' | 'duration' | 'loading' | 'advance' | 'seeked'
type Listener = (detail?: unknown) => void

/** Next track is loaded this long before the current one ends (ARCHITECTURE §6). */
const PRELOAD_LEAD_S = 20
/** Gapless: the standby deck starts this early, under a short micro-fade, to hide start-up latency. */
const GAPLESS_LEAD_S = 0.035
const MICRO_FADE_S = 0.01
const TICK_MS = 25

interface Deck {
  name: 'A' | 'B'
  el: HTMLAudioElement
  fade: GainNode | null
  trackId: number | null
}

export interface NextTrack {
  trackId: number
  /** false for consecutive tracks of an album played in order (D21: albums are meant to flow) */
  allowCrossfade: boolean
}

/**
 * Playback engine with two decks for gapless playback and crossfade (ARCHITECTURE §6, D20):
 *
 *   <audio A> → MediaElementSource → fadeA ┐
 *                                          ├→ volume(Gain) → analyser → destination
 *   <audio B> → MediaElementSource → fadeB ┘
 *
 * The store tells the engine what comes next (`setNext`). About 20 s before the end the standby deck
 * loads that track; a 25 ms scheduler starts it just before the active deck runs out (or `crossfadeSec`
 * early, with equal-power curves), swaps the decks and emits `advance`. If the standby deck isn't ready
 * in time the active deck simply ends and the store loads the next track itself (`ended`).
 * Events are only emitted for the active deck.
 */
export class AudioEngine {
  private decks: [Deck, Deck]
  private active: Deck
  private ctx: AudioContext | null = null
  private volumeNode: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private listeners = new Map<EngineEvent, Set<Listener>>()
  private volume = 0.8
  private muted = false
  private next: NextTrack | null = null
  private crossfadeSec = 0
  private gapless = true
  private timer: ReturnType<typeof setInterval> | null = null
  /** deck still fading out after a transition */
  private fadingOut: { deck: Deck; until: number } | null = null

  constructor() {
    this.decks = [this.makeDeck('A'), this.makeDeck('B')]
    this.active = this.decks[0]
  }

  private makeDeck(name: 'A' | 'B'): Deck {
    const el = new Audio()
    el.crossOrigin = 'anonymous'
    el.preload = 'auto'
    const deck: Deck = { name, el, fade: null, trackId: null }
    const ifActive = (fn: () => void) => () => {
      if (deck === this.active) fn()
    }
    el.addEventListener('playing', ifActive(() => {
      this.emit('play')
      this.startTimer()
    }))
    el.addEventListener('pause', ifActive(() => {
      this.emit('pause')
      this.stopTimer()
    }))
    el.addEventListener('ended', ifActive(() => {
      this.stopTimer()
      this.emit('ended')
    }))
    el.addEventListener('loadedmetadata', ifActive(() => this.emit('duration', this.durationMs)))
    el.addEventListener('durationchange', ifActive(() => this.emit('duration', this.durationMs)))
    el.addEventListener('waiting', ifActive(() => this.emit('loading', true)))
    el.addEventListener('canplay', ifActive(() => this.emit('loading', false)))
    el.addEventListener('seeked', ifActive(() => this.emit('seeked', this.positionMs)))
    el.addEventListener('error', () => {
      if (!el.getAttribute('src')) return
      if (deck === this.active) this.emit('error', { trackId: deck.trackId, message: el.error?.message ?? 'Playback error' })
      else this.clearDeck(deck) // a broken next track fails later, when it is actually loaded
    })
    return deck
  }

  /** Build the Web Audio graph lazily (first playback). */
  private ensureGraph(): void {
    if (this.ctx) return
    const ctx = new AudioContext({ latencyHint: 'playback' })
    const volume = ctx.createGain()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0.8
    volume.connect(analyser).connect(ctx.destination)
    for (const deck of this.decks) {
      const fade = ctx.createGain()
      fade.gain.value = deck === this.active ? 1 : 0
      ctx.createMediaElementSource(deck.el).connect(fade).connect(volume)
      deck.fade = fade
    }
    this.ctx = ctx
    this.volumeNode = volume
    this.analyser = analyser
    this.applyVolume(0)
  }

  on(event: EngineEvent, fn: Listener): () => void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    set.add(fn)
    return () => set!.delete(fn)
  }

  private emit(event: EngineEvent, detail?: unknown): void {
    this.listeners.get(event)?.forEach((fn) => fn(detail))
  }

  private get standby(): Deck {
    return this.active === this.decks[0] ? this.decks[1] : this.decks[0]
  }

  get trackId(): number | null {
    return this.active.trackId
  }
  get positionMs(): number {
    return this.active.el.currentTime * 1000
  }
  get durationMs(): number {
    const d = this.active.el.duration
    return Number.isFinite(d) ? d * 1000 : 0
  }
  get paused(): boolean {
    return this.active.el.paused
  }
  get analyserNode(): AnalyserNode | null {
    return this.analyser
  }

  configure(opts: { crossfadeSec?: number; gapless?: boolean }): void {
    if (opts.crossfadeSec != null) this.crossfadeSec = Math.max(0, Math.min(12, opts.crossfadeSec))
    if (opts.gapless != null) this.gapless = opts.gapless
  }

  /** What plays after the current track if it ends on its own (null: playback stops). */
  setNext(next: NextTrack | null): void {
    const same = next?.trackId === this.next?.trackId
    this.next = next
    if (!same && this.standby.trackId != null && this.standby !== this.fadingOut?.deck) this.clearDeck(this.standby)
  }

  async load(trackId: number, opts: { autoplay: boolean; startMs?: number }): Promise<void> {
    this.ensureGraph()
    this.finishFade()
    const sb = this.standby
    const reuse = sb.trackId === trackId && !!sb.el.getAttribute('src') && !sb.el.error
    const old = this.active
    if (reuse) {
      this.active = sb
      this.setGain(sb, 1, 0)
      this.setGain(old, 0, 0)
      this.clearDeck(old)
      this.emit('duration', this.durationMs)
    } else {
      if (sb.trackId != null) this.clearDeck(sb)
      old.trackId = trackId
      old.el.src = mediaUrl(trackId)
      this.setGain(old, 1, 0)
    }
    const deck = this.active
    if (opts.startMs) {
      const start = opts.startMs / 1000
      if (deck.el.readyState >= 1) deck.el.currentTime = start
      else deck.el.addEventListener('loadedmetadata', () => (deck.el.currentTime = start), { once: true })
    } else if (reuse && deck.el.currentTime > 0) {
      deck.el.currentTime = 0
    }
    if (opts.autoplay) await this.play()
    else this.emit('pause')
  }

  async play(): Promise<void> {
    this.ensureGraph()
    if (this.ctx?.state === 'suspended') await this.ctx.resume()
    if (!this.active.el.getAttribute('src')) return
    try {
      await this.active.el.play()
    } catch (e) {
      // AbortError when a new src interrupts play() is expected
      if ((e as DOMException)?.name !== 'AbortError') this.emit('error', { trackId: this.active.trackId, message: String(e) })
    }
  }

  pause(): void {
    this.active.el.pause()
    if (this.fadingOut) this.finishFade()
  }

  stop(): void {
    this.finishFade()
    for (const d of this.decks) this.clearDeck(d)
    this.stopTimer()
  }

  seek(ms: number): void {
    if (!Number.isFinite(ms)) return
    this.finishFade()
    const dur = this.durationMs
    this.active.el.currentTime = Math.max(0, dur ? Math.min(ms, dur - 250) : ms) / 1000
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v))
    this.applyVolume(0.04)
  }

  setMuted(m: boolean): void {
    this.muted = m
    this.applyVolume(0.03)
  }

  /* ───────── scheduling ───────── */

  private startTimer(): void {
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS)
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    if (this.fadingOut && this.ctx && this.ctx.currentTime >= this.fadingOut.until) this.finishFade()
    const a = this.active
    if (a.el.paused || !this.next) return
    const dur = a.el.duration
    if (!Number.isFinite(dur) || dur <= 0) return
    const remaining = dur - a.el.currentTime
    const sb = this.standby
    if (remaining <= PRELOAD_LEAD_S && sb.trackId !== this.next.trackId && sb !== this.fadingOut?.deck) {
      sb.trackId = this.next.trackId
      sb.el.src = mediaUrl(this.next.trackId)
      sb.el.load()
      return
    }
    if (sb.trackId !== this.next.trackId || sb.el.readyState < 3) return // not buffered yet: fall back to `ended`
    const xf = this.next.allowCrossfade ? this.crossfadeSec : 0
    if (xf > 0 && dur > xf * 2) {
      if (remaining <= xf) this.transition(Math.max(remaining, 0.05), true)
    } else if (this.gapless && remaining <= GAPLESS_LEAD_S) {
      this.transition(Math.max(remaining, MICRO_FADE_S), false)
    }
  }

  /** Start the standby deck and swap: equal-power crossfade, or a micro-fade for gapless. */
  private transition(seconds: number, equalPower: boolean): void {
    const from = this.active
    const to = this.standby
    if (!this.ctx || !from.fade || !to.fade) return
    const now = this.ctx.currentTime
    if (to.el.currentTime > 0) to.el.currentTime = 0
    if (equalPower) {
      const n = 64
      const out = new Float32Array(n)
      const inn = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const x = i / (n - 1)
        out[i] = Math.cos((x * Math.PI) / 2)
        inn[i] = Math.sin((x * Math.PI) / 2)
      }
      from.fade.gain.cancelScheduledValues(now)
      to.fade.gain.cancelScheduledValues(now)
      from.fade.gain.setValueCurveAtTime(out, now, seconds)
      to.fade.gain.setValueCurveAtTime(inn, now, seconds)
    } else {
      this.setGain(to, 0, 0)
      to.fade.gain.linearRampToValueAtTime(1, now + MICRO_FADE_S)
      this.setGain(from, from.fade.gain.value, 0)
      from.fade.gain.linearRampToValueAtTime(0, now + seconds)
    }
    this.active = to
    this.next = null
    this.fadingOut = { deck: from, until: now + seconds + 0.05 }
    void to.el.play().catch((e: DOMException) => {
      if (e?.name !== 'AbortError') this.emit('error', { trackId: to.trackId, message: String(e) })
    })
    this.emit('advance', to.trackId)
    this.emit('duration', this.durationMs)
  }

  private finishFade(): void {
    if (!this.fadingOut) return
    const { deck } = this.fadingOut
    this.fadingOut = null
    if (deck !== this.active) {
      this.clearDeck(deck)
      this.setGain(this.active, 1, 0)
    }
  }

  private clearDeck(deck: Deck): void {
    deck.trackId = null
    deck.el.pause()
    if (deck.el.getAttribute('src')) {
      deck.el.removeAttribute('src')
      deck.el.load()
    }
    if (deck !== this.active) this.setGain(deck, 0, 0)
  }

  private setGain(deck: Deck, value: number, ramp: number): void {
    if (!this.ctx || !deck.fade) return
    const g = deck.fade.gain
    const now = this.ctx.currentTime
    g.cancelScheduledValues(now)
    if (ramp > 0) {
      g.setValueAtTime(g.value, now)
      g.linearRampToValueAtTime(value, now + ramp)
    } else {
      g.setValueAtTime(value, now)
    }
  }

  /** Cubic perceptual curve, ramped to avoid zipper noise/clicks. */
  private applyVolume(ramp: number): void {
    const target = this.muted ? 0 : this.volume ** 3
    if (!this.ctx || !this.volumeNode) return
    const g = this.volumeNode.gain
    const now = this.ctx.currentTime
    g.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    g.linearRampToValueAtTime(target, now + ramp)
  }

  /** Debug/test: which deck is active and what the standby holds. */
  debug(): Record<string, unknown> {
    return {
      active: this.active.name,
      activeTrack: this.active.trackId,
      standbyTrack: this.standby.trackId,
      standbyReady: this.standby.el.readyState,
      next: this.next?.trackId ?? null,
      fading: !!this.fadingOut
    }
  }
}

export const engine = new AudioEngine()
