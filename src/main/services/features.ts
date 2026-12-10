import { BrowserWindow, ipcMain, powerMonitor, type IpcMainInvokeEvent } from 'electron'
import { constants as osConstants, setPriority } from 'node:os'
import { z } from 'zod'
import { FEATURE_VERSION, featureVector, type AudioFeatures } from '@shared/core/audioFeatures'
import type { AnalysisJob, AnalysisResult, AnalysisStatus } from '@shared/analysis'
import type { DB } from '../db/connection'

const BATCH = 200
const PAUSE_MS = 120
/** a song that takes longer than this is given up on (the window is recycled) */
const JOB_TIMEOUT_MS = 90_000
const IDLE_CLOSE_MS = 4_000
/** songs this long are not analysed: decoding them whole would take hundreds of MB */
const MAX_DURATION_MS = 20 * 60_000
const ELIGIBLE = `t.missing = 0 AND t.playable = 1 AND t.duration_ms <= ${MAX_DURATION_MS}`

export interface FeatureServiceOptions {
  /** setting: analyse songs in the background */
  enabled(): boolean
  /** the scanner is busy: wait for it (disk and CPU) */
  busy(): boolean
  createWindow(): BrowserWindow
  /** features were written (debounce on the caller's side) */
  onAnalyzed?(): void
  /** analysis started, stopped or paused */
  onState?(): void
  now?(): number
}

const num = z.number().finite()
const featuresSchema = z.object({
  bpm: num.nullable(),
  bpmConfidence: num,
  key: z.string().max(3).nullable(),
  scale: z.enum(['major', 'minor']).nullable(),
  keyStrength: num,
  loudness: num,
  energy: num,
  danceability: num,
  dynamicComplexity: num,
  spectralCentroid: num,
  spectralFlatness: num,
  mfcc: z.array(num).length(13),
  chroma: z.array(num).length(12)
})
const resultSchema = z.union([
  z.object({ ok: z.literal(true), features: featuresSchema, decodeMs: num, analyzeMs: num }),
  z.object({ ok: z.literal(false), error: z.string().max(500) })
])

const f32 = (values: ArrayLike<number>): Buffer => Buffer.from(Float32Array.from(values).buffer)

/**
 * Background audio analysis (ARCHITECTURE §2 "Features", DECISIONS D44, D147–D148): a hidden, sandboxed
 * window decodes one song at a time and posts features; main stores them in `audio_features`. Most-played
 * songs go first, then the newest. Pauses on battery power, while a scan runs, or when turned off; the window
 * runs at below-normal priority and closes when there is nothing to do.
 */
export class FeatureService {
  private win: BrowserWindow | null = null
  private queue: number[] = []
  private current: { trackId: number; timer: ReturnType<typeof setTimeout> } | null = null
  private closeTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private onBattery = false
  private readonly q

