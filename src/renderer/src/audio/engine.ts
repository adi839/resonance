import { cleanBands, dbToGain, EQ_FREQUENCIES, EQ_Q, eqPreampDb } from '@shared/core/audioDsp'
import { cleanOutputs, clockOrder, MAX_DELAY_MS, resolveOutputs, type ActiveOutput, type OutputChoice, type OutputDevice } from '@shared/core/audioOutputs'
import { mediaUrl } from '../lib/util'
import { listOutputDevices, onOutputDevicesChange } from './outputDevices'

export type EngineEvent = 'play' | 'pause' | 'ended' | 'error' | 'duration' | 'loading' | 'advance' | 'seeked' | 'outputs'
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
  /** loudness normalisation for the song on this deck (D158) */
  norm: GainNode | null
  normDb: number
  fade: GainNode | null
  trackId: number | null
}

export interface NextTrack {
  trackId: number
  /** false for consecutive tracks of an album played in order (D21: albums are meant to flow) */
  allowCrossfade: boolean
  /** normalisation gain for that song (dB) */
  gainDb?: number
}

export interface EqConfig {
  enabled: boolean
  bands: number[]
  preampDb: number
}

/**
 * Where the sound goes (D228): 'default' = the system's default device, 'single' = the one device picked,
 * 'multi' = every device picked at once. The lists hold the ids of the saved choices.
 */
export interface OutputState {
  mode: 'default' | 'single' | 'multi'
  /** the devices the sound goes to */
  playing: string[]
  /** picked, not connected now */
  missing: string[]
  /** picked, but the system refused to open them */
  failed: string[]
  /** picked, but the same hardware as an earlier one */
  merged: string[]
}

/** One device the sound is sent to in 'multi' mode: a delay, then a stream an <audio> plays on that device. */
interface OutputTap {
  choiceId: string
  deviceId: string
  delay: DelayNode
  dest: MediaStreamAudioDestinationNode
  el: HTMLAudioElement
  /** let go: its events no longer start it again */
  closed: boolean
  /** which opening of a stream this is (a test tells a stream that stayed from one opened again) */
  uid: number
}

/** setSinkId is new in the DOM typings of some TypeScript versions: reached through this. */
type WithSink = { setSinkId?: (id: string) => Promise<void>; sinkId?: string }

