/**
 * Shuffle that feels random to people (ARCHITECTURE §5.2, DECISIONS D29):
 * artist spread → nested album spread → ±20 % jitter → repair pass → freshness pick.
 * Everything is driven by a seeded PRNG so a shuffle can be reproduced from (seed, input).
 */

export type Rng = () => number

/** mulberry32: tiny, fast, good enough statistical quality for shuffling. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Plain uniform permutation (the baseline the spread is compared against in tests). */
export function fisherYates<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

export interface SpreadOptions<T> {
  artistKey: (item: T) => string
  /** When set, an artist's songs are spread by album too, so one album's songs don't bunch up. */
  albumKey?: (item: T) => string
  /** Random displacement as a fraction of the group spacing (default 0.2). */
  jitter?: number
  /** How far ahead the repair pass looks for a swap partner (bounds it to O(n·window)). */
  repairWindow?: number
}

/**
 * Spread items so the same artist is evenly distributed:
 * each artist group of n songs gets positions offset + i/n (± jitter), then everything is merged by position.
 */
export function artistSpread<T>(items: readonly T[], rng: Rng, opts: SpreadOptions<T>): T[] {
  if (items.length <= 1) return [...items]
  const jitter = opts.jitter ?? 0.2
  const groups = new Map<string, T[]>()
  for (const it of items) {
    const k = opts.artistKey(it)
    const g = groups.get(k)
    if (g) g.push(it)
    else groups.set(k, [it])
  }

  const placed: { item: T; pos: number; tie: number }[] = []
  for (const group of groups.values()) {
    const ordered =
      opts.albumKey && group.length > 2
        ? artistSpread(group, rng, { artistKey: opts.albumKey, jitter, repairWindow: opts.repairWindow })
        : fisherYates(group, rng)
    const n = ordered.length
    const spacing = 1 / n
    const offset = rng() * spacing
    for (let i = 0; i < n; i++) {
      const raw = offset + i * spacing + (rng() * 2 - 1) * jitter * spacing
      placed.push({ item: ordered[i], pos: Math.min(Math.max(raw, 0), 0.999999999), tie: rng() })
    }
  }
  placed.sort((a, b) => a.pos - b.pos || a.tie - b.tie)
  const out = placed.map((p) => p.item)
  repairAdjacent(out, opts.artistKey, opts.repairWindow ?? 64)
  return out
}

/**
 * For every adjacent same-key pair, swap the second item with the nearest later item that
 * doesn't create a new adjacency at either end. Best effort: a library that is 80 % one artist
 * can't avoid repeats entirely.
 */
function repairAdjacent<T>(arr: T[], key: (t: T) => string, window: number): void {
  for (let i = 1; i < arr.length; i++) {
    const prev = key(arr[i - 1])
    const ki = key(arr[i])
    if (ki !== prev) continue
    const limit = Math.min(arr.length - 1, i + window)
    for (let j = i + 1; j <= limit; j++) {
      const kj = key(arr[j])
      if (kj === prev) continue
      // arr[j] lands at i: its right neighbour is arr[i+1], unless j === i+1 (then it's arr[i] itself)
      if (j !== i + 1 && i + 1 < arr.length && kj === key(arr[i + 1])) continue
      // arr[i] lands at j: neither neighbour may share its key
      const left = j - 1 === i ? kj : key(arr[j - 1])
      const right = j + 1 < arr.length ? key(arr[j + 1]) : null
      if (left === ki || right === ki) continue
      const tmp = arr[i]
      arr[i] = arr[j]
      arr[j] = tmp
      break
    }
  }
}

export interface ShuffleOptions<T> extends SpreadOptions<T> {
  /** Recently played items are pushed out of the first slots when possible. */
  isRecent?: (item: T) => boolean
  /** Number of candidate shuffles for the freshness pick (default 4). */
  candidates?: number
}

/** Artist spread + freshness pick: of N candidate shuffles keep the one with the fewest recent plays in its first 10 slots. */
export function smartShuffle<T>(items: readonly T[], rng: Rng, opts: ShuffleOptions<T>): T[] {
  const n = opts.candidates ?? 4
  const isRecent = opts.isRecent
  if (!isRecent || n <= 1 || items.length <= 1) return artistSpread(items, rng, opts)
  let best: T[] | null = null
  let bestScore = Infinity
  for (let c = 0; c < n; c++) {
    const cand = artistSpread(items, rng, opts)
    let score = 0
    for (let i = 0; i < Math.min(10, cand.length); i++) if (isRecent(cand[i])) score++
    if (score < bestScore) {
      best = cand
      bestScore = score
      if (score === 0) break
    }
  }
  return best!
}
