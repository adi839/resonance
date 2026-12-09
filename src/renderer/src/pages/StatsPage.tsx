import { BarChart3, PauseCircle, Play, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { getLocale, t } from '@shared/i18n'
import type { StatsOverview, StatsRange, WrappedPeriod } from '@shared/types'
import { Card } from '../components/stats/ChartBits'
import { Heatmap } from '../components/stats/Heatmap'
import { ListeningChart } from '../components/stats/ListeningChart'
import { Forgotten, MostSkipped, playForgotten, TopLists } from '../components/stats/TopLists'
import { Button, Pill } from '../components/common/controls'
import { useHero } from '../components/layout/ScrollArea'
import { formatDate } from '../lib/format'
import { formatNumber, minutesOf, useStatsOverview, useWrappedPeriods } from '../lib/stats'
import { cn } from '../lib/util'
import { useSettings } from '../stores/settings'
import { useUi } from '../stores/ui'
import { EmptyState } from './common'

const RANGES: { r: StatsRange; label: () => string }[] = [
  { r: '4w', label: () => t('stats.range4w') },
  { r: '6m', label: () => t('stats.range6m') },
  { r: 'all', label: () => t('stats.rangeAll') }
]

/** Year tiles: the accent first, then fixed companions so neighbouring years differ. */
const TILE_GRADIENTS = [
  'linear-gradient(150deg, color-mix(in oklab, var(--accent) 85%, white 15%), color-mix(in oklab, var(--accent) 45%, #07070c))',
  'linear-gradient(150deg, #f472b6, #5b1a4a)',
  'linear-gradient(150deg, #34d399, #0b3d3a)',
  'linear-gradient(150deg, #fbbf24, #6b2a0c)'
]

/** remembered while the app runs */
let lastRange: StatsRange = '4w'

function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl bg-fg/[0.04] px-5 py-4 ring-1 ring-line">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 text-[28px] font-bold leading-tight tracking-tight text-fg">{value}</div>
      {note && <div className="mt-0.5 text-xs text-subtle">{note}</div>}
    </div>
  )
}

function Hero({ data }: { data: StatsOverview }) {
  const minutes = minutesOf(data.totalMs)
  const hours = Math.round(data.totalMs / 3_600_000)
  return (
    <div className="flex flex-col justify-center rounded-2xl bg-fg/[0.04] px-6 py-5 ring-1 ring-line @[900px]:row-span-2">
      <div className="text-[56px] font-black leading-none tracking-[-0.04em] text-fg" data-testid="stats-minutes">
        {formatNumber(minutes)}
      </div>
      <div className="mt-2 text-base font-semibold text-fg">{t('stats.minutesListened')}</div>
      {hours >= 1 && <div className="mt-1 text-sm text-muted">{t('stats.hoursOfMusic', { count: hours })}</div>}
    </div>
  )
}

function WrappedShelf({ periods }: { periods: WrappedPeriod[] }) {
  const open = useUi((s) => s.setWrapped)
  if (!periods.length) return null
  const latest = periods[0]
  const monthName = (m: number) => new Date(latest.year, m - 1, 1).toLocaleDateString(getLocale(), { month: 'long' })
  return (
    <Card title={t('stats.wrapped')} hint={t('stats.wrappedHint')} className="col-span-full">
      <div className="flex flex-wrap gap-3" data-testid="wrapped-shelf">
        {periods.slice(0, 4).map((p, i) => (
          <button
            key={p.year}
            type="button"
            onClick={() => open({ year: p.year, month: null })}
            aria-label={t('stats.wrappedOpen', { period: String(p.year) })}
            className="wrapped-tile group relative h-36 w-44 overflow-hidden rounded-xl p-4 text-left text-white shadow-card outline-none transition-transform duration-200 hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-accent"
            style={{ background: TILE_GRADIENTS[i % TILE_GRADIENTS.length] }}
          >
            <Sparkles className="absolute left-4 top-4 h-5 w-5 opacity-80" />
            <div className="absolute bottom-4 left-4">
              <div className="text-xs font-semibold uppercase tracking-[0.14em] opacity-80">{t('stats.wrapped')}</div>
              <div className="text-[34px] font-black leading-none tracking-tight">{p.year}</div>
            </div>
          </button>
        ))}
        <div className="flex flex-wrap content-start gap-2">
          {latest.months.slice(0, 12).map((m) => (
            <Pill key={m} active={false} onClick={() => open({ year: latest.year, month: m })}>
              {monthName(m)}
            </Pill>
          ))}
        </div>
      </div>
    </Card>
  )
}

