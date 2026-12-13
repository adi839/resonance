import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Clock3, Download, FolderOpen, FolderSync, FolderX, Globe, ListMusic, MoreHorizontal, Pencil, Play, Search, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { t } from '@shared/i18n'
import { STORES, type PlaylistDetail, type PlaylistEntry } from '@shared/playlists'
import type { PlayContext, TrackRow } from '@shared/types'
import { Cover } from '../components/Cover'
import { LikeButton } from '../components/common/LikeButton'
import { PlayButton } from '../components/common/controls'
import { contentClass, MenuItem, MenuSeparator, subTriggerClass, TrackMenuItems } from '../components/menus/menus'
import { Dot, PageHeader } from '../components/PageHeader'
import { PlaylistArt } from '../components/playlists/PlaylistArt'
import { useScrollContainer, useScrollMargin } from '../components/layout/ScrollArea'
import { EqBars } from '../components/tracks/EqBars'
import { formatDuration, formatLongDuration, formatRelative } from '../lib/format'
import { cn } from '../lib/util'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import {
  addToPlaylist,
  confirmDeletePlaylist,
  DRAG_ENTRIES,
  dragTrackIds,
  folderName,
  hasDragTracks,
  openDetails,
  openSmartEditor,
  playlistContext,
  setDragTracks,
  usePlaylistDetail,
  usePlaylists
} from '../stores/playlists'
import { toast } from '../stores/toast'
import { openFreeDownloads } from '../stores/freeDownloads'
import { useSettings } from '../stores/settings'
import { openListen, useListenOn, useListenService } from '../stores/listenOnline'
import { FREE_MAX_SEARCH } from '@shared/freeDownloads'
import { EmptyState, HeaderSkeleton, NotFound } from './common'

const ROW = 56
const COLS = 'grid-cols-[40px_minmax(0,5fr)_minmax(0,3.5fr)_minmax(110px,1.6fr)_32px_56px]'