/**
 * Playback engine with two decks for gapless playback and crossfade (ARCHITECTURE §6, D20):
 *
 *   <audio A> → MediaElementSource → normA → fadeA ┐
 *                                                  ├→ preamp → EQ (10 biquads) → volume → analyser → out
 *   <audio B> → MediaElementSource → normB → fadeB ┘
 *
 * norm = per-song loudness normalisation (ReplayGain or analysed loudness, D158); preamp + EQ = D157.
 * `out` is the analyser: it goes to the context's own device (the system default, or the one device picked), or,
 * with several devices picked, to one of them through a delay and to every other through a tap: out → delay →
 * MediaStream → <audio> on that device (D228).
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
  private preampNode: GainNode | null = null
  private eqNodes: BiquadFilterNode[] = []
  private eq: EqConfig = { enabled: false, bands: new Array(EQ_FREQUENCIES.length).fill(0), preampDb: 0 }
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
  /** per-song URL version, bumped when Edit tags rewrote the file (D180) */
  private versions = new Map<number, number>()
  /** the devices picked in Settings (D228) and what they came to */
  private outputChoices: OutputChoice[] = []
  private outputKey = ''
  private outputRun = 0
  private outputTaps: OutputTap[] = []
  /** with several devices, the one that has the context's own output (the clock the others follow) */
  private primary: { choiceId: string; deviceId: string; delay: DelayNode } | null = null
  private toDestination = false
  private tapSeq = 0
  private sinkNow = ''
  private outputState: OutputState = { mode: 'default', playing: [], missing: [], failed: [], merged: [] }
  private deviceTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.decks = [this.makeDeck('A'), this.makeDeck('B')]
    this.active = this.decks[0]
    // a device plugged in or removed: the picked ones that are there play, the others come back when they are
    // (Bluetooth devices announce changes in bursts, so one look after a second)
    onOutputDevicesChange(() => this.scheduleOutputs(1000))
  }

  private makeDeck(name: 'A' | 'B'): Deck {
    const el = new Audio()
    el.crossOrigin = 'anonymous'
    el.preload = 'auto'
    const deck: Deck = { name, el, norm: null, normDb: 0, fade: null, trackId: null }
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
    const preamp = ctx.createGain()
    const eqNodes = EQ_FREQUENCIES.map((f, i) => {
      const b = ctx.createBiquadFilter()
      b.type = i === 0 ? 'lowshelf' : i === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking'
      b.frequency.value = f
      if (b.type === 'peaking') b.Q.value = EQ_Q
      b.gain.value = 0
      return b
    })
    let tail: AudioNode = preamp
    for (const b of eqNodes) tail = tail.connect(b)
    tail.connect(volume).connect(analyser).connect(ctx.destination)
    this.toDestination = true
    // the system may stop the context when a device changes: carry on if the music is playing
    ctx.addEventListener('statechange', () => {
      if (ctx.state !== 'running' && !this.active.el.paused) void ctx.resume().catch(() => {})
    })
    for (const deck of this.decks) {
      const norm = ctx.createGain()
      norm.gain.value = dbToGain(deck.normDb)
      const fade = ctx.createGain()
      fade.gain.value = deck === this.active ? 1 : 0
      ctx.createMediaElementSource(deck.el).connect(norm).connect(fade).connect(preamp)
      deck.norm = norm
      deck.fade = fade
    }
    this.ctx = ctx
    this.volumeNode = volume
    this.preampNode = preamp
    this.eqNodes = eqNodes
    this.analyser = analyser
    this.applyVolume(0)
    this.applyEq(0)
    void this.applyOutputs()
  }

  /* ───────── output devices (D228) ───────── */

  /** The devices ticked in Settings. Nothing ticked: the system default. */
  setOutputs(choices: unknown): void {
    const next = cleanOutputs(choices)
    const key = JSON.stringify(next)
    if (key === this.outputKey) return
    this.outputKey = key
    this.outputChoices = next
    void this.applyOutputs()
  }

  /** Where the sound goes now, and which picked devices are missing or refused. */
  outputsNow(): OutputState {
    const o = this.outputState
    return { ...o, playing: [...o.playing], missing: [...o.missing], failed: [...o.failed], merged: [...o.merged] }
  }

  /** Look at the devices again soon (a device came or went, or a stream stopped); one look for a burst of changes. */
  private scheduleOutputs(ms: number): void {
    if (this.deviceTimer) clearTimeout(this.deviceTimer)
    this.deviceTimer = setTimeout(() => void this.applyOutputs(), ms)
  }

  private async setContextSink(id: string): Promise<boolean> {
    const c = this.ctx as unknown as WithSink | null
    if (!c?.setSinkId) return id === ''
    if (this.sinkNow === id) return true
    try {
      await c.setSinkId(id)
      this.sinkNow = id
      return true
    } catch {
      return false
    }
  }

  private closeTap(t: OutputTap): void {
    t.closed = true
    try {
      this.analyser?.disconnect(t.delay)
    } catch {
      /* not connected */
    }
    t.delay.disconnect()
    t.dest.disconnect()
    t.el.pause()
    t.el.srcObject = null
  }

  private closeTaps(): void {
    for (const t of this.outputTaps) this.closeTap(t)
    this.outputTaps = []
  }

  /** The device that has the context's own output, when there are several: out → delay → destination. */
  private dropPrimary(): void {
    if (!this.primary) return
    try {
      this.analyser?.disconnect(this.primary.delay)
    } catch {
      /* not connected */
    }
    this.primary.delay.disconnect()
    this.primary = null
  }

  /**
   * A stream that stopped (a Bluetooth device slept, or Windows moved the device): start it again, on its
   * device; if that fails the tap is let go and the devices are looked at again (it is marked, not retried in a loop).
   */
  private async healTap(tap: OutputTap): Promise<void> {
    await new Promise((r) => setTimeout(r, 400))
    if (tap.closed || (!tap.el.paused && !tap.el.error)) return
    try {
      await (tap.el as unknown as WithSink).setSinkId?.(tap.deviceId)
      await tap.el.play()
    } catch {
      if (tap.closed) return
      this.closeTap(tap)
      this.outputTaps = this.outputTaps.filter((t) => t !== tap)
      this.scheduleOutputs(1500)
    }
  }

  /** One device of several: out → delay → MediaStream → an <audio> whose sound goes to that device. null if it won't open. */
  private async openTap(ctx: AudioContext, out: AudioNode, a: ActiveOutput): Promise<OutputTap | null> {
    const delay = ctx.createDelay(MAX_DELAY_MS / 1000)
    delay.delayTime.value = a.delayMs / 1000
    const dest = ctx.createMediaStreamDestination()
    const el = new Audio()
    el.srcObject = dest.stream
    const tap: OutputTap = { choiceId: a.choiceId, deviceId: a.deviceId, delay, dest, el, closed: false, uid: ++this.tapSeq }
    for (const ev of ['error', 'ended', 'pause'] as const) el.addEventListener(ev, () => void this.healTap(tap))
    try {
      await (el as unknown as WithSink).setSinkId?.(a.deviceId)
      out.connect(delay).connect(dest)
      await el.play()
      return tap
    } catch {
      this.closeTap(tap)
      return null
    }
  }

  /**
   * Bring the sound to the devices picked (D228). One or none: the context's own output, to that device or the
   * system default. Several: the context's own output goes to one of them (`clockOrder`) and every other device
   * gets a stream (a tap). Nothing is rebuilt that doesn't have to be: a device that stays keeps playing without
   * a gap while another comes or goes, new devices open together (a Bluetooth one can take a second or two), and a
   * delay alone changes in place.
   */
  private async applyOutputs(): Promise<void> {
    const run = ++this.outputRun
    let devices: OutputDevice[] = []
    if (this.outputChoices.length) {
      try {
        devices = await listOutputDevices()
      } catch {
        devices = []
      }
      if (run !== this.outputRun) return
    }
    const { active, missing, merged } = resolveOutputs(this.outputChoices, devices)
    const plan: OutputState['mode'] = active.length >= 2 ? 'multi' : active.length === 1 ? 'single' : 'default'
    const publish = (mode: OutputState['mode'], playing: string[], failed: string[]): void => {
      this.outputState = { mode, playing, missing, failed, merged }
      this.emit('outputs')
    }
    publish(plan, active.map((a) => a.choiceId), [])
    const ctx = this.ctx
    const out = this.analyser
    if (!ctx || !out) return // the graph is built at the first play, which comes back here
    const stale = (): boolean => run !== this.outputRun
    const failed: string[] = []

    /** The context's own output alone, to this device (null: the system default). */
    const alone = async (a: ActiveOutput | null): Promise<void> => {
      this.closeTaps()
      this.dropPrimary()
      if (!this.toDestination) {
        out.connect(ctx.destination)
        this.toDestination = true
      }
      let played = a
      if (!(await this.setContextSink(a?.deviceId ?? ''))) {
        if (a) failed.push(a.choiceId)
        played = null
        await this.setContextSink('')
      }
      if (stale()) return
      publish(played ? 'single' : 'default', played ? [played.choiceId] : [], failed)
    }

    if (plan !== 'multi') return alone(active[0] ?? null)

    // several: the context's own output goes to the first device in `clockOrder` that opens
    let primary: ActiveOutput | null = null
    for (const cand of clockOrder(active, this.primary?.deviceId ?? null)) {
      if (this.primary?.deviceId === cand.deviceId && this.sinkNow === cand.deviceId) {
        primary = cand
        break
      }
      const ok = await this.setContextSink(cand.deviceId)
      if (stale()) return
      if (ok) {
        primary = cand
        break
      }
      failed.push(cand.choiceId)
    }
    if (!primary) return alone(null)
    const clock = primary
    // the others: keep the streams that are still wanted, close the rest, open the new ones together
    const want = active.filter((a) => a.deviceId !== clock.deviceId && !failed.includes(a.choiceId))
    const keep = this.outputTaps.filter((t) => !t.closed && want.some((w) => w.deviceId === t.deviceId))
    for (const t of this.outputTaps) if (!keep.includes(t)) this.closeTap(t)
    this.outputTaps = keep
    const fresh = want.filter((w) => !keep.some((t) => t.deviceId === w.deviceId))
    const opened = await Promise.all(fresh.map((w) => this.openTap(ctx, out, w)))
    if (stale()) {
      for (const t of opened) if (t) this.closeTap(t)
      return
    }
    fresh.forEach((w, i) => {
      if (!opened[i]) failed.push(w.choiceId)
    })
    this.outputTaps = [...keep, ...opened.filter((t): t is OutputTap => !!t)]
    if (this.outputTaps.length === 0) return alone(clock) // nothing else opened: the clock device plays alone
    // the delays, and the clock device's own: out → delay → destination
    for (const t of this.outputTaps) {
      const w = active.find((a) => a.choiceId === t.choiceId)
      if (w) t.delay.delayTime.setTargetAtTime(w.delayMs / 1000, ctx.currentTime, 0.02)
    }
    if (!this.primary) {
      const delay = ctx.createDelay(MAX_DELAY_MS / 1000)
      delay.delayTime.value = clock.delayMs / 1000
      out.connect(delay).connect(ctx.destination)
      this.primary = { choiceId: clock.choiceId, deviceId: clock.deviceId, delay }
      if (this.toDestination) {
        out.disconnect(ctx.destination)
        this.toDestination = false
      }
    } else {
      this.primary.choiceId = clock.choiceId
      this.primary.deviceId = clock.deviceId
      this.primary.delay.delayTime.setTargetAtTime(clock.delayMs / 1000, ctx.currentTime, 0.02)
    }
    publish('multi', [clock.choiceId, ...this.outputTaps.map((t) => t.choiceId)], failed)
  }

  /** Equalizer on/off, band gains (dB) and pre-amp; applied with a short ramp, so dragging is click-free. */
  setEq(config: EqConfig): void {
    this.eq = { enabled: config.enabled, bands: cleanBands(config.bands), preampDb: config.preampDb }
    this.applyEq(0.05)
  }

  private applyEq(ramp: number): void {
    if (!this.ctx || !this.preampNode) return
    const now = this.ctx.currentTime
    const set = (p: AudioParam, v: number): void => {
      p.cancelScheduledValues(now)
      p.setValueAtTime(p.value, now)
      if (ramp > 0) p.linearRampToValueAtTime(v, now + ramp)
      else p.setValueAtTime(v, now)
    }
    this.eqNodes.forEach((b, i) => set(b.gain, this.eq.enabled ? this.eq.bands[i] : 0))
    set(this.preampNode.gain, dbToGain(eqPreampDb(this.eq.enabled, this.eq.bands, this.eq.preampDb)))
  }

  /** Normalisation gain for a song, on whichever deck holds it (now, or when it is loaded). */
  setTrackGain(trackId: number, db: number): void {
    for (const deck of this.decks) if (deck.trackId === trackId) this.setNorm(deck, db, deck.el.paused ? 0 : 0.25)
    if (this.next?.trackId === trackId) this.next = { ...this.next, gainDb: db }
  }

  private setNorm(deck: Deck, db: number, ramp: number): void {
    deck.normDb = db
    if (!this.ctx || !deck.norm) return
    const g = deck.norm.gain
    const now = this.ctx.currentTime
    g.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    if (ramp > 0) g.linearRampToValueAtTime(dbToGain(db), now + ramp)
    else g.setValueAtTime(dbToGain(db), now)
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

  async load(trackId: number, opts: { autoplay: boolean; startMs?: number; gainDb?: number }): Promise<void> {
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
      old.el.src = this.url(trackId)
      this.setGain(old, 1, 0)
    }
    if (opts.gainDb != null) this.setNorm(this.active, opts.gainDb, 0)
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

  private url(trackId: number): string {
    return mediaUrl(trackId, this.versions.get(trackId))
  }

  /**
   * Edit tags rewrote these files (same songs, new bytes: the audio sits at other offsets now). The active
   * deck reloads at the same position and keeps playing or paused; a standby deck holding one of them is
   * cleared and loads the new file when its turn comes (D180).
   */
  refresh(trackIds: number[]): void {
    const ids = new Set(trackIds)
    for (const id of ids) this.versions.set(id, (this.versions.get(id) ?? 0) + 1)
    this.finishFade()
    const sb = this.standby
    if (sb.trackId != null && ids.has(sb.trackId)) this.clearDeck(sb)
    const deck = this.active
    if (deck.trackId == null || !ids.has(deck.trackId) || !deck.el.getAttribute('src')) return
    const wasPlaying = !deck.el.paused
    const at = deck.el.currentTime
    deck.el.src = this.url(deck.trackId)
    deck.el.addEventListener(
      'loadedmetadata',
      () => {
        if (this.active !== deck) return
        if (at > 0) deck.el.currentTime = at
        if (wasPlaying) void this.play()
      },
      { once: true }
    )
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
      this.setNorm(sb, this.next.gainDb ?? 0, 0)
      sb.el.src = this.url(this.next.trackId)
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
      fading: !!this.fadingOut,
      gainDb: this.active.normDb,
      eq: this.eq.enabled ? this.eqNodes.map((b) => Math.round(b.gain.value * 10) / 10) : null,
      preamp: this.preampNode ? Math.round(this.preampNode.gain.value * 1000) / 1000 : null,
      output: {
        ...this.outputsNow(),
        toDestination: this.toDestination,
        contextSink: (this.ctx as unknown as WithSink | null)?.sinkId ?? '',
        /** with several devices: the one that has the context's own output */
        primary: this.primary ? { id: this.primary.choiceId, delayMs: Math.round(this.primary.delay.delayTime.value * 1000) } : null,
        taps: this.outputTaps.map((t) => ({ uid: t.uid, id: t.choiceId, sink: (t.el as unknown as WithSink).sinkId ?? '', playing: !t.el.paused, delayMs: Math.round(t.delay.delayTime.value * 1000) }))
      }
    }
  }
}

export const engine = new AudioEngine()
