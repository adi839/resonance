/**
 * What a play event counts as (ARCHITECTURE §5.3, D35):
 *  - counted once the time actually heard reaches min(30 s, 50 % of the track);
 *  - skipped when the user moved on (next / prev / picked another track) before that; an early skip is < 10 s;
 *  - completed when it was counted and either ended naturally or ≥ 90 % was heard; otherwise partial.
 * Stopping or quitting before the threshold is partial, not a skip: the user didn't reject the song.
 */

export type EndReason = 'ended' | 'next' | 'prev' | 'select' | 'stop' | 'quit'
export type Outcome = 'completed' | 'partial' | 'skipped'

export const COUNT_AFTER_MS = 30_000
export const EARLY_SKIP_MS = 10_000
export const COMPLETE_PCT = 0.9

export interface Classification {
  counted: boolean
  outcome: Outcome
  earlySkip: boolean
  /** share of the track heard, 0–1 */
  pct: number
}

const MOVED_ON: ReadonlySet<EndReason> = new Set(['next', 'prev', 'select'])

export function countThreshold(durationMs: number): number {
  return durationMs > 0 ? Math.min(COUNT_AFTER_MS, 0.5 * durationMs) : COUNT_AFTER_MS
}

export function classify({ msListened, durationMs, endReason }: { msListened: number; durationMs: number; endReason: EndReason }): Classification {
  const ms = Math.max(0, msListened)
  const pct = durationMs > 0 ? Math.min(1, ms / durationMs) : 0
  const counted = ms >= countThreshold(durationMs)
  let outcome: Outcome
  if (counted) outcome = endReason === 'ended' || pct >= COMPLETE_PCT ? 'completed' : 'partial'
  else outcome = MOVED_ON.has(endReason) ? 'skipped' : 'partial'
  return { counted, outcome, earlySkip: outcome === 'skipped' && ms < EARLY_SKIP_MS, pct }
}
