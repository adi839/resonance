import { useEffect, useRef, useState } from 'react'
import { getLocale } from '@shared/i18n'
import type { StatsOverview, StatsRange, WrappedPeriod } from '@shared/types'

const api = window.resonance

/** A play was logged or history cleared: everything fetched before is stale. */
let generation = 0
const listeners = new Set<() => void>()
api.history.onChanged(() => {
  generation++
  for (const l of listeners) l()
})

/** Re-run `fn` (debounced) whenever the history changes, while the calling component is mounted. */
export function useHistoryChanged(fn: () => void, debounceMs = 1200): void {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const l = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => ref.current(), debounceMs)
    }
    listeners.add(l)
    return () => {
      listeners.delete(l)
      if (timer) clearTimeout(timer)
    }
  }, [debounceMs])
}

const overviewCache = new Map<StatsRange, { gen: number; data: StatsOverview }>()

/**
 * Stats for a range. Shows the cached result at once, refetches when it is stale, and keeps the
 * previous numbers on screen while a new range loads (`stale` = true then; the page dims them).
 */
export function useStatsOverview(range: StatsRange): { data: StatsOverview | null; stale: boolean; error: boolean } {
  const [state, setState] = useState<{ data: StatsOverview | null; for: StatsRange | null; error: boolean }>(() => {
    const c = overviewCache.get(range)
    return { data: c?.data ?? null, for: c ? range : null, error: false }
  })
  const [tick, setTick] = useState(0)
  useHistoryChanged(() => setTick((n) => n + 1))

  useEffect(() => {
    const cached = overviewCache.get(range)
    if (cached) setState({ data: cached.data, for: range, error: false })
    if (cached && cached.gen === generation) return
    let alive = true
    const gen = generation
    api.stats
      .overview(range)
      .then((data) => {
        overviewCache.set(range, { gen, data })
        if (alive) setState({ data, for: range, error: false })
      })
      .catch((err) => {
        console.warn('[stats] overview failed', err)
        if (alive) setState((s) => ({ ...s, error: true }))
      })
    return () => {
      alive = false
    }
  }, [range, tick])

  return { data: state.data, stale: state.for !== range, error: state.error }
}

export function useWrappedPeriods(): WrappedPeriod[] | null {
  const [periods, setPeriods] = useState<WrappedPeriod[] | null>(null)
  const [tick, setTick] = useState(0)
  useHistoryChanged(() => setTick((n) => n + 1), 3000)
  useEffect(() => {
    let alive = true
    api.stats
      .periods()
      .then((p) => alive && setPeriods(p))
      .catch(() => alive && setPeriods([]))
    return () => {
      alive = false
    }
  }, [tick])
  return periods
}

/* ───────── formatting ───────── */

export const minutesOf = (ms: number): number => Math.round(ms / 60_000)

export function formatNumber(n: number): string {
  return n.toLocaleString(getLocale())
}

/** Axis ticks: 950 / 1.2K / 12K */
export function formatCompact(n: number): string {
  return n < 10_000 ? n.toLocaleString(getLocale()) : new Intl.NumberFormat(getLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/** 'YYYY-MM-DD' → a local Date at noon (safe from DST edges). */
export function isoToDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d, 12)
}

export function formatDay(iso: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }): string {
  return isoToDate(iso).toLocaleDateString(getLocale(), opts)
}

export function formatHour(h: number): string {
  return new Date(2020, 0, 1, h).toLocaleTimeString(getLocale(), { hour: 'numeric' })
}

export function weekdayName(wd: number, style: 'long' | 'short' = 'long'): string {
  // 2020-01-05 was a Sunday
  return new Date(2020, 0, 5 + wd, 12).toLocaleDateString(getLocale(), { weekday: style })
}

/** First day of the week for the system locale (0 = Sunday), Monday when unknown. */
export function firstWeekday(): number {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
    const info = loc.getWeekInfo?.() ?? loc.weekInfo
    if (info) return info.firstDay % 7
  } catch {
    /* older engines */
  }
  return 1
}

/** Round chart maxima to clean ticks: 0, step, 2·step… with 3–5 ticks. */
export function niceTicks(max: number, target = 4): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag
  const ticks: number[] = []
  for (let v = 0; v <= max + step * 0.999; v += step) ticks.push(Math.round(v * 1000) / 1000)
  return ticks
}
