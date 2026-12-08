import { mediaUrl } from '../lib/util'

type EngineEvent = 'play' | 'pause' | 'ended' | 'error' | 'duration' | 'loading'
type Listener = (detail?: unknown) => void

/**
 * Playback engine (M1: single deck). Audio element → Web Audio graph:
 *   <audio> → MediaElementSource → volume Gain → Analyser → destination
 * M2/M7 add the second deck, crossfade, ReplayGain and EQ in front of the volume node.
 */
export class AudioEngine {
  private el: HTMLAudioElement
  private ctx: AudioContext | null = null
  private volumeNode: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private listeners = new Map<EngineEvent, Set<Listener>>()
  private volume = 0.8
  private muted = false
  private currentId: number | null = null

  constructor() {
    this.el = new Audio()
    this.el.crossOrigin = 'anonymous'
    this.el.preload = 'auto'
    this.el.addEventListener('playing', () => this.emit('play'))
    this.el.addEventListener('pause', () => this.emit('pause'))
    this.el.addEventListener('ended', () => this.emit('ended'))
    this.el.addEventListener('loadedmetadata', () => this.emit('duration', this.durationMs))
    this.el.addEventListener('durationchange', () => this.emit('duration', this.durationMs))
    this.el.addEventListener('waiting', () => this.emit('loading', true))
    this.el.addEventListener('canplay', () => this.emit('loading', false))
    this.el.addEventListener('error', () => {
      if (this.el.src) this.emit('error', this.el.error?.message ?? 'Playback error')
    })
  }

  /** Build the Web Audio graph lazily (first playback). */
  private ensureGraph(): void {
    if (this.ctx) return
    const ctx = new AudioContext({ latencyHint: 'playback' })
    const source = ctx.createMediaElementSource(this.el)
    const volume = ctx.createGain()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0.8
    source.connect(volume).connect(analyser).connect(ctx.destination)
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

  get trackId(): number | null {
    return this.currentId
  }
  get positionMs(): number {
    return this.el.currentTime * 1000
  }
  get durationMs(): number {
    return Number.isFinite(this.el.duration) ? this.el.duration * 1000 : 0
  }
  get paused(): boolean {
    return this.el.paused
  }
  get analyserNode(): AnalyserNode | null {
    return this.analyser
  }

  async load(trackId: number, opts: { autoplay: boolean; startMs?: number }): Promise<void> {
    this.ensureGraph()
    this.currentId = trackId
    this.el.src = mediaUrl(trackId)
    if (opts.startMs) {
      const start = opts.startMs / 1000
      this.el.addEventListener('loadedmetadata', () => (this.el.currentTime = start), { once: true })
    }
    if (opts.autoplay) await this.play()
  }

  async play(): Promise<void> {
    this.ensureGraph()
    if (this.ctx?.state === 'suspended') await this.ctx.resume()
    try {
      await this.el.play()
    } catch (e) {
      // AbortError when a new src interrupts play() is expected
      if ((e as DOMException)?.name !== 'AbortError') this.emit('error', String(e))
    }
  }

  pause(): void {
    this.el.pause()
  }

  stop(): void {
    this.el.pause()
    this.el.removeAttribute('src')
    this.el.load()
    this.currentId = null
  }

  seek(ms: number): void {
    if (!Number.isFinite(ms)) return
    const dur = this.durationMs
    this.el.currentTime = Math.max(0, dur ? Math.min(ms, dur - 250) : ms) / 1000
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v))
    this.applyVolume(0.04)
  }

  setMuted(m: boolean): void {
    this.muted = m
    this.applyVolume(0.03)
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
}

export const engine = new AudioEngine()
