/**
 * Audio features for the recommender (ARCHITECTURE §5.7, DECISIONS D147): pure TypeScript DSP over mono PCM,
 * run in the hidden analysis window after Chromium decodes the file. No dependencies, so it is unit-tested
 * in Node with synthetic signals and carries no licence strings.
 *
 * From frames of 2048 samples (Hann window, hop 512) at 22 050 Hz:
 * - tempo: autocorrelation of the spectral-flux onset envelope, 50–200 BPM, weighted by a log-normal prior
 *   around 120 BPM, refined by parabolic interpolation; confidence = normalised autocorrelation peak;
 * - key: mean chroma correlated with the Krumhansl–Kessler major/minor profiles;
 * - loudness (RMS dBFS, unweighted), energy (mean frame RMS), dynamic complexity (std of 1 s loudness, dB);
 * - danceability: how regular the beat is (normalised autocorrelation at 1× and 2× the beat period);
 * - spectral centroid and flatness; 13 MFCCs (26 mel bands, 20 Hz–8 kHz); 12-bin chroma.
 */

export const FEATURE_VERSION = 1
export const ANALYSIS_RATE = 22_050
/** analyse at most this much from the middle of the song (intros and fades say little about it) */
export const EXCERPT_SECONDS = 90

const N = 2048
const HOP = 512
const MEL_BANDS = 26
const MFCC_COUNT = 13
const SILENCE_RMS = 0.001 // −60 dBFS
const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

export interface AudioFeatures {
  bpm: number | null
  bpmConfidence: number
  key: string | null
  scale: 'major' | 'minor' | null
  keyStrength: number
  /** RMS level of the excerpt, dBFS (not K-weighted) */
  loudness: number
  energy: number
  danceability: number
  dynamicComplexity: number
  spectralCentroid: number
  spectralFlatness: number
  mfcc: number[]
  chroma: number[]
}

/* ───────── FFT (radix-2, in place) ───────── */

interface FftPlan {
  n: number
  rev: Uint32Array
  cos: Float64Array
  sin: Float64Array
}

const plans = new Map<number, FftPlan>()

function plan(n: number): FftPlan {
  let p = plans.get(n)
  if (p) return p
  const bits = Math.log2(n)
  const rev = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1)
    rev[i] = r
  }
  const cos = new Float64Array(n / 2)
  const sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n)
    sin[i] = -Math.sin((2 * Math.PI * i) / n)
  }
  p = { n, rev, cos, sin }
  plans.set(n, p)
  return p
}

/** In-place complex FFT of (re, im); length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  const { rev, cos, sin } = plan(n)
  for (let i = 0; i < n; i++) {
    const j = rev[i]
    if (j > i) {
      let t = re[i]
      re[i] = re[j]
      re[j] = t
      t = im[i]
      im[i] = im[j]
      im[j] = t
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step]
        const wi = sin[k * step]
        const a = start + k
        const b = a + half
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
}

/* ───────── helpers ───────── */

const hz2mel = (f: number): number => 2595 * Math.log10(1 + f / 700)
const mel2hz = (m: number): number => 700 * (10 ** (m / 2595) - 1)

interface Banks {
  hann: Float64Array
  mel: { start: number; weights: Float64Array }[]
  dct: Float64Array[]
  /** chroma: pitch class per FFT bin (−1 = outside 65 Hz–2.1 kHz) */
  pc: Int8Array
}

const banksCache = new Map<number, Banks>()