  constructor(
    private db: DB,
    private opts: FeatureServiceOptions
  ) {
    this.q = {
      loudness: db.prepare<[string], { id: number; db: number }>(
        `SELECT f.track_id AS id, f.loudness_lufs AS db FROM json_each(?) j JOIN audio_features f ON f.track_id = j.value
         WHERE f.error IS NULL AND f.loudness_lufs IS NOT NULL`
      ),
      pending: db.prepare<[number, number], { id: number }>(
        `SELECT t.id FROM tracks t
         LEFT JOIN audio_features f ON f.track_id = t.id AND f.version = ?
         LEFT JOIN track_stats s ON s.track_id = t.id
         WHERE ${ELIGIBLE} AND f.track_id IS NULL
         ORDER BY COALESCE(s.play_count, 0) DESC, t.added_at DESC, t.id DESC LIMIT ?`
      ),
      counts: db.prepare<[number, number], { total: number; analyzed: number | null; failed: number | null }>(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN f.version = ? AND f.error IS NULL THEN 1 ELSE 0 END) AS analyzed,
                SUM(CASE WHEN f.version = ? AND f.error IS NOT NULL THEN 1 ELSE 0 END) AS failed
         FROM tracks t LEFT JOIN audio_features f ON f.track_id = t.id
         WHERE ${ELIGIBLE}`
      ),
      anyPending: db.prepare<[number], { ok: number }>(
        `SELECT 1 AS ok FROM tracks t LEFT JOIN audio_features f ON f.track_id = t.id AND f.version = ?
         WHERE ${ELIGIBLE} AND f.track_id IS NULL LIMIT 1`
      ),
      exists: db.prepare<[number], { ok: number }>('SELECT 1 AS ok FROM tracks WHERE id = ?'),
      write: db.prepare(
        `INSERT OR REPLACE INTO audio_features (track_id, extractor, version, bpm, bpm_confidence, key, scale, key_strength,
           loudness_lufs, energy, danceability, dynamic_complexity, spectral_centroid, spectral_flatness, mfcc_mean, chroma_mean,
           vector, analyzed_at, error)
         VALUES (@trackId, 'resonance-dsp', @version, @bpm, @bpmConfidence, @key, @scale, @keyStrength, @loudness, @energy,
           @danceability, @dynamicComplexity, @spectralCentroid, @spectralFlatness, @mfcc, @chroma, @vector, @at, @error)`
      )
    }
    this.onBattery = powerMonitor.isOnBatteryPower()
    powerMonitor.on('on-battery', () => {
      this.onBattery = true
      this.closeWindow()
      this.opts.onState?.()
    })
    powerMonitor.on('on-ac', () => {
      this.onBattery = false
      this.kick()
    })
    ipcMain.handle('analysis:next', (e) => (this.fromWindow(e) ? this.next() : null))
    ipcMain.handle('analysis:done', (e, trackId: unknown, result: unknown) => {
      if (!this.fromWindow(e)) return
      const id = z.number().int().positive().parse(trackId)
      this.done(id, resultSchema.parse(result) as AnalysisResult)
    })
  }

  private fromWindow(e: IpcMainInvokeEvent): boolean {
    return !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents
  }

  private pausedReason(): AnalysisStatus['paused'] {
    if (!this.opts.enabled()) return 'setting'
    if (this.onBattery) return 'battery'
    if (this.opts.busy()) return 'scanning'
    return null
  }

  /** [trackId, RMS dBFS] of analysed songs among `ids`: the normalisation fallback for untagged songs (D158). */
  loudness(ids: number[]): [number, number][] {
    if (!ids.length) return []
    return this.q.loudness.all(JSON.stringify(ids)).map((r) => [r.id, r.db])
  }

  status(): AnalysisStatus {
    const c = this.q.counts.get(FEATURE_VERSION, FEATURE_VERSION)!
    const analyzed = c.analyzed ?? 0
    const failed = c.failed ?? 0
    const waiting = c.total - analyzed - failed > 0
    return { analyzed, failed, total: c.total, running: !!this.win, paused: waiting ? this.pausedReason() : null }
  }

  /** Start (or keep) analysing if songs are waiting and nothing says to wait. Cheap to call often. */
  kick(): void {
    if (this.stopped || this.win || this.pausedReason()) return
    if (!this.q.anyPending.get(FEATURE_VERSION)) return
    this.openWindow()
    this.opts.onState?.()
  }

  /** A setting changed: stop at once when turned off, start when turned on. */
  refresh(): void {
    if (this.pausedReason() === 'setting') {
      if (this.win) {
        this.closeWindow()
        this.opts.onState?.()
      }
    } else this.kick()
  }

  private openWindow(): void {
    const win = this.opts.createWindow()
    this.win = win
    win.webContents.once('did-finish-load', () => {
      try {
        setPriority(win.webContents.getOSProcessId(), osConstants.priority.PRIORITY_BELOW_NORMAL)
      } catch {
        /* not fatal: analysis still pauses between songs */
      }
    })
    win.webContents.on('render-process-gone', (_e, details) => {
      if (this.current) this.fail(this.current.trackId, `analysis process ended (${details.reason})`)
      this.closeWindow()
      if (!this.stopped) setTimeout(() => this.kick(), 5_000)
    })
    win.on('closed', () => {
      if (this.win === win) this.win = null
    })
  }

  private closeWindow(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer)
    this.closeTimer = null
    if (this.current) {
      clearTimeout(this.current.timer)
      this.current = null
    }
    this.queue = []
    const w = this.win
    this.win = null
    if (w && !w.isDestroyed()) {
      w.destroy()
      this.opts.onState?.()
    }
  }

  private next(): AnalysisJob | null {
    if (this.closeTimer) clearTimeout(this.closeTimer)
    this.closeTimer = null
    if (this.pausedReason()) {
      this.scheduleClose(0)
      return null
    }
    if (!this.queue.length) this.queue = this.q.pending.all(FEATURE_VERSION, BATCH).map((r) => r.id)
    let id = this.queue.shift()
    while (id != null && !this.q.exists.get(id)) id = this.queue.shift()
    if (id == null) {
      this.scheduleClose(IDLE_CLOSE_MS)
      return null
    }
    const trackId = id
    this.current = {
      trackId,
      timer: setTimeout(() => {
        this.fail(trackId, 'analysis timed out')
        this.closeWindow()
        setTimeout(() => this.kick(), 1_000)
      }, JOB_TIMEOUT_MS)
    }
    return { trackId, url: `resonance://media/${trackId}`, pauseMs: PAUSE_MS }
  }

  private scheduleClose(ms: number): void {
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null
      this.closeWindow()
    }, ms)
  }

  private done(trackId: number, r: AnalysisResult): void {
    if (this.current?.trackId === trackId) {
      clearTimeout(this.current.timer)
      this.current = null
    }
    if (!this.q.exists.get(trackId)) return
    if (r.ok) this.write(trackId, r.features, null)
    else this.write(trackId, null, r.error)
    this.opts.onAnalyzed?.()
  }

  private fail(trackId: number, error: string): void {
    if (this.current?.trackId === trackId) {
      clearTimeout(this.current.timer)
      this.current = null
    }
    if (this.q.exists.get(trackId)) this.write(trackId, null, error)
  }

  private write(trackId: number, f: AudioFeatures | null, error: string | null): void {
    this.q.write.run({
      trackId,
      version: FEATURE_VERSION,
      bpm: f?.bpm ?? null,
      bpmConfidence: f?.bpmConfidence ?? null,
      key: f?.key ?? null,
      scale: f?.scale ?? null,
      keyStrength: f?.keyStrength ?? null,
      loudness: f?.loudness ?? null,
      energy: f?.energy ?? null,
      danceability: f?.danceability ?? null,
      dynamicComplexity: f?.dynamicComplexity ?? null,
      spectralCentroid: f?.spectralCentroid ?? null,
      spectralFlatness: f?.spectralFlatness ?? null,
      mfcc: f ? f32(f.mfcc) : null,
      chroma: f ? f32(f.chroma) : null,
      vector: f ? f32(featureVector(f)) : null,
      at: this.opts.now?.() ?? Date.now(),
      error
    })
  }

  stop(): void {
    this.stopped = true
    this.closeWindow()
  }
}
