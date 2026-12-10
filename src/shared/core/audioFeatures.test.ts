import { describe, expect, it } from 'vitest'
import { ANALYSIS_RATE, estimateKey, estimateTempo, excerpt, extractFeatures, featureVector, fft, foldTempo, VECTOR_LENGTH } from './audioFeatures'

const SR = ANALYSIS_RATE

function tone(freqs: number[], seconds: number, amp = 0.2): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) {
    let v = 0
    for (const f of freqs) v += Math.sin((2 * Math.PI * f * i) / SR)
    out[i] = (amp * v) / freqs.length
  }
  return out
}

/** Short decaying noise bursts every beat, with a quieter tone underneath. */
function clicks(bpm: number, seconds: number, seed = 1): Float32Array {
  const out = tone([220], seconds, 0.02)
  let s = seed
  const rand = (): number => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1
  const period = (60 / bpm) * SR
  for (let t = 0; t < out.length; t += period) {
    const start = Math.round(t)
    for (let i = 0; i < 600 && start + i < out.length; i++) out[start + i] += 0.6 * rand() * Math.exp(-i / 120)
  }
  return out
}

describe('fft', () => {
  it('finds a sine at its bin and keeps an impulse flat', () => {
    const n = 64
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * 5 * i) / n)
    fft(re, im)
    const mags = Array.from(re, (r, i) => Math.hypot(r, im[i]))
    expect(mags.indexOf(Math.max(...mags.slice(0, n / 2)))).toBe(5)
    expect(mags[5]).toBeCloseTo(n / 2, 6)

    const re2 = new Float64Array(n)
    const im2 = new Float64Array(n)
    re2[0] = 1
    fft(re2, im2)
    for (let k = 0; k < n; k++) expect(Math.hypot(re2[k], im2[k])).toBeCloseTo(1, 9)
  })
})

describe('estimateKey', () => {
  const chroma = (pcs: number[]): number[] => Array.from({ length: 12 }, (_, i) => (pcs.includes(i) ? 1 : 0.05))
  it('recognises major and minor triads', () => {
    expect(estimateKey(chroma([0, 4, 7]))).toMatchObject({ key: 'C', scale: 'major' })
    expect(estimateKey(chroma([9, 0, 4]))).toMatchObject({ key: 'A', scale: 'minor' })
    expect(estimateKey(chroma([7, 11, 2]))).toMatchObject({ key: 'G', scale: 'major' })
  })
  it('returns nothing for silence', () => {
    expect(estimateKey(new Array(12).fill(0))).toEqual({ key: null, scale: null, strength: 0 })
  })
})

describe('estimateTempo', () => {
  it('reads the beat period from an onset envelope', () => {
    const rate = SR / 512
    for (const bpm of [90, 120, 128, 150]) {
      const env = new Float64Array(Math.round(rate * 30))
      for (let t = 0; t < env.length; t += (60 / bpm) * rate) env[Math.round(t)] = 1
      const r = estimateTempo(env, rate)
      expect(r.bpm).not.toBeNull()
      expect(Math.abs(foldTempo(r.bpm!) - foldTempo(bpm))).toBeLessThan(2.5)
      expect(r.confidence).toBeGreaterThan(0.3)
    }
  })
  it('stays within 50–200 BPM: a faster pulse reads as a subdivision of it', () => {
    const rate = SR / 512
    for (const bpm of [205, 230, 260]) {
      const env = new Float64Array(Math.round(rate * 30))
      for (let t = 0; t < env.length; t += (60 / bpm) * rate) env[Math.round(t)] = 1
      const r = estimateTempo(env, rate)
      expect(r.bpm).not.toBeNull()
      expect(r.bpm!).toBeLessThanOrEqual(200)
      expect(r.bpm!).toBeGreaterThanOrEqual(50)
      // half or a third of the pulse, never an unrelated tempo
      expect([2, 3].some((k) => Math.abs(r.bpm! * k - bpm) / bpm < 0.03)).toBe(true)
    }
  })
  it('gives up on flat or very short input', () => {
    expect(estimateTempo(new Float64Array(2000), 43).bpm).toBeNull()
    expect(estimateTempo(new Float64Array(20).fill(1), 43).bpm).toBeNull()
  })
})

