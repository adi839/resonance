import { useVirtualizer } from '@tanstack/react-virtual'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { AlbumRow, ArtistRow, PlayContext } from '@shared/types'
import type { PlaylistSummary } from '@shared/playlists'
import { playPlaylist } from '../../stores/playlists'
import { PlaylistArt } from '../playlists/PlaylistArt'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { Mic2 } from 'lucide-react'
import { Cover } from '../Cover'
import { ContextMenuFor } from '../menus/menus'
import { PlayButton } from '../common/controls'
import { useScrollContainer, useScrollMargin } from '../layout/ScrollArea'

function useContextPlaying(type: PlayContext['type'], id: string): boolean {
  return usePlayer((s) => s.isPlaying && s.context?.type === type && s.context.id === id)
}

function playOrToggle(ctx: PlayContext): void {
  const s = usePlayer.getState()
  if (s.context?.type === ctx.type && s.context.id === ctx.id && s.currentId != null) s.toggle()
  else s.playContext(ctx)
}

export function albumContext(album: AlbumRow): PlayContext {
  const tracks = useLibrary.getState().indexes.tracksByAlbum.get(album.id) ?? []
  return { type: 'album', id: String(album.id), name: album.title, trackIds: tracks.map((t) => t.id) }
}

export function artistContext(artist: ArtistRow): PlayContext {
  const tracks = useLibrary.getState().indexes.tracksByArtist.get(artist.id) ?? []
  return { type: 'artist', id: String(artist.id), name: artist.name, trackIds: tracks.map((t) => t.id) }
}

/* ───────── Card shell ───────── */
export function CardShell({
  onOpen,
  art,
  title,
  subtitle,
  playing,
  onPlay,
  playLabel,
  menuContext,
  goTo,
  twoLines
}: {
  /** let the subtitle wrap to a second line (mix descriptions) */
  twoLines?: boolean
  /** right-click menu (play, queue, go to); none when omitted */
  menuContext?: () => PlayContext
  goTo?: { label: string; icon: ReactNode; to: string }
  onOpen: () => void
  art: ReactNode
  title: string
  subtitle: string
  playing: boolean
  onPlay: () => void
  playLabel: string
}) {
  const card = (
    <div
      role="link"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
      className="group relative flex flex-col gap-3 rounded-xl p-3 outline-none transition-colors duration-200 hover:bg-fg/[0.06] focus-visible:bg-fg/[0.08] focus-visible:ring-1 focus-visible:ring-accent/60"
    >
      <div className="relative">
        {art}
        <div
          className={cn(
            'absolute bottom-2 right-2 translate-y-2 opacity-0 transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100',
            playing && 'translate-y-0 opacity-100'
          )}
        >
          <PlayButton playing={playing} onClick={onPlay} label={playLabel} size="md" />
        </div>
      </div>
      <div className="min-w-0">
        <div className="truncate text-[15px] font-semibold text-fg">{title}</div>
        <div className={cn('mt-0.5 text-[13px] text-muted', twoLines ? 'line-clamp-2' : 'truncate')}>{subtitle}</div>
      </div>
    </div>
  )
  return menuContext ? (
    <ContextMenuFor ctx={menuContext} goTo={goTo}>
      {card}
    </ContextMenuFor>
  ) : (
    card
  )
}

export const AlbumCard = memo(function AlbumCard({ album, subtitle }: { album: AlbumRow; subtitle?: string }) {
  const navigate = useNavigate()
  const playing = useContextPlaying('album', String(album.id))
  return (
    <CardShell
      onOpen={() => navigate(`/album/${album.id}`)}
      art={<Cover hash={album.coverHash} size={256} seed={album.title} className="aspect-square w-full shadow-card" rounded="md" alt="" />}
      title={album.title}
      subtitle={subtitle ?? [album.year, album.artist ?? t('library.unknownArtist')].filter(Boolean).join(' • ')}
      playing={playing}
      onPlay={() => playOrToggle(albumContext(album))}
      playLabel={t('player.playAlbum', { name: album.title })}
      menuContext={() => albumContext(album)}
      goTo={album.artistId != null ? { label: t('menu.goToArtist'), icon: <Mic2 className="h-4 w-4" />, to: `/artist/${album.artistId}` } : undefined}
    />
  )
})

