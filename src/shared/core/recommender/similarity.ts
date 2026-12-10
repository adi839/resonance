import { VECTOR_LENGTH } from '../audioFeatures'
import type { CoOccurrence } from './cooccurrence'

/**
 * Track similarity (ARCHITECTURE §5.7): S = Σ wᵢ·sᵢ / Σ wᵢ over the components available for the pair.
 * - meta (0.30): a shared credited artist 0.6, else the same album artist 0.4; + 0.3 × genre Jaccard
 *   + 0.1 × exp(−|Δyear| / 5); capped at 1. Always available.
 * - co (0.35): co-listening NPMI; available when both songs have co-listening data.
 * - audio (0.25): cosine of weighted, z-scored feature vectors (negative → 0); when both are analysed.
 * - online (0.10): Last.fm artist similarity matched to local artists, or 0.6 × the Jaccard of the artists'
 *   Last.fm tags if that is higher; when either artist has similar-artist data or both have tags.
 */

/** what a full tag overlap is worth next to Last.fm calling two artists similar */
const TAG_WEIGHT = 0.6

export interface RecTrack {
  id: number
  /** every credited artist of the song */
  artistIds: readonly number[]
  albumArtistId: number | null
  albumId: number | null
  genreIds: readonly number[]
  year: number | null
}

export interface SimilarityParts {
  meta: number
  co?: number
  audio?: number
  online?: number
}

export interface Neighbor {
  id: number
  score: number
  parts: SimilarityParts
}

export const WEIGHTS = { meta: 0.3, co: 0.35, audio: 0.25, online: 0.1 } as const

/**
 * Per-dimension weights of the feature vector (see `featureVector`): tempo, key (cos, sin), mode, loudness,
 * energy, danceability, dynamics, brightness, flatness, then 12 timbre coefficients that share one weight.
 */
const DIM_WEIGHTS = [1, 0.5, 0.5, 0.3, 0.8, 1, 0.8, 0.5, 1, 0.6, ...new Array<number>(12).fill(0.4)]

export interface SimilarityInputs {
  tracks: readonly RecTrack[]
  /** raw feature vectors (`featureVector`), NaN = unknown */
  features?: ReadonlyMap<number, Float32Array>
  co?: CoOccurrence | null
  /** artist → artist → match in [0, 1], both directions */
  artistSimilar?: ReadonlyMap<number, ReadonlyMap<number, number>>
  /** artist → Last.fm top tags */
  artistTags?: ReadonlyMap<number, readonly string[]>
}

export class SimilarityModel {
  readonly byId = new Map<number, RecTrack>()
  readonly ids: number[]
  private z = new Map<number, Float32Array>()
  private co: CoOccurrence | null
  private artistSimilar: ReadonlyMap<number, ReadonlyMap<number, number>>
  /** song → the tags of its artists (only songs that have some) */
  private tags = new Map<number, string[]>()

  constructor(inputs: SimilarityInputs) {
    for (const t of inputs.tracks) this.byId.set(t.id, t)
    this.ids = inputs.tracks.map((t) => t.id)
    this.co = inputs.co ?? null
    this.artistSimilar = inputs.artistSimilar ?? new Map()
    if (inputs.artistTags?.size) {
      for (const t of inputs.tracks) {
        const set = new Set<string>()
        for (const a of t.artistIds) for (const tag of inputs.artistTags.get(a) ?? []) set.add(tag)
        if (set.size) this.tags.set(t.id, [...set])
      }
    }
    if (inputs.features?.size) this.standardise(inputs.features)
  }

  /** z-score every dimension over the analysed songs, weight it, and normalise each vector to unit length */
  private standardise(features: ReadonlyMap<number, Float32Array>): void {
    const dims = VECTOR_LENGTH
    const sum = new Float64Array(dims)
    const sq = new Float64Array(dims)
    const n = new Float64Array(dims)
    for (const [id, v] of features) {
      if (!this.byId.has(id) || v.length !== dims) continue
      for (let i = 0; i < dims; i++) {
        const x = v[i]
        if (!Number.isFinite(x)) continue
        sum[i] += x
        sq[i] += x * x
        n[i]++
      }
    }
    const mean = new Float64Array(dims)
    const std = new Float64Array(dims)
    for (let i = 0; i < dims; i++) {
      mean[i] = n[i] > 0 ? sum[i] / n[i] : 0
      const variance = n[i] > 1 ? sq[i] / n[i] - mean[i] * mean[i] : 0
      std[i] = variance > 1e-12 ? Math.sqrt(variance) : 0
    }
    for (const [id, v] of features) {
      if (!this.byId.has(id) || v.length !== dims) continue
      const out = new Float32Array(dims)
      let norm = 0
      for (let i = 0; i < dims; i++) {
        const x = v[i]
        const zi = Number.isFinite(x) && std[i] > 0 ? ((x - mean[i]) / std[i]) * Math.sqrt(DIM_WEIGHTS[i]) : 0
        out[i] = zi
        norm += zi * zi
      }
      if (norm <= 1e-12) continue
      const k = 1 / Math.sqrt(norm)
      for (let i = 0; i < dims; i++) out[i] *= k
      this.z.set(id, out)
    }
  }