export function PlaylistPage() {
  const id = Number(useParams().id)
  const valid = Number.isInteger(id) && id > 0
  const summary = usePlaylists((s) => s.byId.get(id))
  const ready = usePlaylists((s) => s.ready)
  const { detail, loading } = usePlaylistDetail(valid ? id : null)
  const status = useLibrary((s) => s.status)
  const trackById = useLibrary((s) => s.trackById)
  const albumById = useLibrary((s) => s.albumById)
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'playlist' && s.context.id === String(id))
  const [filter, setFilter] = useState('')
  const [dropOver, setDropOver] = useState(false)
  const freeOn = useFreeDownloadsOn()

  const ctx = useMemo(() => (detail ? playlistContext(detail, trackById) : null), [detail, trackById])
  const entries = useMemo(() => {
    if (!detail) return []
    const q = filter.trim().toLowerCase()
    if (!q) return detail.entries
    return detail.entries.filter((e) => `${e.title} ${e.artist ?? ''} ${e.album ?? ''}`.toLowerCase().includes(q))
  }, [detail, filter])

  if (!valid || (ready && !summary)) return <NotFound />
  if (!detail || loading && !detail || status !== 'ready') return <HeaderSkeleton />

  const manual = detail.kind === 'manual'
  const firstAlbum = detail.coverTrackIds.map((tid) => trackById.get(tid)?.albumId).find((a) => a != null)
  const palette = firstAlbum != null ? albumById.get(firstAlbum)?.palette : null
  const color = palette?.darkVibrant ?? palette?.dominant ?? palette?.darkMuted ?? undefined

  const play = (): void => {
    const p = usePlayer.getState()
    if (p.context?.type === 'playlist' && p.context.id === String(id) && p.currentId != null) p.toggle()
    else if (ctx?.trackIds.length) p.playContext(ctx)
  }

  return (
    <div
      data-testid="playlist-page"
      data-playlist-id={id}
      onDragOver={(e) => {
        if (!manual || !hasDragTracks(e) || e.dataTransfer.types.includes(DRAG_ENTRIES)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDropOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOver(false)
      }}
      onDrop={(e) => {
        setDropOver(false)
        if (!manual || e.dataTransfer.types.includes(DRAG_ENTRIES)) return
        const ids = dragTrackIds(e)
        if (ids?.length) {
          e.preventDefault()
          void addToPlaylist(id, ids)
        }
      }}
      className={cn('min-h-full pb-10 transition-shadow', dropOver && 'shadow-[inset_0_0_0_2px_var(--accent)]')}
    >
      <PageHeader
        kind={manual ? t('kinds.playlist') : t('playlists.smart')}
        title={detail.name}
        color={color}
        art={
          <button type="button" onClick={() => openDetails(id)} className="block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={t('playlists.edit')}>
            <PlaylistArt playlist={detail} size={640} className="h-[232px] w-[232px] shadow-[0_12px_48px_-8px_rgb(0_0_0/0.7)]" />
          </button>
        }
        meta={
          <>
            {detail.description && <p className="mb-2 w-full text-sm text-fg/75">{detail.description}</p>}
            <span data-testid="playlist-count">{t('library.songCount', { count: detail.trackCount })}</span>
            {detail.durationMs > 0 && (
              <>
                <Dot />
                <span>{formatLongDuration(detail.durationMs)}</span>
              </>
            )}
            {detail.missingCount > 0 && (
              <>
                <Dot />
                <span className="text-fg/60" data-testid="playlist-missing">
                  {t('playlists.missing', { count: detail.missingCount })}
                </span>
              </>
            )}
            {detail.source && (
              <>
                <Dot />
                <span className="text-fg/60">{t('playlists.imported', { source: t(`playlists.sources.${detail.source}`) })}</span>
              </>
            )}
            {detail.folder && (
              <>
                <Dot />
                <span className="inline-flex min-w-0 items-center gap-1.5 text-fg/60" title={t('playlists.followsFolderHint', { path: detail.folder })} data-testid="playlist-folder">
                  <FolderSync className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{t('playlists.followsFolder', { name: folderName(detail.folder) })}</span>
                </span>
              </>
            )}
          </>
        }
      />
      <div className="relative flex items-center gap-5 px-8 pb-6 pt-2">
        <PlayButton playing={playing} label={t('player.playAlbum', { name: detail.name })} onClick={play} />
        {!manual && (
          <button
            type="button"
            onClick={() => openSmartEditor(id)}
            className="flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-muted ring-1 ring-inset ring-line hover:text-fg hover:ring-fg/40"
            data-testid="edit-rules"
          >
            <Wand2 className="h-4 w-4" />
            {t('playlists.editRules')}
          </button>
        )}
        {freeOn && detail.missingCount > 0 && (
          <button
            type="button"
            onClick={() =>
              openFreeDownloads(
                detail.entries
                  .filter((e) => e.trackId == null)
                  .map((e) => e.id)
                  .slice(0, FREE_MAX_SEARCH),
                detail.name
              )
            }
            className="flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-muted ring-1 ring-inset ring-line hover:text-fg hover:ring-fg/40"
            data-testid="find-free-downloads"
          >
            <Download className="h-4 w-4" />
            {t('freeDownloads.find')}
          </button>
        )}
        <PlaylistMoreMenu detail={detail} />
        {detail.entries.length > 12 && (
          <label className="ml-auto flex h-9 w-56 items-center gap-2 rounded-full bg-fg/[0.06] px-3 text-sm ring-1 ring-inset ring-line focus-within:ring-accent/70">
            <Search className="h-4 w-4 shrink-0 text-muted" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('playlists.filterPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-subtle"
              aria-label={t('playlists.filterPlaceholder')}
            />
            {filter && (
              <button type="button" onClick={() => setFilter('')} aria-label={t('common.cancel')} className="text-muted hover:text-fg">
                <X className="h-4 w-4" />
              </button>
            )}
          </label>
        )}
      </div>
      {detail.entries.length === 0 ? (
        <EmptyState icon={manual ? <ListMusic className="h-9 w-9" /> : <Sparkles className="h-9 w-9" />} title={manual ? t('playlists.empty') : t('playlists.smartEmpty')}>
          <p className="max-w-md text-sm text-muted">{manual ? t('playlists.emptyHint') : t('playlists.smartEmptyHint')}</p>
        </EmptyState>
      ) : (
        <EntryList playlist={detail} entries={entries} ctx={ctx!} reorderable={manual && !filter.trim()} />
      )}
    </div>
  )
}

/* ───────── "…" menu ───────── */

const dropItemClass = 'flex cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-2 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-fg/10'

function DropItem({ icon, children, onSelect, testId }: { icon: ReactNode; children: ReactNode; onSelect: () => void; testId?: string }) {
  return (
    <DropdownMenu.Item className={dropItemClass} onSelect={onSelect} data-testid={testId}>
      <span className="flex h-4 w-4 items-center justify-center text-muted">{icon}</span>
      {children}
    </DropdownMenu.Item>
  )
}

function PlaylistMoreMenu({ detail }: { detail: PlaylistDetail }) {
  const navigate = useNavigate()
  const exportM3u = async (): Promise<void> => {
    try {
      const res = await window.resonance.playlists.exportM3u(detail.id)
      if (!res) return
      toast(res.skipped ? t('playlists.exportedSkipped', { count: res.written, skipped: res.skipped }) : t('playlists.exported', { count: res.written }))
    } catch {
      toast(t('playlists.exportFailed'))
    }
  }
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={t('common.more')}
        className="flex h-10 w-10 items-center justify-center rounded-full text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:text-fg"
        data-testid="playlist-more"
      >
        <MoreHorizontal className="h-7 w-7" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={contentClass} align="start" sideOffset={6}>
          <DropItem icon={<Pencil className="h-4 w-4" />} onSelect={() => openDetails(detail.id)} testId="menu-edit-details">
            {t('playlists.edit')}
          </DropItem>
          {detail.kind === 'smart' && (
            <DropItem icon={<Wand2 className="h-4 w-4" />} onSelect={() => openSmartEditor(detail.id)}>
              {t('playlists.editRules')}
            </DropItem>
          )}
          <DropItem icon={<Download className="h-4 w-4" />} onSelect={() => void exportM3u()} testId="menu-export">
            {t('playlists.exportM3u')}
          </DropItem>
          {detail.folder && (
            <>
              <DropdownMenu.Separator className="mx-2 my-1 h-px bg-line" />
              <DropItem icon={<FolderOpen className="h-4 w-4" />} onSelect={() => navigate(`/library/folders?path=${encodeURIComponent(detail.folder!)}`)} testId="menu-show-folder">
                {t('playlists.showFolder')}
              </DropItem>
              <DropItem
                icon={<FolderX className="h-4 w-4" />}
                onSelect={() =>
                  void window.resonance.playlists.unfollowFolder(detail.id).then(() => toast(t('playlists.unfollowed', { name: detail.name })))
                }
                testId="menu-unfollow-folder"
              >
                {t('playlists.unfollowFolder')}
              </DropItem>
            </>
          )}
          <DropdownMenu.Separator className="mx-2 my-1 h-px bg-line" />
          <DropItem icon={<Trash2 className="h-4 w-4" />} onSelect={() => confirmDeletePlaylist(detail.id, () => navigate('/library/playlists'))} testId="menu-delete">
            {t('playlists.delete')}
          </DropItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/* ───────── rows ───────── */

interface DropTarget {
  /** entry the drop goes before; null = after the last row */
  before: number | null
  /** row showing the line, and on which edge */
  row: number
  edge: 'top' | 'bottom'
}

function EntryList({ playlist, entries, ctx, reorderable }: { playlist: PlaylistDetail; entries: PlaylistEntry[]; ctx: PlayContext; reorderable: boolean }) {
  const scroller = useScrollContainer()
  const listRef = useRef<HTMLDivElement>(null)
  const margin = useScrollMargin(listRef)
  const trackById = useLibrary((s) => s.trackById)
  const currentId = usePlayer((s) => s.currentId)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const inThisContext = usePlayer((s) => s.context?.type === 'playlist' && s.context.id === String(playlist.id))
  const [drop, setDropState] = useState<DropTarget | null>(null)
  // the drop handler reads the ref: the last dragover may not have re-rendered yet
  const dropRef = useRef<DropTarget | null>(null)
  const setDrop = useCallback((next: DropTarget | null | ((d: DropTarget | null) => DropTarget | null)) => {
    const value = typeof next === 'function' ? next(dropRef.current) : next
    dropRef.current = value
    setDropState(value)
  }, [])
  const dragging = useRef<number | null>(null)

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW,
    overscan: 12,
    scrollMargin: margin,
    getItemKey: (i) => entries[i].id
  })

  const playTrack = useCallback((trackId: number) => usePlayer.getState().playTrackIn(ctx, trackId), [ctx])
  const move = useCallback(
    (entryId: number, before: number | null) => void window.resonance.playlists.moveEntries(playlist.id, [entryId], before),
    [playlist.id]
  )
  const remove = useCallback(
    (entryId: number) => {
      void window.resonance.playlists.removeEntries(playlist.id, [entryId]).then(() => toast(t('playlists.removed', { count: 1, name: playlist.name })))
    },
    [playlist.id, playlist.name]
  )

  const onRowDragOver = (e: React.DragEvent, index: number): void => {
    if (!reorderable || !e.dataTransfer.types.includes(DRAG_ENTRIES)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const lower = e.clientY > rect.top + rect.height / 2
    const target: DropTarget = lower
      ? { before: entries[index + 1]?.id ?? null, row: index, edge: 'bottom' }
      : { before: entries[index].id, row: index, edge: 'top' }
    setDrop((d) => (d && d.row === target.row && d.edge === target.edge ? d : target))
  }

  return (
    <EntryMenuArea playlist={playlist} onPlay={playTrack} onRemove={playlist.kind === 'manual' ? remove : undefined} className="px-4 pb-8 md:px-6">
      <div role="grid" aria-rowcount={entries.length} data-testid="playlist-rows">
        <div
          role="row"
          className={cn(
            'sticky top-0 z-10 -mx-4 mb-2 grid h-9 items-center gap-4 border-b border-line bg-elevated/95 px-7 text-xs font-medium text-subtle backdrop-blur md:-mx-6 md:px-9',
            COLS
          )}
        >
          <div className="text-right">{t('columns.number')}</div>
          <div>{t('columns.title')}</div>
          <div>{t('columns.album')}</div>
          <div>{t('columns.added')}</div>
          <div aria-hidden />
          <div className="flex justify-end">
            <Clock3 className="h-3.5 w-3.5" aria-label={t('columns.duration')} />
          </div>
        </div>
        <div
          ref={listRef}
          style={{ height: virtualizer.getTotalSize(), position: 'relative' }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
          }}
          onDrop={(e) => {
            if (!reorderable || !e.dataTransfer.types.includes(DRAG_ENTRIES)) return
            e.preventDefault()
            e.stopPropagation()
            const entryId = Number(e.dataTransfer.getData(DRAG_ENTRIES))
            const target = dropRef.current
            setDrop(null)
            if (Number.isInteger(entryId) && target && target.before !== entryId) move(entryId, target.before)
          }}
        >
          {virtualizer.getVirtualItems().map((v) => {
            const entry = entries[v.index]
            const track = entry.trackId != null ? trackById.get(entry.trackId) : undefined
            return (
              <div
                key={v.key}
                style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: v.size, transform: `translateY(${v.start - virtualizer.options.scrollMargin}px)` }}
                onDragOver={(e) => onRowDragOver(e, v.index)}
              >
                <EntryRow
                  entry={entry}
                  track={track}
                  index={v.index}
                  isCurrent={inThisContext && track != null && track.id === currentId}
                  isPlaying={isPlaying}
                  onPlay={playTrack}
                  reorderable={reorderable}
                  dropEdge={drop?.row === v.index ? drop.edge : null}
                  onDragStart={(e) => {
                    dragging.current = entry.id
                    if (track) setDragTracks(e, [track.id], track.artist ? `${track.title} · ${track.artist}` : track.title)
                    else e.dataTransfer.setData('text/plain', entry.title)
                    if (reorderable) e.dataTransfer.setData(DRAG_ENTRIES, String(entry.id))
                  }}
                  onDragEnd={() => {
                    dragging.current = null
                    setDrop(null)
                  }}
                  onMove={(dir) => {
                    if (!reorderable) return
                    const i = v.index
                    if (dir < 0 && i > 0) move(entry.id, entries[i - 1].id)
                    if (dir > 0 && i < entries.length - 1) move(entry.id, entries[i + 2]?.id ?? null)
                  }}
                />
              </div>
            )
          })}
        </div>
      </div>
    </EntryMenuArea>
  )
}