function banks(sampleRate: number): Banks {
  let b = banksCache.get(sampleRate)
  if (b) return b
  const hann = new Float64Array(N)
  for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))
  const bins = N / 2 + 1
  const binHz = sampleRate / N
  const lo = hz2mel(20)
  const hi = hz2mel(Math.min(8000, sampleRate / 2))
  const edges = Array.from({ length: MEL_BANDS + 2 }, (_, i) => mel2hz(lo + ((hi - lo) * i) / (MEL_BANDS + 1)))
  const mel = []
  for (let m = 1; m <= MEL_BANDS; m++) {
    const [f0, f1, f2] = [edges[m - 1], edges[m], edges[m + 1]]
    const start = Math.max(0, Math.floor(f0 / binHz))
    const end = Math.min(bins - 1, Math.ceil(f2 / binHz))
    const weights = new Float64Array(end - start + 1)
    for (let k = start; k <= end; k++) {
      const f = k * binHz
      weights[k - start] = f <= f1 ? Math.max(0, (f - f0) / (f1 - f0)) : Math.max(0, (f2 - f) / (f2 - f1))
    }
    mel.push({ start, weights })
  }
  const dct = Array.from({ length: MFCC_COUNT }, (_, c) => {
    const row = new Float64Array(MEL_BANDS)
    for (let m = 0; m < MEL_BANDS; m++) row[m] = Math.cos((Math.PI * c * (m + 0.5)) / MEL_BANDS) * Math.sqrt((c === 0 ? 1 : 2) / MEL_BANDS)
    return row
  })
  const pc = new Int8Array(bins).fill(-1)
  for (let k = 1; k < bins; k++) {
    const f = k * binHz
    if (f < 65 || f > 2100) continue
    const midi = 69 + 12 * Math.log2(f / 440)
    pc[k] = ((Math.round(midi) % 12) + 12) % 12
  }
  b = { hann, mel, dct, pc }
  banksCache.set(sampleRate, b)
  return b
}

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) {
    ma += a[i]
    mb += b[i]
  }
  ma /= n
  mb /= n
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma
    const y = b[i] - mb
    num += x * y
    da += x * x
    db += y * y
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0
}

/** The middle `EXCERPT_SECONDS` of a signal (all of it when shorter). */
export function excerpt(samples: Float32Array, sampleRate: number, seconds = EXCERPT_SECONDS): Float32Array {
  const len = Math.round(seconds * sampleRate)
  if (samples.length <= len) return samples
  const start = Math.floor((samples.length - len) / 2)
  return samples.subarray(start, start + len)
}

/** Key from a 12-bin chroma vector (index 0 = C). */
export function estimateKey(chroma: readonly number[]): { key: string | null; scale: 'major' | 'minor' | null; strength: number } {
  if (chroma.every((v) => v <= 0)) return { key: null, scale: null, strength: 0 }
  let best = { key: null as string | null, scale: null as 'major' | 'minor' | null, strength: -Infinity }
  for (let t = 0; t < 12; t++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + t) % 12])
    const maj = pearson(rotated, MAJOR)
    const min = pearson(rotated, MINOR)
    if (maj > best.strength) best = { key: KEYS[t], scale: 'major', strength: maj }
    if (min > best.strength) best = { key: KEYS[t], scale: 'minor', strength: min }
  }
  return best
}

/** Tempo from an onset envelope sampled at `rate` Hz. */
export function estimateTempo(onset: Float64Array, rate: number): { bpm: number | null; confidence: number; regularity: number } {
  const n = onset.length
  if (n < rate * 4) return { bpm: null, confidence: 0, regularity: 0 }
  let mean = 0
  for (let i = 0; i < n; i++) mean += onset[i]
  mean /= n
  const x = new Float64Array(n)
  for (let i = 0; i < n; i++) x[i] = onset[i] - mean
  const ac = (lag: number): number => {
    let s = 0
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag]
    return s / (n - lag)
  }
  const zero = ac(0)
  if (zero <= 1e-12) return { bpm: null, confidence: 0, regularity: 0 }
  const minLag = Math.max(2, Math.ceil((60 * rate) / 200))
  const maxLag = Math.min(n - 2, Math.floor((60 * rate) / 50))
  const acs = new Float64Array(maxLag + 2)
  for (let lag = minLag - 1; lag <= Math.min(maxLag + 1, n - 1); lag++) acs[lag] = ac(lag)
  let bestLag = -1
  let bestScore = -Infinity
  for (let lag = minLag; lag <= maxLag; lag++) {
    // only real peaks: an autocorrelation still rising past the 200 BPM edge is a faster pulse, not a tempo
    if (acs[lag] < acs[lag - 1] || acs[lag] < acs[lag + 1]) continue
    if (acs[lag] <= 0) continue
    const bpm = (60 * rate) / lag
    const prior = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2)
    const score = acs[lag] * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  if (bestLag < 0) return { bpm: null, confidence: 0, regularity: 0 }
  // parabolic interpolation around the peak for sub-frame precision
  const [y0, y1, y2] = [acs[bestLag - 1], acs[bestLag], acs[bestLag + 1]]
  const denom = y0 - 2 * y1 + y2
  const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0
  const lag = Math.min(maxLag, Math.max(minLag, bestLag + shift)) // stays within 50–200 BPM
  const confidence = Math.max(0, Math.min(1, acs[bestLag] / zero))
  const double = 2 * bestLag <= n - 1 ? Math.max(0, ac(2 * bestLag) / zero) : 0
  return { bpm: (60 * rate) / lag, confidence, regularity: Math.max(0, Math.min(1, (confidence + double) / 2)) }
}

