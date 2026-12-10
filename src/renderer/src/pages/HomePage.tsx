import { FolderOpen, Play } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { AlbumRow, ArtistRow, RecentItem } from '@shared/types'
import { AlbumCard, albumContext, ArtistCard, Shelf } from '../components/cards/Cards'
import { Cover } from '../components/Cover'
import { useHero } from '../components/layout/ScrollArea'
import { EqBars } from '../components/tracks/EqBars'
import { MixCard } from '../components/mixes/MixCard'
import { useFeedback } from '../stores/feedback'
import { useLibrary } from '../stores/library'
import { useMixes } from '../stores/recs'
import { usePlayer } from '../stores/player'
import { useHistoryChanged } from '../lib/stats'
import { EmptyState, GridSkeleton } from './common'

type RecentCard = { key: string; album: AlbumRow } | { key: string; artist: ArtistRow }

/** Home's "Recently played": the contexts played from most recently (main dedupes them), as cards. */
function useRecentlyPlayed(limit = 16): RecentCard[] {
  const [items, setItems] = useState<RecentItem[]>([])
  const [tick, setTick] = useState(0)
  useHistoryChanged(() => setTick((n) => n + 1), 800)
  useEffect(() => {
    let alive = true
    window.resonance.history
      .recent(limit)
      .then((r) => alive && setItems(r))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [limit, tick])
  const albumById = useLibrary((s) => s.albumById)
  const artistById = useLibrary((s) => s.artistById)
  const trackById = useLibrary((s) => s.trackById)
  return useMemo(() => {
    const out: RecentCard[] = []
    const seen = new Set<string>()
    const add = (c: RecentCard): void => {
      if (seen.has(c.key)) return
      seen.add(c.key)
      out.push(c)
    }
    for (const it of items) {
      if (it.kind === 'artist') {
        const a = artistById.get(it.id)
        if (a) add({ key: `ar${a.id}`, artist: a })
        continue
      }
      // albums as themselves; genres and loose tracks fall back to the album of the last track played
      const albumId = it.kind === 'album' ? it.id : trackById.get(it.trackId)?.albumId
      const al = albumId != null ? albumById.get(albumId) : undefined
      if (al) add({ key: `al${al.id}`, album: al })
    }
    return out
  }, [items, albumById, artistById, trackById])
}

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return t('greeting.night')
  if (h < 12) return t('greeting.morning')
  if (h < 18) return t('greeting.afternoon')
  return t('greeting.evening')
}

/** Stable daily shuffle so "quick picks" change once a day. */
function dailyPick<T>(items: T[], n: number): T[] {
  const day = Math.floor(Date.now() / 86_400_000)
  let seed = day * 2654435761
  const rand = (): number => {
    seed = (seed ^ (seed << 13)) >>> 0
    seed = (seed ^ (seed >>> 17)) >>> 0
    seed = (seed ^ (seed << 5)) >>> 0
    return seed / 4294967296
  }
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, n)
}

function QuickTile({ album }: { album: AlbumRow }) {
  const navigate = useNavigate()
  const active = usePlayer((s) => s.context?.type === 'album' && s.context.id === String(album.id))
  const playing = usePlayer((s) => s.isPlaying)
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={() => navigate(`/album/${album.id}`)}
      onKeyDown={(e) => e.key === 'Enter' && navigate(`/album/${album.id}`)}
      className="group flex h-16 items-center gap-3 overflow-hidden rounded-md bg-fg/[0.07] pr-3 outline-none transition-colors hover:bg-fg/[0.13] focus-visible:ring-1 focus-visible:ring-accent/60"
    >
      <Cover hash={album.coverHash} size={64} seed={album.title} className="h-16 w-16 shadow-card" rounded="sm" />
      <span className="min-w-0 flex-1 truncate text-sm font-bold">{album.title}</span>
      {active ? (
        <EqBars playing={playing} className="mr-1" />
      ) : (
        <motion.button
          type="button"
          aria-label={t('player.playAlbum', { name: album.title })}
          whileTap={{ scale: 0.92 }}
          onClick={(e) => {
            e.stopPropagation()
            usePlayer.getState().playContext(albumContext(album))
          }}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        >
          <Play className="ml-0.5 h-4 w-4" fill="currentColor" strokeWidth={0} />
        </motion.button>
      )}
    </div>
  )
}

export function HomePage() {
  const status = useLibrary((s) => s.status)
  const albums = useLibrary((s) => s.albums)
  const artists = useLibrary((s) => s.artists)
  const folders = useLibrary((s) => s.folders)
  const scanning = useLibrary((s) => s.scan.running)

  const recent = useMemo(() => [...albums].sort((a, b) => b.addedAt - a.addedAt || b.id - a.id).slice(0, 16), [albums])
  const quick = useMemo(() => dailyPick(albums, 8), [albums])
  const topArtists = useMemo(() => [...artists].sort((a, b) => b.trackCount - a.trackCount).slice(0, 16), [artists])
  const played = useRecentlyPlayed()
  const mixes = useMixes((s) => s.mixes)
  const trackCount = useLibrary((s) => s.tracks.length)
  const feedback = useFeedback((s) => s.hidden.size + s.blockedArtists.size * 1000 + s.liked.size * 1_000_000)
  // the worker keeps the day's mixes; asking again is cheap and picks up library or feedback changes
  useEffect(() => {
    if (status === 'ready' && trackCount > 0) void useMixes.getState().load()
  }, [status, trackCount, feedback])
  useHero('#46327f', 340)

  return (
    <div className="relative pb-12">
      <div className="relative px-8 pb-6 pt-8">
        <h1 className="text-[32px] font-black tracking-[-0.03em]">{greeting()}</h1>
      </div>

      {status !== 'ready' ? (
        <GridSkeleton count={8} />
      ) : albums.length === 0 ? (
        <EmptyState icon={<FolderOpen className="h-9 w-9" />} title={scanning ? t('library.scanning') : t('library.empty')}>
          {!scanning && folders.length === 0 && (
            <Link to="/settings" className="text-sm font-semibold text-accent hover:underline">
              {t('library.emptyHint')}
            </Link>
          )}
        </EmptyState>
      ) : (
        <div className="relative flex flex-col gap-10">
          <div className="grid grid-cols-2 gap-2 px-8 @[1000px]:grid-cols-4">
            {quick.map((a) => (
              <QuickTile key={a.id} album={a} />
            ))}
          </div>
          {mixes && mixes.length > 0 && (
            <div data-testid="made-for-you">
              <Shelf title={t('mixes.madeForYou')} items={mixes} getKey={(m) => m.key} render={(m) => <MixCard mix={m} />} minWidth={190} />
            </div>
          )}
          <Shelf
            title={t('library.recentlyPlayed')}
            items={played}
            getKey={(c) => c.key}
            render={(c) => ('album' in c ? <AlbumCard album={c.album} /> : <ArtistCard artist={c.artist} />)}
          />
          <Shelf title={t('library.recentlyAdded')} items={recent} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} />} />
          <Shelf title={t('library.yourArtists')} items={topArtists} getKey={(a) => a.id} render={(a) => <ArtistCard artist={a} />} />
        </div>
      )}
    </div>
  )
}