interface EntryRowProps {
  entry: PlaylistEntry
  track: TrackRow | undefined
  index: number
  isCurrent: boolean
  isPlaying: boolean
  onPlay: (trackId: number) => void
  reorderable: boolean
  dropEdge: 'top' | 'bottom' | null
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
  onMove: (dir: -1 | 1) => void
}

const EntryRow = memo(function EntryRow({ entry, track, index, isCurrent, isPlaying, onPlay, reorderable, dropEdge, onDragStart, onDragEnd, onMove }: EntryRowProps) {
  const missing = !track
  const playable = track?.playable === true
  const play = (): void => {
    if (track && playable) onPlay(track.id)
  }
  return (
    <div
      role="row"
      data-entry-id={entry.id}
      data-track-id={track?.id}
      data-missing={missing || undefined}
      aria-rowindex={index + 1}
      aria-selected={isCurrent}
      tabIndex={0}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDoubleClick={play}
      onKeyDown={(e) => {
        if (e.key === 'Enter') play()
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && reorderable) {
          e.preventDefault()
          onMove(e.key === 'ArrowUp' ? -1 : 1)
        }
      }}
      title={missing ? t('playlists.missingHint') : !playable ? t('player.unplayable') : undefined}
      className={cn(
        'group relative grid h-full items-center gap-4 rounded-md px-3 text-sm outline-none transition-colors hover:bg-fg/[0.06] focus-visible:bg-fg/[0.08] focus-visible:ring-1 focus-visible:ring-accent/60',
        COLS
      )}
    >
      {dropEdge && <div className={cn('pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-accent', dropEdge === 'top' ? '-top-px' : '-bottom-px')} data-testid="drop-line" />}
      <div className="relative flex h-full items-center justify-end text-muted tabular">
        {isCurrent ? (
          <span className="group-hover:invisible">{isPlaying ? <EqBars playing /> : <span className="text-accent">{index + 1}</span>}</span>
        ) : (
          <span className={cn(playable && 'group-hover:invisible')}>{index + 1}</span>
        )}
        {playable && (
          <button
            type="button"
            aria-label={t('player.playAlbum', { name: entry.title })}
            onClick={play}
            tabIndex={-1}
            className="invisible absolute right-0 flex h-8 w-8 items-center justify-center text-fg group-hover:visible"
          >
            <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
          </button>
        )}
      </div>

      <div className={cn('flex min-w-0 items-center gap-3', (missing || !playable) && 'opacity-45')}>
        <Cover hash={track?.coverHash} size={64} seed={entry.album ?? entry.title} className="h-10 w-10" rounded="sm" kind="track" />
        <div className="min-w-0">
          <div className={cn('truncate font-medium', isCurrent ? 'text-accent' : 'text-fg')}>{entry.title}</div>
          <div className="truncate text-[13px] text-muted">
            {track && track.artistIds[0] != null ? (
              <Link to={`/artist/${track.artistIds[0]}`} className="hover:text-fg hover:underline" tabIndex={-1} onDoubleClick={(e) => e.stopPropagation()}>
                {track.artist || t('library.unknownArtist')}
              </Link>
            ) : (
              entry.artist || t('library.unknownArtist')
            )}
          </div>
        </div>
      </div>

      <div className="min-w-0 truncate text-[13px] text-muted">
        {missing ? (
          <span className="italic text-subtle" data-testid="missing-label">
            {t('playlists.missingRow')}
          </span>
        ) : track.albumId != null ? (
          <Link to={`/album/${track.albumId}`} className="hover:text-fg hover:underline" tabIndex={-1} onDoubleClick={(e) => e.stopPropagation()}>
            {track.album}
          </Link>
        ) : (
          <span className="text-subtle">—</span>
        )}
      </div>
      <div className="truncate text-[13px] text-muted">{formatRelative(entry.addedAt)}</div>
      <div className="flex justify-end">{track && <LikeButton trackId={track.id} size="sm" hoverOnly />}</div>
      <div className="text-right text-[13px] text-muted tabular">{entry.durationMs ? formatDuration(entry.durationMs) : '—'}</div>
    </div>
  )
})

