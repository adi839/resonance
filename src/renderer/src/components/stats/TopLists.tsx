import { Play } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { PlayContext, StatsOverview, TopEntry, TrackRow } from '@shared/types'
import { formatLongDuration, formatRelative } from '../../lib/format'
import { genreColor } from '../../lib/genreColor'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { Cover } from '../Cover'
import { EqBars } from '../tracks/EqBars'
import { Pill } from '../common/controls'

type Kind = 'tracks' | 'artists' | 'albums' | 'genres'
const SHOWN = 10

function Row({
  rank,
  art,
  title,
  subtitle,
  metric,
  onOpen,
  active,
  bar
}: {
  rank?: number
  art: ReactNode
  title: string
  subtitle?: string | null
  metric: ReactNode
  onOpen: () => void
  active?: boolean
  bar?: number
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        'group grid items-center gap-3 rounded-lg px-2 py-1.5 outline-none transition-colors hover:bg-fg/[0.06] focus-visible:bg-fg/[0.06] focus-visible:ring-1 focus-visible:ring-accent/60',
        rank != null ? 'grid-cols-[auto_auto_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)_auto]'
      )}
    >
      {rank != null && <span className="w-6 text-right text-sm tabular-nums text-subtle">{rank}</span>}
      {art}
      <div className="min-w-0">
        <div className={cn('truncate text-sm font-semibold', active ? 'text-accent' : 'text-fg')}>{title}</div>
        {subtitle && <div className="truncate text-xs text-muted">{subtitle}</div>}
        {bar != null && (
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-fg/[0.07]">
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, bar * 100)}%` }} />
          </div>
        )}
      </div>
      <div className="text-right text-xs text-muted">{metric}</div>
    </div>
  )
}

function Metric({ plays, ms }: { plays: number; ms: number }) {
  return (
    <>
      <div className="font-semibold text-fg">{t('stats.playCount', { count: plays })}</div>
      <div>{formatLongDuration(ms)}</div>
    </>
  )
}

/** Play `tracks` as one context, starting at `trackId`. */
function playList(ctx: Omit<PlayContext, 'trackIds'>, tracks: TrackRow[], trackId?: number): void {
  const ids = tracks.filter((x) => x.playable).map((x) => x.id)
  if (!ids.length) return
  const c = { ...ctx, trackIds: ids }
  if (trackId != null) usePlayer.getState().playTrackIn(c, trackId)
  else usePlayer.getState().playContext(c)
}

function TrackRows({ entries, ctx, rankFrom = 1, metric }: { entries: { id: number }[]; ctx: Omit<PlayContext, 'trackIds'>; rankFrom?: number | null; metric: (i: number) => ReactNode }) {
  const trackById = useLibrary((s) => s.trackById)
  const currentId = usePlayer((s) => s.currentId)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const tracks = useMemo(() => entries.map((e) => trackById.get(e.id)).filter((x): x is TrackRow => !!x), [entries, trackById])
  return (
    <>
      {entries.map((e, i) => {
        const tr = trackById.get(e.id)
        if (!tr) return null
        const active = currentId === tr.id
        return (
          <Row
            key={e.id}
            rank={rankFrom != null ? rankFrom + i : undefined}
            art={
              <div className="relative">
                <Cover hash={tr.coverHash} size={64} seed={tr.album ?? tr.title} kind="track" className="h-10 w-10" rounded="sm" />
                <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                  {active ? <EqBars playing={isPlaying} /> : <Play className="h-4 w-4 text-white" fill="currentColor" strokeWidth={0} />}
                </span>
              </div>
            }
            title={tr.title}
            subtitle={tr.artist}
            active={active}
            metric={metric(i)}
            onOpen={() => playList(ctx, tracks, tr.id)}
          />
        )
      })}
    </>
  )
}

export function TopLists({ top, range }: { top: StatsOverview['top']; range: string }) {
  const [kind, setKind] = useState<Kind>('tracks')
  const [all, setAll] = useState(false)
  const navigate = useNavigate()
  const albumById = useLibrary((s) => s.albumById)
  const artistById = useLibrary((s) => s.artistById)
  const genreById = useLibrary((s) => s.genreById)
  const entries: TopEntry[] = top[kind]
  const shown = all ? entries : entries.slice(0, SHOWN)
  const maxPlays = Math.max(1, ...entries.map((e) => e.plays))

  const tabs: { k: Kind; label: string }[] = [
    { k: 'tracks', label: t('stats.topSongs') },
    { k: 'artists', label: t('stats.topArtists') },
    { k: 'albums', label: t('stats.topAlbums') },
    { k: 'genres', label: t('stats.topGenres') }
  ]

  return (
    <div data-testid="top-lists">
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={t('stats.top')}>
        {tabs.map((x) => (
          <Pill
            key={x.k}
            active={kind === x.k}
            onClick={() => {
              setKind(x.k)
              setAll(false)
            }}
          >
            {x.label}
          </Pill>
        ))}
      </div>
      {entries.length === 0 ? (
        <p className="px-2 py-6 text-sm text-muted">{t('stats.nothingYet')}</p>
      ) : (
        <div className="flex flex-col">
          {kind === 'tracks' && (
            <TrackRows
              entries={shown}
              ctx={{ type: 'library', id: `stats:top:${range}`, name: t('stats.top') }}
              metric={(i) => <Metric plays={shown[i].plays} ms={shown[i].ms} />}
            />
          )}
          {kind === 'artists' &&
            shown.map((e, i) => {
              const a = artistById.get(e.id)
              if (!a) return null
              return (
                <Row
                  key={e.id}
                  rank={i + 1}
                  art={<Cover hash={a.coverHash} size={64} seed={a.name} kind="artist" className="h-10 w-10" rounded="full" />}
                  title={a.name}
                  metric={<Metric plays={e.plays} ms={e.ms} />}
                  onOpen={() => navigate(`/artist/${a.id}`)}
                />
              )
            })}
          {kind === 'albums' &&
            shown.map((e, i) => {
              const al = albumById.get(e.id)
              if (!al) return null
              return (
                <Row
                  key={e.id}
                  rank={i + 1}
                  art={<Cover hash={al.coverHash} size={64} seed={al.title} className="h-10 w-10" rounded="sm" />}
                  title={al.title}
                  subtitle={al.artist}
                  metric={<Metric plays={e.plays} ms={e.ms} />}
                  onOpen={() => navigate(`/album/${al.id}`)}
                />
              )
            })}
          {kind === 'genres' &&
            shown.map((e, i) => {
              const g = genreById.get(e.id)
              if (!g) return null
              return (
                <Row
                  key={e.id}
                  rank={i + 1}
                  art={<span className="h-10 w-10 rounded-md" style={{ background: `linear-gradient(135deg, ${genreColor(g.name)}, color-mix(in oklab, ${genreColor(g.name)} 45%, black))` }} />}
                  title={g.name}
                  bar={e.plays / maxPlays}
                  metric={<Metric plays={e.plays} ms={e.ms} />}
                  onOpen={() => navigate(`/genre/${g.id}`)}
                />
              )
            })}
        </div>
      )}
      {entries.length > SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 px-2 text-sm font-semibold text-muted hover:text-fg hover:underline">
          {all ? t('stats.showLess') : t('stats.showAll', { count: entries.length })}
        </button>
      )}
    </div>
  )
}

export function MostSkipped({ items }: { items: StatsOverview['mostSkipped'] }) {
  if (!items.length) return <p className="px-2 py-4 text-sm text-muted">{t('stats.nothingYet')}</p>
  return (
    <div className="flex flex-col" data-testid="most-skipped">
      <TrackRows
        entries={items.slice(0, 8)}
        rankFrom={null}
        ctx={{ type: 'library', id: 'stats:skipped', name: t('stats.mostSkipped') }}
        metric={(i) => <span className="font-semibold text-fg">{t('stats.skipCount', { count: items[i].skips })}</span>}
      />
    </div>
  )
}

export function Forgotten({ items }: { items: StatsOverview['forgotten'] }) {
  if (!items.length) return <p className="px-2 py-4 text-sm text-muted">{t('stats.nothingYet')}</p>
  return (
    <div className="flex flex-col" data-testid="forgotten">
      <TrackRows
        entries={items.slice(0, 8)}
        rankFrom={null}
        ctx={{ type: 'library', id: 'stats:forgotten', name: t('stats.forgotten') }}
        metric={(i) => t('stats.lastPlayed', { when: formatRelative(items[i].lastPlayedAt) })}
      />
    </div>
  )
}

/** Play every forgotten favourite that is still in the library. */
export function playForgotten(items: StatsOverview['forgotten']): void {
  const lib = useLibrary.getState().trackById
  playList(
    { type: 'library', id: 'stats:forgotten', name: t('stats.forgotten') },
    items.map((x) => lib.get(x.id)).filter((x): x is TrackRow => !!x)
  )
}
