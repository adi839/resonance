import type { AudioFeatures } from './core/audioFeatures'

/** One song for the hidden analysis window to decode and analyse. */
export interface AnalysisJob {
  trackId: number
  url: string
  /** wait this long before asking for the next job (keeps the CPU mostly free) */
  pauseMs: number
}

export type AnalysisResult = { ok: true; features: AudioFeatures; decodeMs: number; analyzeMs: number } | { ok: false; error: string }

export interface AnalysisApi {
  /** the next song, or null when there is nothing (left) to do */
  next(): Promise<AnalysisJob | null>
  done(trackId: number, result: AnalysisResult): Promise<void>
}

export interface AnalysisStatus {
  analyzed: number
  failed: number
  total: number
  running: boolean
  /** why analysis is not running although songs are waiting */
  paused: 'battery' | 'setting' | 'scanning' | null
}
