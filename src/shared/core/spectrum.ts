/**
 * Visualizer maths (ARCHITECTURE §6): group FFT bins into log-spaced bands so bass, mids and treble get
 * comparable room on screen, then smooth each band (fast attack, slow release) so bars don't flicker.
 */

/** [start, end) bin ranges for `bands` log-spaced bands between fMin and fMax. Every band has at least one bin. */
export function logBands(binCount: number, sampleRate: number, bands: number, fMin = 40, fMax = 16000): [number, number][] {
  const nyquist = sampleRate / 2
  const hzPerBin = nyquist / binCount
  const top = Math.min(fMax, nyquist)
  const out: [number, number][] = []
  let prevEnd = Math.max(1, Math.floor(fMin / hzPerBin))
  for (let i = 0; i < bands; i++) {
    const hi = fMin * Math.pow(top / fMin, (i + 1) / bands)
    let end = Math.min(binCount, Math.round(hi / hzPerBin))
    if (end <= prevEnd) end = Math.min(binCount, prevEnd + 1)
    out.push([prevEnd, end])
    prevEnd = end
  }
  return out
}

/**
 * Band levels 0–1 from byte frequency data. Uses the peak bin of each band (reads better than the mean for
 * narrow treble bands) with a gentle tilt that lifts the highs, which carry less energy in most music.
 */
export function bandLevels(freq: Uint8Array, bands: [number, number][], out: Float32Array): Float32Array {
  const n = bands.length
  for (let i = 0; i < n; i++) {
    const [s, e] = bands[i]
    let peak = 0
    for (let j = s; j < e; j++) if (freq[j] > peak) peak = freq[j]
    const tilt = 0.85 + 0.3 * (i / Math.max(1, n - 1))
    out[i] = Math.min(1, (peak / 255) * tilt)
  }
  return out
}

/** Smooth toward `target`: rise quickly, fall slowly. dt in seconds. */
export function smoothLevels(current: Float32Array, target: Float32Array, dt: number, attack = 0.04, release = 0.25): void {
  const a = 1 - Math.exp(-dt / attack)
  const r = 1 - Math.exp(-dt / release)
  for (let i = 0; i < current.length; i++) {
    const t = target[i]
    current[i] += (t - current[i]) * (t > current[i] ? a : r)
  }
}