describe('extractFeatures', () => {
  it('finds the tempo of a click track', () => {
    for (const bpm of [100, 124]) {
      const f = extractFeatures(clicks(bpm, 24), SR)
      expect(f.bpm).not.toBeNull()
      expect(Math.abs(foldTempo(f.bpm!) - foldTempo(bpm))).toBeLessThan(2.5)
      expect(f.danceability).toBeGreaterThan(0.3)
    }
  })

  it('puts a sine at its pitch class and centroid', () => {
    const f = extractFeatures(tone([440], 6), SR)
    expect(f.chroma.indexOf(Math.max(...f.chroma))).toBe(9) // A
    expect(Math.abs(f.spectralCentroid - 440)).toBeLessThan(60)
    expect(f.spectralFlatness).toBeLessThan(0.05)
    expect(f.chroma.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3)
  })

  it('names the key of a sustained chord', () => {
    const cMajor = extractFeatures(tone([261.63, 329.63, 392.0, 523.25], 8), SR)
    expect(cMajor).toMatchObject({ key: 'C', scale: 'major' })
    const aMinor = extractFeatures(tone([220, 261.63, 329.63, 440], 8), SR)
    expect(aMinor).toMatchObject({ key: 'A', scale: 'minor' })
  })

  it('measures level: louder is louder, and noise is flatter than a tone', () => {
    const quiet = extractFeatures(tone([330], 5, 0.05), SR)
    const loud = extractFeatures(tone([330], 5, 0.5), SR)
    expect(loud.loudness - quiet.loudness).toBeCloseTo(20, 0)
    expect(loud.energy).toBeGreaterThan(quiet.energy * 5)
    let s = 7
    const noise = Float32Array.from({ length: SR * 5 }, () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.4)
    expect(extractFeatures(noise, SR).spectralFlatness).toBeGreaterThan(0.3)
  })

  it('handles silence and tiny inputs without NaN', () => {
    for (const input of [new Float32Array(SR * 3), new Float32Array(100)]) {
      const f = extractFeatures(input, SR)
      expect(f.bpm).toBeNull()
      expect(f.key).toBeNull()
      expect(f.mfcc).toHaveLength(13)
      expect(Object.values(f).flat().every((v) => v === null || typeof v === 'string' || Number.isFinite(v))).toBe(true)
    }
  })

  it('analyses only the middle of long songs', () => {
    const long = new Float32Array(SR * 200)
    expect(excerpt(long, SR).length).toBe(SR * 90)
    expect(excerpt(new Float32Array(SR * 30), SR).length).toBe(SR * 30)
  })
})

describe('featureVector', () => {
  it('has a fixed length and NaN for unknown parts', () => {
    const v = featureVector(extractFeatures(new Float32Array(SR * 3), SR))
    expect(v).toHaveLength(VECTOR_LENGTH)
    expect(Number.isNaN(v[0])).toBe(true)
    expect(Number.isNaN(v[1])).toBe(true)
  })
  it('places a minor key with its relative major on the circle of fifths', () => {
    const base = { bpm: 120, bpmConfidence: 1, keyStrength: 1, loudness: -12, energy: 0.2, danceability: 0.5, dynamicComplexity: 2, spectralCentroid: 1500, spectralFlatness: 0.1, mfcc: new Array(13).fill(0), chroma: new Array(12).fill(1 / 12) }
    const c = featureVector({ ...base, key: 'C', scale: 'major' })
    const am = featureVector({ ...base, key: 'A', scale: 'minor' })
    const fs = featureVector({ ...base, key: 'F#', scale: 'major' })
    expect(am[1]).toBeCloseTo(c[1], 5)
    expect(am[2]).toBeCloseTo(c[2], 5)
    expect(fs[1]).toBeCloseTo(-c[1], 5) // the opposite side of the circle
    expect(Math.sign(am[3])).toBe(-1)
  })
  it('folds tempo by octaves', () => {
    expect(foldTempo(70)).toBe(140)
    expect(foldTempo(170)).toBe(85)
    expect(foldTempo(120)).toBe(120)
  })
})