function StatsSkeleton() {
  return (
    <div className="grid animate-pulse gap-4 px-8 delayed-in" aria-hidden>
      <div className="grid grid-cols-2 gap-4 @[900px]:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-2xl bg-fg/[0.05]" />
        ))}
      </div>
      <div className="h-64 rounded-2xl bg-fg/[0.05]" />
      <div className="h-80 rounded-2xl bg-fg/[0.05]" />
    </div>
  )
}

export function StatsPage() {
  const [range, setRange] = useState<StatsRange>(lastRange)
  const [table, setTable] = useState(false)
  const { data, stale } = useStatsOverview(range)
  const periods = useWrappedPeriods()
  const paused = useSettings((s) => s.settings?.history.paused ?? false)
  useHero('#24496b', 320)

  const choose = (r: StatsRange): void => {
    lastRange = r
    setRange(r)
  }

  const empty = data && data.firstPlayedAt == null
  const unitHint = data?.seriesUnit === 'day' ? t('stats.perDay') : data?.seriesUnit === 'week' ? t('stats.perWeek') : t('stats.perMonth')

  return (
    <div className="relative pb-12" data-testid="stats-page">
      <div className="relative px-8 pb-5 pt-8">
        <h1 className="text-[32px] font-black tracking-[-0.03em]">{t('stats.title')}</h1>
        {data?.firstPlayedAt != null && <p className="mt-1 text-sm text-muted">{t('stats.since', { date: formatDate(data.firstPlayedAt) })}</p>}
      </div>

      {paused && (
        <div className="mx-8 mb-5 flex items-center gap-3 rounded-xl bg-fg/[0.06] px-4 py-3 text-sm ring-1 ring-line" role="status">
          <PauseCircle className="h-5 w-5 shrink-0 text-muted" />
          <span className="flex-1 text-fg">{t('stats.paused')}</span>
          <Button variant="secondary" onClick={() => void useSettings.getState().update({ history: { paused: false } })}>
            {t('stats.resume')}
          </Button>
        </div>
      )}

      {!data ? (
        <StatsSkeleton />
      ) : empty ? (
        <EmptyState icon={<BarChart3 className="h-9 w-9" />} title={t('stats.empty')}>
          <p className="max-w-[440px] text-sm text-muted">{t('stats.emptyHint')}</p>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 px-8">
          {/* filters: one row, above everything they scope */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('stats.rangeLabel')}>
              {RANGES.map(({ r, label }) => (
                <Pill key={r} active={range === r} onClick={() => choose(r)}>
                  {label()}
                </Pill>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={table}
              onClick={() => setTable((v) => !v)}
              className="ml-auto text-sm font-semibold text-muted hover:text-fg hover:underline"
            >
              {table ? t('stats.hideTable') : t('stats.showTable')}
            </button>
          </div>

          {data.totalCountedAllTime < 20 && <p className="text-sm text-muted">{t('stats.coldStart')}</p>}

          {/* refetch keeps the frame: previous numbers dimmed while the new range loads */}
          <div className={cn('grid grid-cols-1 gap-4 transition-opacity duration-200 @[900px]:grid-cols-2', stale && 'opacity-60 delay-150')}>
            <div className="col-span-full grid grid-cols-2 gap-4 @[900px]:grid-cols-[1.3fr_1fr_1fr]">
              <Hero data={data} />
              <StatTile label={t('stats.plays')} value={formatNumber(data.plays)} />
              <StatTile label={t('stats.songs')} value={formatNumber(data.tracks)} />
              <StatTile label={t('stats.artists')} value={formatNumber(data.artists)} />
              <StatTile
                label={t('stats.streak')}
                value={formatNumber(data.streak.current)}
                note={data.streak.longest > 0 ? t('stats.longestStreak', { count: data.streak.longest }) : undefined}
              />
            </div>

            <Card title={t('stats.overTime')} hint={unitHint} className="col-span-full">
              <ListeningChart series={data.series} unit={data.seriesUnit} showTable={table} />
            </Card>

            <Card title={t('stats.top')}>
              <TopLists top={data.top} range={range} />
            </Card>

            <div className="flex flex-col gap-4">
              <Card title={t('stats.when')}>
                <Heatmap data={data.heatmap} showTable={table} />
              </Card>
              <Card title={t('stats.mostSkipped')} hint={t('stats.mostSkippedHint')}>
                <MostSkipped items={data.mostSkipped} />
              </Card>
            </div>

            <Card
              title={t('stats.forgotten')}
              hint={t('stats.forgottenHint')}
              className="col-span-full"
              action={
                data.forgotten.length > 0 ? (
                  <Button variant="secondary" onClick={() => playForgotten(data.forgotten)}>
                    <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
                    {t('stats.playAll')}
                  </Button>
                ) : undefined
              }
            >
              <Forgotten items={data.forgotten} />
            </Card>

            {periods && <WrappedShelf periods={periods} />}
          </div>
        </div>
      )}
    </div>
  )
}
