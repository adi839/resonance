/**
 * Co-listening (ARCHITECTURE §5.7): songs played close together in the same session are related.
 * Pairs within distance ≤ 3 of each other count 1/d; the score is NPMI (normalised pointwise mutual
 * information) with context-distribution smoothing α = 0.75, clipped to [0, 1], and only for pairs seen
 * together at least twice. Symmetric. Input sequences hold only "positive" plays (counted or completed);
 * a skip right after a song is not evidence that the two belong together.
 */

export interface CoOccurrenceOptions {
  window?: number
  minCount?: number
  alpha?: number
}

export interface CoOccurrence {
  /** NPMI in [0, 1]; 0 when the pair was not seen together (enough) */
  get(a: number, b: number): number
  /** related songs with their score (only pairs that passed the thresholds) */
  neighbors(a: number): ReadonlyMap<number, number>
  /** the song appears in at least one counted pair (co-listening can say something about it) */
  has(a: number): boolean
  /** number of scored pairs (each unordered pair once) */
  readonly pairs: number
}

const EMPTY: ReadonlyMap<number, number> = new Map()

export function buildCoOccurrence(sessions: Iterable<readonly number[]>, opts: CoOccurrenceOptions = {}): CoOccurrence {
  const window = opts.window ?? 3
  const minCount = opts.minCount ?? 2
  const alpha = opts.alpha ?? 0.75
  /** a → b → [weighted count, raw count]; stored for both orders */
  const pair = new Map<number, Map<number, [number, number]>>()
  const bump = (a: number, b: number, w: number): void => {
    let m = pair.get(a)
    if (!m) pair.set(a, (m = new Map()))
    const v = m.get(b)
    if (v) {
      v[0] += w
      v[1] += 1
    } else m.set(b, [w, 1])
  }
  for (const seq of sessions) {
    for (let i = 0; i < seq.length; i++) {
      for (let d = 1; d <= window && i + d < seq.length; d++) {
        const a = seq[i]
        const b = seq[i + d]
        if (a === b) continue
        bump(a, b, 1 / d)
        bump(b, a, 1 / d)
      }
    }
  }

  // marginals over the weighted pair counts
  const marginal = new Map<number, number>()
  let total = 0
  for (const [a, m] of pair) {
    let s = 0
    for (const v of m.values()) s += v[0]
    marginal.set(a, s)
    total += s
  }
  let smoothTotal = 0
  for (const c of marginal.values()) smoothTotal += c ** alpha

  const scores = new Map<number, Map<number, number>>()
  let pairs = 0
  if (total > 0) {
    for (const [a, m] of pair) {
      const pa = (marginal.get(a)! ** alpha) / smoothTotal
      for (const [b, [w, n]] of m) {
        if (n < minCount || b < a) continue
        const pb = (marginal.get(b)! ** alpha) / smoothTotal
        const pab = w / total
        if (pab >= 1) continue
        const npmi = Math.log(pab / (pa * pb)) / -Math.log(pab)
        const s = Math.max(0, Math.min(1, npmi))
        if (s <= 0) continue
        let ma = scores.get(a)
        if (!ma) scores.set(a, (ma = new Map()))
        let mb = scores.get(b)
        if (!mb) scores.set(b, (mb = new Map()))
        ma.set(b, s)
        mb.set(a, s)
        pairs++
      }
    }
  }

  return {
    get: (a, b) => scores.get(a)?.get(b) ?? 0,
    neighbors: (a) => scores.get(a) ?? EMPTY,
    has: (a) => pair.has(a),
    pairs
  }
}

/**
 * Split an ordered play log into sessions of positive plays: the log's own session ids, and a new session
 * after any gap of more than `gapMs` (default 30 min) between starts.
 */
export function sessionSequences(
  plays: Iterable<{ trackId: number; sessionId: number; at: number; positive: boolean }>,
  gapMs = 30 * 60_000
): number[][] {
  const out: number[][] = []
  let cur: number[] = []
  let lastSession = -1
  let lastAt = -Infinity
  for (const p of plays) {
    if (p.sessionId !== lastSession || p.at - lastAt > gapMs) {
      if (cur.length > 1) out.push(cur)
      cur = []
    }
    lastSession = p.sessionId
    lastAt = p.at
    if (p.positive) cur.push(p.trackId)
  }
  if (cur.length > 1) out.push(cur)
  return out
}
