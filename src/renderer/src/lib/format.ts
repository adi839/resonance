import { getLocale, t } from '@shared/i18n'

/** 215000 → "3:35", 3725000 → "1:02:05" */
export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms < 0 || !Number.isFinite(ms)) return '0:00'
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

/** Long form for headers: "1 hr 12 min" / "38 min" */
export function formatLongDuration(ms: number): string {
  const totalMin = Math.round(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h > 0 ? t('time.hoursMinutes', { h, m }) : t('time.minutes', { m })
}

/** 1.2 MB, 340 KB, 2.4 GB (decimal units, as Windows Explorer shows sizes in its status bar) */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1000) return `${Math.max(0, Math.round(bytes || 0))} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1000
  let i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, '')} ${units[i]}`
}

export function formatRelative(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return ''
  const diff = Math.max(0, now - ts)
  const min = Math.floor(diff / 60000)
  if (min < 1) return t('time.justNow')
  if (min < 60) return t('time.minutesAgo', { count: min })
  const h = Math.floor(min / 60)
  if (h < 24) return t('time.hoursAgo', { count: h })
  const d = Math.floor(h / 24)
  if (d < 30) return t('time.daysAgo', { count: d })
  return new Date(ts).toLocaleDateString(getLocale(), { year: 'numeric', month: 'short', day: 'numeric' })
}

export function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(getLocale(), { year: 'numeric', month: 'short', day: 'numeric' })
}
