import type { Palette } from '../types'

/**
 * Vibrant-style palette extraction from raw RGB(A) pixels.
 * 1. Quantise with k-means (k = 12, deterministic init) on the pixel cloud.
 * 2. Score each swatch against the six Vibrant targets (HSL saturation/lightness windows).
 * 3. Pick the best swatch per target (each swatch used once) and the most populous as `dominant`.
 */

interface Swatch {
  r: number
  g: number
  b: number
  population: number
  h: number
  s: number
  l: number
}

interface Target {
  key: keyof Palette
  minL: number
  targetL: number
  maxL: number
  minS: number
  targetS: number
  maxS: number
}

const TARGETS: Target[] = [
  { key: 'vibrant', minL: 0.3, targetL: 0.5, maxL: 0.7, minS: 0.35, targetS: 1, maxS: 1 },
  { key: 'darkVibrant', minL: 0, targetL: 0.26, maxL: 0.45, minS: 0.35, targetS: 1, maxS: 1 },
  { key: 'lightVibrant', minL: 0.55, targetL: 0.74, maxL: 1, minS: 0.35, targetS: 1, maxS: 1 },
  { key: 'muted', minL: 0.3, targetL: 0.5, maxL: 0.7, minS: 0, targetS: 0.3, maxS: 0.4 },
  { key: 'darkMuted', minL: 0, targetL: 0.26, maxL: 0.45, minS: 0, targetS: 0.3, maxS: 0.4 },
  { key: 'lightMuted', minL: 0.55, targetL: 0.74, maxL: 1, minS: 0, targetS: 0.3, maxS: 0.4 }
]

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h / 6, s, l]
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)].map((v) => Math.round(v * 255)) as [
    number,
    number,
    number
  ]
}

export function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')
}

function kmeans(points: Float32Array, n: number, k: number, iterations = 12): Swatch[] {
  if (n === 0) return []
  k = Math.min(k, n)
  // deterministic init: sort indices by luma, take evenly spaced points
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    const la = points[a * 3] * 0.299 + points[a * 3 + 1] * 0.587 + points[a * 3 + 2] * 0.114
    const lb = points[b * 3] * 0.299 + points[b * 3 + 1] * 0.587 + points[b * 3 + 2] * 0.114
    return la - lb
  })
  const centers = new Float32Array(k * 3)
  for (let c = 0; c < k; c++) {
    const idx = order[Math.floor(((c + 0.5) / k) * n)]
    centers[c * 3] = points[idx * 3]
    centers[c * 3 + 1] = points[idx * 3 + 1]
    centers[c * 3 + 2] = points[idx * 3 + 2]
  }
  const assign = new Int32Array(n)
  const sums = new Float64Array(k * 3)
  const counts = new Int32Array(k)
  for (let it = 0; it < iterations; it++) {
    sums.fill(0)
    counts.fill(0)
    for (let i = 0; i < n; i++) {
      const r = points[i * 3]
      const g = points[i * 3 + 1]
      const b = points[i * 3 + 2]
      let best = 0
      let bestD = Infinity
      for (let c = 0; c < k; c++) {
        const dr = r - centers[c * 3]
        const dg = g - centers[c * 3 + 1]
        const db = b - centers[c * 3 + 2]
        const d = dr * dr + dg * dg + db * db
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      assign[i] = best
      sums[best * 3] += r
      sums[best * 3 + 1] += g
      sums[best * 3 + 2] += b
      counts[best]++
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) continue
      centers[c * 3] = sums[c * 3] / counts[c]
      centers[c * 3 + 1] = sums[c * 3 + 1] / counts[c]
      centers[c * 3 + 2] = sums[c * 3 + 2] / counts[c]
    }
  }
  const swatches: Swatch[] = []
  for (let c = 0; c < k; c++) {
    if (counts[c] === 0) continue
    const r = centers[c * 3]
    const g = centers[c * 3 + 1]
    const b = centers[c * 3 + 2]
    const [h, s, l] = rgbToHsl(r, g, b)
    swatches.push({ r, g, b, population: counts[c], h, s, l })
  }
  return swatches
}

/**
 * @param pixels raw interleaved pixel bytes
 * @param channels 3 (RGB) or 4 (RGBA; transparent pixels are skipped)
 */
export function computePalette(pixels: Uint8Array, channels: 3 | 4 = 3): Palette {
  const total = Math.floor(pixels.length / channels)
  const pts = new Float32Array(total * 3)
  let n = 0
  for (let i = 0; i < total; i++) {
    const o = i * channels
    if (channels === 4 && pixels[o + 3] < 125) continue
    pts[n * 3] = pixels[o]
    pts[n * 3 + 1] = pixels[o + 1]
    pts[n * 3 + 2] = pixels[o + 2]
    n++
  }
  const swatches = kmeans(pts, n, 12)
  if (swatches.length === 0) return {}

  const maxPop = Math.max(...swatches.map((s) => s.population))
  const used = new Set<Swatch>()
  const palette: Palette = {}
  for (const t of TARGETS) {
    let best: Swatch | null = null
    let bestScore = -Infinity
    for (const sw of swatches) {
      if (used.has(sw)) continue
      if (sw.s < t.minS || sw.s > t.maxS || sw.l < t.minL || sw.l > t.maxL) continue
      const score =
        (1 - Math.abs(sw.s - t.targetS)) * 3 + (1 - Math.abs(sw.l - t.targetL)) * 6.5 + (sw.population / maxPop) * 0.5
      if (score > bestScore) {
        bestScore = score
        best = sw
      }
    }
    if (best) {
      used.add(best)
      palette[t.key] = toHex(best.r, best.g, best.b)
    }
  }
  const dominant = swatches.reduce((a, b) => (b.population > a.population ? b : a))
  palette.dominant = toHex(dominant.r, dominant.g, dominant.b)

  // fill missing vibrant variants from the most saturated swatch so theming always has an accent
  const base = palette.vibrant ? null : swatches.reduce((a, b) => (b.s * b.population > a.s * a.population ? b : a))
  if (base) {
    const [r, g, b] = hslToRgb(base.h, Math.max(base.s, 0.35), 0.5)
    palette.vibrant = toHex(r, g, b)
  }
  if (!palette.darkVibrant) {
    const src = swatches.reduce((a, b) => (b.population > a.population ? b : a))
    const [r, g, b] = hslToRgb(src.h, Math.max(src.s, 0.2), 0.22)
    palette.darkVibrant = toHex(r, g, b)
  }
  if (!palette.darkMuted) {
    const [r, g, b] = hslToRgb(dominant.h, Math.min(dominant.s, 0.3), 0.18)
    palette.darkMuted = toHex(r, g, b)
  }
  return palette
}
