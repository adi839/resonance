import type { Outcome } from '../playClassifier'

/**
 * How much the listener likes each track (ARCHITECTURE §5.7):
 *   A = Σ w(e) · 2^(−Δt / halfLife) + 3 · liked, then × (0.6 + 0.8 × completion rate); hidden → −∞.
 * Event weights: counted play 0.5 + 0.5 × pct, skip −0.4, early skip −1.0, anything else 0.
 * The recommender (M6) uses a 21-day half-life; "forgotten favourites" use no decay (all-time taste).
 */

export interface AffinityEvent {
  trackId: number
  /** start time, ms epoch */
  at: number
  counted: boolean
  outcome: Outcome
  earlySkip: boolean
  pct: number
}

export interface AffinityOptions {
  /** days; Infinity = no decay */
  halfLifeDays?: number
  liked?: ReadonlySet<number>
  hidden?: ReadonlySet<number>
}

export const HALF_LIFE_DAYS = 21
const DAY = 86_400_000

export function eventWeight(e: Pick<AffinityEvent, 'counted' | 'outcome' | 'earlySkip' | 'pct'>): number {
  if (e.counted) return 0.5 + 0.5 * Math.max(0, Math.min(1, e.pct))
  if (e.outcome === 'skipped') return e.earlySkip ? -1 : -0.4
  return 0
}

export function trackAffinity(events: Iterable<AffinityEvent>, now: number, opts: AffinityOptions = {}): Map<number, number> {
  const half = opts.halfLifeDays ?? HALF_LIFE_DAYS
  const acc = new Map<number, { sum: number; n: number; completed: number }>()
  for (const e of events) {
    let a = acc.get(e.trackId)
    if (!a) acc.set(e.trackId, (a = { sum: 0, n: 0, completed: 0 }))
    const age = Math.max(0, now - e.at) / DAY
    const decay = Number.isFinite(half) ? Math.pow(2, -age / half) : 1
    a.sum += eventWeight(e) * decay
    a.n++
    if (e.outcome === 'completed') a.completed++
  }
  const out = new Map<number, number>()
  for (const [id, a] of acc) out.set(id, affinityFromTotals(a.sum, a.n, a.completed, !!opts.liked?.has(id)))
  for (const id of opts.liked ?? []) if (!out.has(id)) out.set(id, affinityFromTotals(0, 0, 0, true))
  for (const id of opts.hidden ?? []) out.set(id, -Infinity)
  return out
}

/**
 * Affinity from per-track totals: `sum` of (decayed) event weights, `n` events, `completed` of them completed.
 * Lets SQL aggregate the undecayed case (stats: forgotten favourites) without fetching every event.
 */
export function affinityFromTotals(sum: number, n: number, completed: number, liked: boolean): number {
  return (sum + (liked ? 3 : 0)) * (0.6 + 0.8 * (n > 0 ? completed / n : 0))
}

/** SQL twin of `eventWeight` over a play_events row (kept in step by a unit test in stats.test.ts). */
export const EVENT_WEIGHT_SQL =
  "CASE WHEN counted = 1 THEN 0.5 + 0.5 * MIN(1.0, MAX(0.0, pct_listened)) WHEN outcome = 'skipped' THEN (CASE WHEN early_skip = 1 THEN -1.0 ELSE -0.4 END) ELSE 0.0 END"

/** Artist / genre / album affinity: √-damped sum of their tracks' affinities (many lukewarm tracks ≠ one love). */
export function groupAffinity(tracks: ReadonlyMap<number, number>, groupsOf: (trackId: number) => readonly number[]): Map<number, number> {
  const out = new Map<number, number>()
  for (const [id, a] of tracks) {
    if (!Number.isFinite(a)) continue
    const v = Math.sign(a) * Math.sqrt(Math.abs(a))
    for (const g of groupsOf(id)) out.set(g, (out.get(g) ?? 0) + v)
  }
  return out
}
