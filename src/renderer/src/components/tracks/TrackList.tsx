import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, Clock3, Disc3, Play } from 'lucide-react'
import { memo, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { t } from '@shared/i18n'
import type { PlayContext, TrackRow } from '@shared/types'
import { formatDuration, formatRelative } from '../../lib/format'
import { cn } from '../../lib/util'
import { usePlayer } from '../../stores/player'
import { setDragTracks } from '../../stores/playlists'
import { Cover } from '../Cover'
import { LikeButton } from '../common/LikeButton'
import { TrackMenuArea } from '../menus/menus'
import { useScrollContainer, useScrollMargin } from '../layout/ScrollArea'
import { EqBars } from './EqBars'

export type SortKey = 'title' | 'album' | 'added' | 'duration' | 'artist'
export interface SortState {
  key: SortKey
  dir: 'asc' | 'desc'
}

interface TrackListProps {
  tracks: TrackRow[]
  context: Omit<PlayContext, 'trackIds'>
  variant?: 'full' | 'album' | 'compact'
  sort?: SortState | null
  onSort?: (key: SortKey) => void
  emptyText?: string
  /** date shown in the "Date added" column (default: added to the library) */
  dateOf?: (track: TrackRow) => number
}

type Item = { type: 'track'; track: TrackRow; index: number } | { type: 'disc'; disc: number }

const ROW = 56
const DISC_ROW = 48

const COLS = {
  full: 'grid-cols-[40px_minmax(0,5fr)_minmax(0,3.5fr)_minmax(110px,1.6fr)_32px_56px]',
  album: 'grid-cols-[40px_minmax(0,1fr)_32px_56px]',
  compact: 'grid-cols-[40px_minmax(0,5fr)_minmax(0,3fr)_32px_56px]'
}

export function TrackList({ tracks, context, variant = 'full', sort, onSort, emptyText, dateOf }: TrackListProps) {
  const scroller = useScrollContainer()
  const listRef = useRef<HTMLDivElement>(null)
  const margin = useScrollMargin(listRef)

  const playContext = useMemo<PlayContext>(
    () => ({ ...context, trackIds: tracks.map((t) => t.id) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tracks, context.type, context.id, context.name]
  )

  const items = useMemo<Item[]>(() => {
    if (variant !== 'album') return tracks.map((track, index) => ({ type: 'track', track, index }))
    const discs = new Set(tracks.map((t) => t.discNo ?? 1))
    const out: Item[] = []
    let lastDisc: number | null = null
    tracks.forEach((track, index) => {
      const disc = track.discNo ?? 1
      if (discs.size > 1 && disc !== lastDisc) out.push({ type: 'disc', disc })
      lastDisc = disc
      out.push({ type: 'track', track, index })
    })
    return out
  }, [tracks, variant])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (items[i].type === 'disc' ? DISC_ROW : ROW),
    overscan: 12,
    scrollMargin: margin,
    getItemKey: (i) => {
      const it = items[i]
      return it.type === 'disc' ? `d${it.disc}` : it.track.id
    }
  })

  const currentId = usePlayer((s) => s.currentId)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const playTrack = useCallback((id: number) => usePlayer.getState().playTrackIn(playContext, id), [playContext])

  if (tracks.length === 0) {
    return <p className="px-8 py-10 text-sm text-muted">{emptyText ?? t('library.noResults')}</p>
  }

  return (
    <TrackMenuArea onPlay={playTrack} className="px-4 pb-8 md:px-6">
      <div role="grid" aria-rowcount={tracks.length}>
      <Header variant={variant} sort={sort} onSort={onSort} />
      <div ref={listRef} style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((v) => {
          const it = items[v.index]
          return (
            <div
              key={v.key}
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: v.size, transform: `translateY(${v.start - virtualizer.options.scrollMargin}px)` }}
            >
              {it.type === 'disc' ? (
                <div className="flex h-full items-end gap-3 px-3 pb-2 text-sm font-semibold text-muted">
                  <Disc3 className="h-4 w-4" aria-hidden />
                  {t('library.discNumber', { n: it.disc })}
                </div>
              ) : (
                <Row
                  track={it.track}
                  index={it.index}
                  variant={variant}
                  isCurrent={it.track.id === currentId}
                  isPlaying={isPlaying}
                  onPlay={playTrack}
                  dateOf={dateOf}
                />
              )}
            </div>
          )
        })}
      </div>
      </div>
    </TrackMenuArea>
  )
}

