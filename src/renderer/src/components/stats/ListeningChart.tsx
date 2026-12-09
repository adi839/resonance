import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import type { StatsOverview } from '@shared/types'
import { formatCompact, formatDay, formatNumber, isoToDate, minutesOf, niceTicks } from '../../lib/stats'
import { getLocale } from '@shared/i18n'
import { ChartTooltip, DataTable, useWidth } from './ChartBits'

const H = 184
const AXIS_X = 26
const PAD_TOP = 22
const AXIS_Y_W = 44
const BAR_MAX = 24
const GAP = 2

function bucketLabel(start: string, unit: StatsOverview['seriesUnit']): string {
  if (unit === 'day') return formatDay(start, { weekday: 'short', month: 'short', day: 'numeric' })
  if (unit === 'week') return t('stats.weekOf', { date: formatDay(start) })
  return isoToDate(start).toLocaleDateString(getLocale(), { month: 'long', year: 'numeric' })
}

function tickLabel(start: string, unit: StatsOverview['seriesUnit'], i: number): string {
  if (unit === 'month') {
    const d = isoToDate(start)
    return d.getMonth() === 0 || i === 0 ? d.toLocaleDateString(getLocale(), { month: 'short', year: 'numeric' }) : d.toLocaleDateString(getLocale(), { month: 'short' })
  }
  return formatDay(start)
}

/** Top-rounded column path: 4px radius at the data end, square at the baseline. */
function columnPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, h, w / 2)
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
}

/**
 * Minutes listened per day / week / month: one series of columns in the accent colour, recessive
 * hairline grid, the peak labelled on its cap, a per-column tooltip (pointer and arrow keys), and a
 * table view. Columns grow from the baseline on first render (not with reduced motion).
 */
export function ListeningChart({ series, unit, showTable }: { series: StatsOverview['series']; unit: StatsOverview['seriesUnit']; showTable: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const mins = useMemo(() => series.map((s) => minutesOf(s.ms)), [series])
  const maxMin = Math.max(4, ...mins)
  const ticks = niceTicks(maxMin)
  const top = ticks[ticks.length - 1]
  const peak = mins.indexOf(Math.max(...mins))

  const plotW = Math.max(0, width - AXIS_Y_W)
  const plotH = H - AXIS_X - PAD_TOP
  const n = series.length
  const band = n ? plotW / n : 0
  const barW = Math.max(1, Math.min(BAR_MAX, band - GAP))
  const y = (v: number) => PAD_TOP + plotH - (v / top) * plotH
  // label about every 70px
  const every = Math.max(1, Math.ceil(70 / Math.max(1, band)))

  const pick = (clientX: number, rect: DOMRect): void => {
    const i = Math.floor((clientX - rect.left - AXIS_Y_W) / band)
    setActive(i >= 0 && i < n ? i : null)
  }

  const summary = `${t('stats.overTime')}: ${series.length} × ${unit}. Peak ${formatNumber(mins[peak] ?? 0)} min.`

  return (
    <div>
      <div
        ref={ref}
        className="relative outline-none focus-visible:rounded-lg focus-visible:ring-1 focus-visible:ring-accent/60"
        tabIndex={0}
        role="img"
        aria-label={summary}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault()
            setActive((a) => Math.max(0, Math.min(n - 1, (a ?? (e.key === 'ArrowRight' ? -1 : n)) + (e.key === 'ArrowRight' ? 1 : -1))))
          } else if (e.key === 'Escape') setActive(null)
        }}
        data-testid="listening-chart"
      >
        {width > 0 && (
          <svg width={width} height={H} className="block overflow-visible" aria-hidden>
            {/* grid + y ticks */}
            {ticks.map((v) => (
              <g key={v}>
                <line x1={AXIS_Y_W} x2={width} y1={y(v)} y2={y(v)} className="stroke-fg/10" strokeWidth={1} shapeRendering="crispEdges" />
                <text x={AXIS_Y_W - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-subtle text-[11px] tabular-nums">
                  {formatCompact(v)}
                </text>
              </g>
            ))}
            {/* columns */}
            {mins.map((m, i) => {
              if (m <= 0) return null
              const h = Math.max(1, (m / top) * plotH)
              const x = AXIS_Y_W + i * band + (band - barW) / 2
              return (
                <path
                  key={series[i].start}
                  d={columnPath(x, PAD_TOP + plotH - h, barW, h)}
                  className="bar-grow fill-accent transition-opacity duration-150"
                  style={{ opacity: active == null || active === i ? 1 : 0.45, animationDelay: `${Math.min(i * 12, 360)}ms` }}
                />
              )
            })}
            {/* the peak, labelled on its cap */}
            {mins[peak] > 0 && active == null && (
              <text x={AXIS_Y_W + peak * band + band / 2} y={y(mins[peak]) - 7} textAnchor="middle" className="fill-fg text-[11px] font-semibold">
                {t('stats.minutes', { count: mins[peak] })}
              </text>
            )}
            {/* x labels */}
            {series.map((s, i) =>
              i % every === 0 ? (
                <text key={s.start} x={AXIS_Y_W + i * band + band / 2} y={H - 8} textAnchor="middle" className="fill-subtle text-[11px]">
                  {tickLabel(s.start, unit, i)}
                </text>
              ) : null
            )}
          </svg>
        )}
        {active != null && series[active] && (
          <ChartTooltip
            x={AXIS_Y_W + active * band + band / 2}
            y={y(mins[active])}
            width={width}
            value={t('stats.minutes', { count: mins[active] })}
            label={bucketLabel(series[active].start, unit)}
          />
        )}
      </div>
      <DataTable
        caption={t('stats.overTime')}
        head={[t('stats.tableDate'), t('stats.tableMinutes')]}
        rows={series.map((s, i) => [bucketLabel(s.start, unit), formatNumber(mins[i])])}
        show={showTable}
      />
    </div>
  )
}
