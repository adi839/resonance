/**
 * Hidden analysis window (ARCHITECTURE §1, §2 "Features"): asks main for a song, lets Chromium decode it
 * (resampled to 22 050 Hz by an OfflineAudioContext), downmixes to mono and extracts features with the
 * shared pure-TS DSP. One song at a time, with a pause between songs; main runs this process at below-normal
 * priority and closes the window when there is nothing left to do.
 */
import { ANALYSIS_RATE, extractFeatures } from '@shared/core/audioFeatures'
import type { AnalysisApi } from '@shared/analysis'

declare global {
  interface Window {
    analysis: AnalysisApi
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function mono(buf: AudioBuffer): Float32Array {
  if (buf.numberOfChannels === 1) return buf.getChannelData(0)
  const out = new Float32Array(buf.length)
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c)
    for (let i = 0; i < out.length; i++) out[i] += ch[i]
  }
  const k = 1 / buf.numberOfChannels
  for (let i = 0; i < out.length; i++) out[i] *= k
  return out
}

async function loop(): Promise<void> {
  for (;;) {
    const job = await window.analysis.next()
    if (!job) return
    const started = performance.now()
    try {
      const t0 = performance.now()
      const res = await fetch(job.url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.arrayBuffer()
      const ctx = new OfflineAudioContext(1, 1, ANALYSIS_RATE)
      const audio = await ctx.decodeAudioData(data)
      const t1 = performance.now()
      const features = extractFeatures(mono(audio), audio.sampleRate)
      const t2 = performance.now()
      await window.analysis.done(job.trackId, { ok: true, features, decodeMs: Math.round(t1 - t0), analyzeMs: Math.round(t2 - t1) })
    } catch (e) {
      await window.analysis.done(job.trackId, { ok: false, error: e instanceof Error ? e.message : String(e) })
    }
    // rest at least half as long as the song took, so analysis never holds a core for long
    await sleep(Math.max(job.pauseMs, Math.min(2000, (performance.now() - started) / 2)))
  }
}

void loop()