/* ───────── right-click menu ───────── */

function EntryMenuArea({
  playlist,
  onPlay,
  onRemove,
  className,
  children
}: {
  playlist: PlaylistDetail
  onPlay: (trackId: number) => void
  onRemove?: (entryId: number) => void
  className?: string
  children: ReactNode
}) {
  const [target, setTarget] = useState<{ entry: PlaylistEntry; trackId: number | null; row: HTMLElement } | null>(null)
  const freeOn = useFreeDownloadsOn()
  const listenOn = useListenOn()
  const listenService = useListenService()
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger
        asChild
        onContextMenu={(e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('[data-entry-id]')
          const entryId = Number(row?.dataset.entryId)
          const entry = playlist.entries.find((x) => x.id === entryId)
          if (!row || !entry) {
            e.preventDefault()
            return
          }
          const trackId = Number(row.dataset.trackId)
          setTarget({ entry, trackId: Number.isFinite(trackId) && trackId > 0 ? trackId : null, row })
        }}
      >
        <div className={className}>{children}</div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={contentClass} aria-label={target?.entry.title}>
          {target &&
            (target.trackId != null ? (
              <TrackMenuItems
                trackId={target.trackId}
                row={target.row}
                onPlay={(id) => onPlay(id)}
                extra={() => (onRemove ? <RemoveItem onSelect={() => onRemove(target.entry.id)} /> : null)}
              />
            ) : (
              <>
                {freeOn && (
                  <MenuItem icon={<Download className="h-4 w-4" />} onSelect={() => openFreeDownloads([target.entry.id], target.entry.title)}>
                    {t('freeDownloads.findOne')}
                  </MenuItem>
                )}
                {listenOn && (
                  <MenuItem
                    icon={<Globe className="h-4 w-4" />}
                    onSelect={() => openListen([target.entry.artist, target.entry.title].filter(Boolean).join(' '))}
                  >
                    {t('listen.listenTo', { service: t(`listen.services.${listenService}`) })}
                  </MenuItem>
                )}
                <StoreSub query={[target.entry.artist, target.entry.title].filter(Boolean).join(' ')} />
                {onRemove && <RemoveItem onSelect={() => onRemove(target.entry.id)} />}
              </>
            ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

/** Free downloads are offered while online features and the free downloads switch are on (D186). */
function useFreeDownloadsOn(): boolean {
  return useSettings((s) => !!s.settings && s.settings.online.enabled && s.settings.online.freeDownloads)
}

function RemoveItem({ onSelect }: { onSelect: () => void }) {
  return (
    <>
      <MenuSeparator />
      <MenuItem icon={<Trash2 className="h-4 w-4" />} onSelect={onSelect}>
        {t('playlists.removeFrom')}
      </MenuItem>
    </>
  )
}

/** "Find in store ›" for a song that isn't in the library (D77): opens the store's search in the browser. */
function StoreSub({ query }: { query: string }) {
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={subTriggerClass} data-testid="find-in-store">
        <span className="flex h-4 w-4 items-center justify-center text-muted">
          <Search className="h-4 w-4" />
        </span>
        {t('playlists.findIn')}
        <ChevronRight className="ml-auto h-4 w-4 text-muted" />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent className={contentClass} sideOffset={4} collisionPadding={12}>
          {STORES.map((s) => (
            <MenuItem key={s} onSelect={() => void window.resonance.app.openStore(s, query)}>
              {t(`playlists.stores.${s}`)}
            </MenuItem>
          ))}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  )
}