export const PlaylistCard = memo(function PlaylistCard({ playlist }: { playlist: PlaylistSummary }) {
  const navigate = useNavigate()
  const playing = useContextPlaying('playlist', String(playlist.id))
  return (
    <CardShell
      onOpen={() => navigate(`/playlist/${playlist.id}`)}
      art={<PlaylistArt playlist={playlist} size={256} className="aspect-square w-full shadow-card" />}
      title={playlist.name}
      subtitle={`${playlist.kind === 'smart' ? t('playlists.smart') : t('kinds.playlist')} • ${t('library.songCount', { count: playlist.trackCount })}`}
      playing={playing}
      onPlay={() => void playPlaylist(playlist.id)}
      playLabel={t('player.playAlbum', { name: playlist.name })}
    />
  )
})

export const ArtistCard = memo(function ArtistCard({ artist }: { artist: ArtistRow }) {
  const navigate = useNavigate()
  const playing = useContextPlaying('artist', String(artist.id))
  return (
    <CardShell
      onOpen={() => navigate(`/artist/${artist.id}`)}
      art={<Cover hash={artist.coverHash} size={256} seed={artist.name} className="aspect-square w-full shadow-card" rounded="full" kind="artist" alt="" />}
      title={artist.name}
      subtitle={t('kinds.artist')}
      playing={playing}
      onPlay={() => playOrToggle(artistContext(artist))}
      playLabel={t('player.playAlbum', { name: artist.name })}
      menuContext={() => artistContext(artist)}
    />
  )
})

/* ───────── Horizontal shelf (Home) ───────── */
/** One row of cards; shows as many as fit the width. */
export function Shelf<T>({
  title,
  items,
  getKey,
  render,
  minWidth = 180
}: {
  title: string
  items: T[]
  getKey: (item: T) => string | number
  render: (item: T) => ReactNode
  minWidth?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [cols, setCols] = useState(5)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setCols(Math.max(2, Math.floor(e.contentRect.width / minWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [minWidth])
  if (items.length === 0) return null
  return (
    <section className="px-4 md:px-6">
      <h2 className="mb-1 px-3 text-[22px] font-bold tracking-tight text-fg">{title}</h2>
      <div ref={ref} className="grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {items.slice(0, cols).map((item) => (
          <div key={getKey(item)} className="min-w-0">
            {render(item)}
          </div>
        ))}
      </div>
    </section>
  )
}

/* ───────── Virtualised responsive grid (Library) ───────── */
export function VirtualGrid<T>({
  items,
  minWidth = 180,
  extraHeight = 64,
  getKey,
  render
}: {
  items: T[]
  minWidth?: number
  extraHeight?: number
  getKey: (item: T) => string | number
  render: (item: T) => ReactNode
}) {
  const scroller = useScrollContainer()
  const ref = useRef<HTMLDivElement>(null)
  const margin = useScrollMargin(ref)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const cols = Math.max(2, Math.floor(width / minWidth) || 2)
  const colWidth = width / cols
  const rowHeight = Math.round(colWidth - 24 + extraHeight + 24)
  const rows = Math.ceil(items.length / cols)

  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 3,
    scrollMargin: margin
  })

  useEffect(() => {
    virtualizer.measure()
  }, [rowHeight, virtualizer])

  return (
    <div ref={ref} className="relative w-full" style={{ height: rows * rowHeight }}>
      {width > 0 &&
        virtualizer.getVirtualItems().map((v) => (
          <div
            key={v.key}
            className="absolute left-0 top-0 grid w-full"
            style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, height: rowHeight, transform: `translateY(${v.start - virtualizer.options.scrollMargin}px)` }}
          >
            {items.slice(v.index * cols, v.index * cols + cols).map((item) => (
              <div key={getKey(item)} className="min-w-0">
                {render(item)}
              </div>
            ))}
          </div>
        ))}
    </div>
  )
}
