/**
 * k-means with k-means++ seeding and a caller-supplied RNG (deterministic for a given seed), plus the mean
 * silhouette to choose k (ARCHITECTURE §5.7: k ∈ [2, 6] for the Daily Mixes).
 */

export interface KMeansResult {
  k: number
  labels: Int32Array
  centroids: Float64Array[]
  inertia: number
}

function dist2(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    s += d * d
  }
  return s
}

export function kmeans(points: readonly ArrayLike<number>[], k: number, rng: () => number, maxIter = 60): KMeansResult {
  const n = points.length
  const dims = n ? points[0].length : 0
  const kk = Math.max(1, Math.min(k, n))
  const centroids: Float64Array[] = []
  if (n === 0) return { k: 0, labels: new Int32Array(0), centroids, inertia: 0 }

  // k-means++: the first centre at random, then each next one with probability ∝ D²
  centroids.push(Float64Array.from(points[Math.floor(rng() * n)]))
  const d2 = new Float64Array(n).fill(Infinity)
  while (centroids.length < kk) {
    const last = centroids[centroids.length - 1]
    let total = 0
    for (let i = 0; i < n; i++) {
      d2[i] = Math.min(d2[i], dist2(points[i], last))
      total += d2[i]
    }
    if (total <= 0) {
      // every point sits on a centre already: take any unused point
      centroids.push(Float64Array.from(points[centroids.length % n]))
      continue
    }
    let r = rng() * total
    let pick = n - 1
    for (let i = 0; i < n; i++) {
      r -= d2[i]
      if (r <= 0) {
        pick = i
        break
      }
    }
    centroids.push(Float64Array.from(points[pick]))
  }

  const labels = new Int32Array(n).fill(-1)
  let inertia = 0
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false
    inertia = 0
    for (let i = 0; i < n; i++) {
      let best = 0
      let bestD = Infinity
      for (let c = 0; c < kk; c++) {
        const d = dist2(points[i], centroids[c])
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      inertia += bestD
      if (labels[i] !== best) {
        labels[i] = best
        changed = true
      }
    }
    if (!changed && iter > 0) break
    const sums = Array.from({ length: kk }, () => new Float64Array(dims))
    const counts = new Int32Array(kk)
    for (let i = 0; i < n; i++) {
      const s = sums[labels[i]]
      const p = points[i]
      for (let j = 0; j < dims; j++) s[j] += p[j]
      counts[labels[i]]++
    }
    for (let c = 0; c < kk; c++) {
      if (counts[c] === 0) {
        // an empty cluster takes the point farthest from its centre
        let far = 0
        let farD = -1
        for (let i = 0; i < n; i++) {
          const d = dist2(points[i], centroids[labels[i]])
          if (d > farD) {
            farD = d
            far = i
          }
        }
        centroids[c] = Float64Array.from(points[far])
        labels[far] = c
        continue
      }
      for (let j = 0; j < dims; j++) centroids[c][j] = sums[c][j] / counts[c]
    }
  }
  return { k: kk, labels, centroids, inertia }
}

/** Mean silhouette in [−1, 1] (O(n²): fine for the few hundred songs clustered here). */
export function silhouette(points: readonly ArrayLike<number>[], labels: Int32Array, k: number): number {
  const n = points.length
  if (k < 2 || n <= k) return 0
  const size = new Int32Array(k)
  for (let i = 0; i < n; i++) size[labels[i]]++
  let total = 0
  const perCluster = new Float64Array(k)
  for (let i = 0; i < n; i++) {
    perCluster.fill(0)
    for (let j = 0; j < n; j++) {
      if (i !== j) perCluster[labels[j]] += Math.sqrt(dist2(points[i], points[j]))
    }
    const own = labels[i]
    if (size[own] <= 1) continue // a singleton scores 0
    const a = perCluster[own] / (size[own] - 1)
    let b = Infinity
    for (let c = 0; c < k; c++) if (c !== own && size[c] > 0) b = Math.min(b, perCluster[c] / size[c])
    const m = Math.max(a, b)
    total += m > 0 && Number.isFinite(b) ? (b - a) / m : 0
  }
  return total / n
}

/** Try every k in [kMin, kMax] and keep the clustering with the best silhouette (ties → fewer clusters). */
export function bestKMeans(points: readonly ArrayLike<number>[], rng: () => number, kMin = 2, kMax = 6): KMeansResult & { silhouette: number } {
  const n = points.length
  const hi = Math.min(kMax, n - 1)
  if (n < 2 || hi < kMin) {
    const r = kmeans(points, 1, rng)
    return { ...r, silhouette: 0 }
  }
  let best: (KMeansResult & { silhouette: number }) | null = null
  for (let k = kMin; k <= hi; k++) {
    const r = kmeans(points, k, rng)
    const s = silhouette(points, r.labels, r.k)
    if (!best || s > best.silhouette + 1e-9) best = { ...r, silhouette: s }
  }
  return best!
}