/* ───────── extraction ───────── */

export function extractFeatures(input: Float32Array, sampleRate: number): AudioFeatures {
  const samples = excerpt(input, sampleRate)
  const { hann, mel, dct, pc } = banks(sampleRate)
  const bins = N / 2 + 1
  const binHz = sampleRate / N
  const frames = samples.length >= N ? Math.floor((samples.length - N) / HOP) + 1 : 0
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  const mag = new Float64Array(bins)
  const prev = new Float64Array(bins)
  const onset = new Float64Array(Math.max(0, frames))
  const chroma = new Array<number>(12).fill(0)
  const mfcc = new Array<number>(MFCC_COUNT).fill(0)
  const melE = new Float64Array(MEL_BANDS)
  const frameDb: number[] = []
  let voiced = 0
  let centroidSum = 0
  let flatSum = 0
  let rmsSum = 0
  let sqSum = 0

  for (let f = 0; f < frames; f++) {
    const off = f * HOP
    let sq = 0
    for (let i = 0; i < N; i++) {
      const v = samples[off + i]
      sq += v * v
      re[i] = v * hann[i]
      im[i] = 0
    }
    const rms = Math.sqrt(sq / N)
    sqSum += sq / N
    rmsSum += rms
    frameDb.push(20 * Math.log10(rms + 1e-9))
    fft(re, im)
    let flux = 0
    let num = 0
    let den = 0
    let logSum = 0
    let powSum = 0
    for (let k = 0; k < bins; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k])
      mag[k] = m
      const lm = Math.log1p(100 * m)
      const d = lm - prev[k]
      if (d > 0) flux += d
      prev[k] = lm
      const p = m * m + 1e-12
      num += k * binHz * m
      den += m
      logSum += Math.log(p)
      powSum += p
    }
    onset[f] = f === 0 ? 0 : flux
    if (rms < SILENCE_RMS) continue
    voiced++
    centroidSum += den > 0 ? num / den : 0
    flatSum += Math.exp(logSum / bins) / (powSum / bins)
    for (let k = 1; k < bins; k++) if (pc[k] >= 0) chroma[pc[k]] += mag[k] * mag[k]
    for (let b = 0; b < MEL_BANDS; b++) {
      const { start, weights } = mel[b]
      let e = 0
      for (let i = 0; i < weights.length; i++) e += weights[i] * mag[start + i] * mag[start + i]
      melE[b] = Math.log(e + 1e-10)
    }
    for (let c = 0; c < MFCC_COUNT; c++) {
      let s = 0
      const row = dct[c]
      for (let b = 0; b < MEL_BANDS; b++) s += row[b] * melE[b]
      mfcc[c] += s
    }
  }

  const chromaTotal = chroma.reduce((a, b) => a + b, 0)
  const chromaN = chroma.map((v) => (chromaTotal > 0 ? v / chromaTotal : 0))
  const key = estimateKey(chromaN)
  const tempo = estimateTempo(onset, sampleRate / HOP)

  // dynamic complexity: spread of 1 s loudness over non-silent seconds
  const perSecond = Math.max(1, Math.round(sampleRate / HOP))
  const seconds: number[] = []
  for (let i = 0; i + perSecond <= frameDb.length; i += perSecond) {
    let p = 0
    for (let j = i; j < i + perSecond; j++) p += 10 ** (frameDb[j] / 10)
    const db = 10 * Math.log10(p / perSecond + 1e-12)
    if (db > -60) seconds.push(db)
  }
  const meanDb = seconds.reduce((a, b) => a + b, 0) / Math.max(1, seconds.length)
  const dyn = seconds.length > 1 ? Math.sqrt(seconds.reduce((a, b) => a + (b - meanDb) ** 2, 0) / seconds.length) : 0

  return {
    bpm: voiced > 0 && tempo.bpm != null ? Math.round(tempo.bpm * 10) / 10 : null,
    bpmConfidence: round(tempo.confidence),
    key: voiced > 0 ? key.key : null,
    scale: voiced > 0 ? key.scale : null,
    keyStrength: round(Math.max(0, key.strength)),
    loudness: round(frames > 0 ? 10 * Math.log10(sqSum / frames + 1e-12) : -120, 2),
    energy: round(frames > 0 ? rmsSum / frames : 0),
    danceability: round(tempo.regularity),
    dynamicComplexity: round(dyn, 2),
    spectralCentroid: Math.round(voiced > 0 ? centroidSum / voiced : 0),
    spectralFlatness: round(voiced > 0 ? flatSum / voiced : 0),
    mfcc: mfcc.map((v) => round(voiced > 0 ? v / voiced : 0, 3)),
    chroma: chromaN.map((v) => round(v))
  }
}