function Header({ variant, sort, onSort }: { variant: TrackListProps['variant']; sort?: SortState | null; onSort?: (k: SortKey) => void }) {
  const v = variant ?? 'full'
  const H = ({ k, children, className }: { k?: SortKey; children: ReactNode; className?: string }) => {
    const active = k && sort?.key === k
    const content = (
      <>
        {children}
        {active && (sort!.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </>
    )
    return k && onSort ? (
      <button type="button" onClick={() => onSort(k)} className={cn('flex min-w-0 items-center gap-1 truncate text-left hover:text-fg', active && 'text-fg', className)}>
        {content}
      </button>
    ) : (
      <div className={cn('flex min-w-0 items-center gap-1 truncate', className)}>{content}</div>
    )
  }
  return (
    <div
      role="row"
      className={cn(
        'sticky top-0 z-10 -mx-4 mb-2 grid h-9 items-center gap-4 border-b border-line bg-elevated/95 px-7 text-xs font-medium text-subtle backdrop-blur md:-mx-6 md:px-9',
        COLS[v]
      )}
    >
      <div className="text-right">{t('columns.number')}</div>
      <H k="title">{t('columns.title')}</H>
      {v !== 'album' && <H k="album">{t('columns.album')}</H>}
      {v === 'full' && <H k="added">{t('columns.added')}</H>}
      <div aria-hidden />
      <H k="duration" className="justify-end">
        <Clock3 className="h-3.5 w-3.5" aria-label={t('columns.duration')} />
      </H>
    </div>
  )
}

interface RowProps {
  track: TrackRow
  index: number
  variant: NonNullable<TrackListProps['variant']>
  isCurrent: boolean
  isPlaying: boolean
  onPlay: (trackId: number) => void
  dateOf?: (track: TrackRow) => number
}

const Row = memo(function Row({ track, index, variant, isCurrent, isPlaying, onPlay: playId, dateOf }: RowProps) {
  const onPlay = (): void => playId(track.id)
  const number = variant === 'album' ? (track.trackNo ?? index + 1) : index + 1
  const primaryArtist = track.artistIds[0]
  return (
    <div
      role="row"
      data-track-id={track.id}
      aria-rowindex={index + 1}
      aria-selected={isCurrent}
      tabIndex={0}
      draggable
      onDragStart={(e) => setDragTracks(e, [track.id], track.artist ? `${track.title} · ${track.artist}` : track.title)}
      onDoubleClick={onPlay}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onPlay()
      }}
      className={cn(
        'group grid h-full items-center gap-4 rounded-md px-3 text-sm outline-none transition-colors hover:bg-fg/[0.06] focus-visible:bg-fg/[0.08] focus-visible:ring-1 focus-visible:ring-accent/60',
        COLS[variant],
        !track.playable && 'opacity-45'
      )}
      title={!track.playable ? t('player.unplayable') : undefined}
    >
      <div className="relative flex h-full items-center justify-end text-muted tabular">
        {isCurrent ? (
          <span className="group-hover:invisible">
            {isPlaying ? <EqBars playing /> : <span className="text-accent">{number}</span>}
          </span>
        ) : (
          <span className="group-hover:invisible">{number}</span>
        )}
        <button
          type="button"
          aria-label={t('player.playAlbum', { name: track.title })}
          onClick={onPlay}
          tabIndex={-1}
          className="invisible absolute right-0 flex h-8 w-8 items-center justify-center text-fg group-hover:visible"
        >
          <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
        </button>
      </div>

      <div className="flex min-w-0 items-center gap-3">
        {variant !== 'album' && (
          <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} className="h-10 w-10" rounded="sm" kind="track" />
        )}
        <div className="min-w-0">
          <div className={cn('truncate font-medium', isCurrent ? 'text-accent' : 'text-fg')}>{track.title}</div>
          <div className="truncate text-[13px] text-muted">
            {primaryArtist != null ? (
              <Link to={`/artist/${primaryArtist}`} className="hover:text-fg hover:underline" tabIndex={-1} onDoubleClick={(e) => e.stopPropagation()}>
                {track.artist || t('library.unknownArtist')}
              </Link>
            ) : (
              track.artist || t('library.unknownArtist')
            )}
          </div>
        </div>
      </div>

      {variant !== 'album' && (
        <div className="min-w-0 truncate text-[13px] text-muted">
          {track.albumId != null ? (
            <Link to={`/album/${track.albumId}`} className="hover:text-fg hover:underline" tabIndex={-1} onDoubleClick={(e) => e.stopPropagation()}>
              {track.album}
            </Link>
          ) : (
            <span className="text-subtle">—</span>
          )}
        </div>
      )}

      {variant === 'full' && <div className="truncate text-[13px] text-muted">{formatRelative(dateOf ? dateOf(track) : track.addedAt)}</div>}

      <div className="flex justify-end">
        <LikeButton trackId={track.id} size="sm" hoverOnly />
      </div>
      <div className="text-right text-[13px] text-muted tabular">{formatDuration(track.durationMs)}</div>
    </div>
  )
})