  get analysed(): number {
    return this.z.size
  }

  /** unit-length weighted z-vector of a song (for clustering), if it was analysed */
  audioVector(id: number): Float32Array | undefined {
    return this.z.get(id)
  }

  meta(a: RecTrack, b: RecTrack): number {
    let artist = 0
    if (a.artistIds.some((x) => b.artistIds.includes(x))) artist = 0.6
    else if (a.albumArtistId != null && a.albumArtistId === b.albumArtistId) artist = 0.4
    let genre = 0
    if (a.genreIds.length && b.genreIds.length) {
      let inter = 0
      for (const g of a.genreIds) if (b.genreIds.includes(g)) inter++
      genre = inter / (a.genreIds.length + b.genreIds.length - inter)
    }
    const year = a.year != null && b.year != null ? Math.exp(-Math.abs(a.year - b.year) / 5) : 0
    return Math.min(1, artist + 0.3 * genre + 0.1 * year)
  }

  audio(a: number, b: number): number | undefined {
    const va = this.z.get(a)
    const vb = this.z.get(b)
    if (!va || !vb) return undefined
    let dot = 0
    for (let i = 0; i < va.length; i++) dot += va[i] * vb[i]
    return Math.max(0, Math.min(1, dot))
  }

  online(a: RecTrack, b: RecTrack): number | undefined {
    let known = false
    let best = 0
    for (const x of a.artistIds) {
      const m = this.artistSimilar.get(x)
      if (!m) continue
      known = true
      for (const y of b.artistIds) best = Math.max(best, m.get(y) ?? 0)
    }
    if (!known) {
      for (const y of b.artistIds) {
        const m = this.artistSimilar.get(y)
        if (!m) continue
        known = true
        for (const x of a.artistIds) best = Math.max(best, m.get(x) ?? 0)
      }
    }
    const ta = this.tags.get(a.id)
    const tb = ta && this.tags.get(b.id)
    if (ta && tb) {
      known = true
      let inter = 0
      for (const t of ta) if (tb.includes(t)) inter++
      best = Math.max(best, (TAG_WEIGHT * inter) / (ta.length + tb.length - inter))
    }
    return known ? best : undefined
  }

  /** Similarity of two songs with the parts behind it; null when either is unknown or they are the same. */
  score(aId: number, bId: number): Neighbor | null {
    if (aId === bId) return null
    const a = this.byId.get(aId)
    const b = this.byId.get(bId)
    if (!a || !b) return null
    const parts: SimilarityParts = { meta: this.meta(a, b) }
    let num = WEIGHTS.meta * parts.meta
    let den = WEIGHTS.meta
    if (this.co && this.co.has(aId) && this.co.has(bId)) {
      parts.co = this.co.get(aId, bId)
      num += WEIGHTS.co * parts.co
      den += WEIGHTS.co
    }
    const audio = this.audio(aId, bId)
    if (audio !== undefined) {
      parts.audio = audio
      num += WEIGHTS.audio * audio
      den += WEIGHTS.audio
    }
    const online = this.online(a, b)
    if (online !== undefined) {
      parts.online = online
      num += WEIGHTS.online * online
      den += WEIGHTS.online
    }
    return { id: bId, score: num / den, parts }
  }

  /** The `limit` most similar songs to `seed` among `candidates` (default: the whole library). */
  neighbors(seed: number, limit: number, candidates: Iterable<number> = this.ids, keep?: (id: number) => boolean): Neighbor[] {
    const top: Neighbor[] = []
    let floor = -Infinity
    for (const id of candidates) {
      if (id === seed || (keep && !keep(id))) continue
      const n = this.score(seed, id)
      if (!n || n.score <= 0) continue
      if (top.length >= limit && n.score <= floor) continue
      top.push(n)
      if (top.length > limit * 2) {
        top.sort((x, y) => y.score - x.score || x.id - y.id)
        top.length = limit
        floor = top[limit - 1].score
      }
    }
    top.sort((x, y) => y.score - x.score || x.id - y.id)
    if (top.length > limit) top.length = limit
    return top
  }
}