function round(v: number, digits = 4): number {
  const f = 10 ** digits
  return Math.round(v * f) / f
}

/** Octave-folded tempo in [80, 160) BPM: a song at 70 and one at 140 feel alike. */
export function foldTempo(bpm: number): number {
  let b = bpm
  while (b < 80) b *= 2
  while (b >= 160) b /= 2
  return b
}

/**
 * The raw feature vector the recommender z-scores across the library (NaN = unknown):
 * [log2 tempo, key cos, key sin (circle of fifths × strength), mode × strength, loudness, energy,
 *  danceability, dynamic complexity, log2 centroid, flatness, MFCC 1–12].
 */
export const VECTOR_LENGTH = 22
/** below this beat confidence the tempo is a guess (ambient, speech, drones): left out of the vector */
export const MIN_TEMPO_CONFIDENCE = 0.1

export function featureVector(f: AudioFeatures): Float32Array {
  const v = new Float32Array(VECTOR_LENGTH)
  v[0] = f.bpm != null && f.bpmConfidence >= MIN_TEMPO_CONFIDENCE ? Math.log2(foldTempo(f.bpm)) : NaN
  if (f.key != null) {
    const tonic = KEYS.indexOf(f.key as (typeof KEYS)[number])
    // minor keys sit with their relative major on the circle of fifths
    const major = f.scale === 'minor' ? (tonic + 3) % 12 : tonic
    const angle = (2 * Math.PI * ((major * 7) % 12)) / 12
    v[1] = Math.cos(angle) * f.keyStrength
    v[2] = Math.sin(angle) * f.keyStrength
    v[3] = (f.scale === 'major' ? 1 : -1) * f.keyStrength
  } else {
    v[1] = v[2] = v[3] = NaN
  }
  v[4] = f.loudness
  v[5] = f.energy
  v[6] = f.danceability
  v[7] = f.dynamicComplexity
  v[8] = f.spectralCentroid > 0 ? Math.log2(f.spectralCentroid) : NaN
  v[9] = f.spectralFlatness
  for (let i = 1; i < MFCC_COUNT; i++) v[9 + i] = f.mfcc[i] ?? NaN
  return v
}
