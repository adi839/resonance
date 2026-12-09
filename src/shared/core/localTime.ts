/**
 * Local calendar arithmetic for listening stats. A play stores its start (UTC ms) and the UTC offset at
 * that moment; shifting by the offset gives a "local epoch" in which whole days are plain divisions.
 */
export const DAY_MS = 86_400_000
export const HOUR_MS = 3_600_000

/** Minutes east of UTC at instant `t` (e.g. +60 for Paris in winter). */
export function tzOffsetMin(t: number): number {
  return -new Date(t).getTimezoneOffset()
}

/** Days since 1970-01-01 in local time. */
export function localDay(t: number, offsetMin = tzOffsetMin(t)): number {
  return Math.floor((t + offsetMin * 60_000) / DAY_MS)
}

/** 'YYYY-MM-DD' of a local day number. */
export function dayToIso(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

/** Calendar parts of a local day number (month 1–12, weekday 0 = Sunday). */
export function dayParts(day: number): { year: number; month: number; date: number; weekday: number } {
  const d = new Date(day * DAY_MS)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, date: d.getUTCDate(), weekday: d.getUTCDay() }
}

/** Local midnight `days` days after the local day containing `t` (negative = before). */
export function localMidnight(t: number, days = 0): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + days)
  return d.getTime()
}

/** Local midnight on the 1st of a month (month 1–12; 13 rolls into the next year). */
export function localMonthStart(year: number, month: number): number {
  return new Date(year, month - 1, 1).getTime()
}

/** Longest and current runs of consecutive days, from sorted distinct day numbers. */
export function streaks(sortedDays: readonly number[], today: number): { current: number; longest: number; longestEnd: number | null } {
  let longest = 0
  let longestEnd: number | null = null
  let run = 0
  for (let i = 0; i < sortedDays.length; i++) {
    run = i > 0 && sortedDays[i] === sortedDays[i - 1] + 1 ? run + 1 : 1
    if (run > longest) {
      longest = run
      longestEnd = sortedDays[i]
    }
  }
  const last = sortedDays[sortedDays.length - 1]
  const current = last != null && (last === today || last === today - 1) ? run : 0
  return { current, longest, longestEnd }
}
