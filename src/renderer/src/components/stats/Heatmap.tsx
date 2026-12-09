import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import { firstWeekday, formatHour, formatNumber, minutesOf, weekdayName } from '../../lib/stats'
import { ChartTooltip, DataTable, useWidth } from './ChartBits'

const LABEL_W = 40
const AXIS_H = 20
const GAP = 2
/** sequential ramp: share of the accent mixed into the card surface, by step (0 = no listening) */
const STEPS = [0, 22, 42, 64, 84, 100]

function step(v: number, max: number): number {
  if (v <= 0 || max <= 0) return 0
  return Math.min(5, Math.ceil((v / max) * 5))
}

function fillFor(s: number): string {
  return s === 0 ? 'color-mix(in oklab, var(--fg) 6%, transparent)' : `color-mix(in oklab, var(--accent) ${STEPS[s]}%, var(--surface))`
}

/**
 * Listening by weekday × hour (local time at the moment of each play). Five steps of one hue, more = closer
 * to the full accent; the busiest slot is named above the grid; every cell has a tooltip (pointer and arrow
 * keys) and the whole grid is available as a table.
 */
export function Heatmap({ data, showTable }: { data: number[][]; showTable: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<{ r: number; h: number } | null>(null)
  const first = firstWeekday()
  const rows = useMemo(() => Array.from({ length: 7 }, (_, i) => (first + i) % 7), [first])
  const max = Math.max(0, ...data.flat())
  const cell = width > 0 ? Math.max(6, (width - LABEL_W - GAP * 23) / 24) : 0
  const cellH = Math.min(cell, 24)
  const height = 7 * cellH + 6 * GAP + AXIS_H

  let peak: { wd: number; h: number; v: number } | null = null
  for (let wd = 0; wd < 7; wd++) for (let h = 0; h < 24; h++) if (!peak || data[wd][h] > peak.v) peak = { wd, h, v: data[wd][h] }

  const cellLabel = (wd: number, h: number) => t('stats.hourRange', { day: weekdayName(wd), from: formatHour(h), to: formatHour((h + 1) % 24) })

  const move = (dr: number, dh: number) =>
    setActive((a) => {
      const cur = a ?? { r: 0, h: 0 }
      return { r: Math.max(0, Math.min(6, cur.r + dr)), h: Math.max(0, Math.min(23, cur.h + dh)) }
    })

  return (
    <div>
      {peak && peak.v > 0 && (
        <p className="mb-3 text-sm text-muted">{t('stats.whenSummary', { day: weekdayName(peak.wd), hour: formatHour(peak.h) })}</p>
      )}
      <div
        ref={ref}
        className="relative outline-none focus-visible:rounded-lg focus-visible:ring-1 focus-visible:ring-accent/60"
        tabIndex={0}
        role="img"
        aria-label={t('stats.when')}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          const k: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
          if (k[e.key]) {
            e.preventDefault()
            move(...k[e.key])
          } else if (e.key === 'Escape') setActive(null)
        }}
        data-testid="heatmap"
      >
        {width > 0 && (
          <svg width={width} height={height} className="block" aria-hidden>
            {rows.map((wd, r) => (
              <g key={wd}>
                <text x={0} y={r * (cellH + GAP) + cellH / 2} dy="0.32em" className="fill-subtle text-[11px]">
                  {weekdayName(wd, 'short')}
                </text>
                {data[wd].map((v, h) => {
                  const on = active?.r === r && active.h === h
                  return (
                    <rect
                      key={h}
                      x={LABEL_W + h * (cell + GAP)}
                      y={r * (cellH + GAP)}
                      width={cell}
                      height={cellH}
                      rx={3}
                      style={{ fill: fillFor(step(v, max)) }}
                      className={on ? 'stroke-fg' : undefined}
                      strokeWidth={on ? 1.5 : 0}
                      onPointerEnter={() => setActive({ r, h })}
                    />
                  )
                })}
              </g>
            ))}
            {[0, 6, 12, 18].map((h) => (
              <text key={h} x={LABEL_W + h * (cell + GAP)} y={height - 5} className="fill-subtle text-[11px]">
                {formatHour(h)}
              </text>
            ))}
          </svg>
        )}
        {active && width > 0 && (
          <ChartTooltip
            x={LABEL_W + active.h * (cell + GAP) + cell / 2}
            y={active.r * (cellH + GAP)}
            width={width}
            value={t('stats.minutes', { count: minutesOf(data[rows[active.r]][active.h]) })}
            label={cellLabel(rows[active.r], active.h)}
          />
        )}
      </div>
      <div className="mt-3 flex items-center justify-end gap-1.5 text-xs text-subtle" aria-hidden>
        <span className="mr-1">{t('stats.less')}</span>
        {[0, 1, 2, 3, 4, 5].map((s) => (
          <span key={s} className="h-3 w-3 rounded-[3px]" style={{ background: fillFor(s) }} />
        ))}
        <span className="ml-1">{t('stats.more')}</span>
      </div>
      <DataTable
        caption={t('stats.when')}
        head={[t('stats.tableDate'), t('stats.tableMinutes')]}
        rows={rows.flatMap((wd) => data[wd].map((v, h): [string, string] => [cellLabel(wd, h), formatNumber(minutesOf(v))])).filter((r) => r[1] !== '0')}
        show={showTable}
      />
    </div>
  )
}
