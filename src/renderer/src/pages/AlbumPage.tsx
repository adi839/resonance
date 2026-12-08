import { Link, useParams } from 'react-router'
import { t } from '@shared/i18n'
import type { TrackRow } from '@shared/types'
import { albumContext } from '../components/cards/Cards'
import { PlayButton } from '../components/common/controls'
import { Cover } from '../components/Cover'
import { Dot, PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/tracks/TrackList'
import { formatLongDuration } from '../lib/format'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { HeaderSkeleton, NotFound } from './common'

const EMPTY: TrackRow[] = []

export function AlbumPage() {
  const albumId = Number(useParams().id)
  const album = useLibrary((s) => s.albumById.get(albumId))
  const tracks = useLibrary((s) => s.indexes.tracksByAlbum.get(albumId)) ?? EMPTY
  const status = useLibrary((s) => s.status)
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'album' && s.context.id === String(albumId))

  if (!album) return status === 'ready' ? <NotFound /> : <HeaderSkeleton />

  const color = album.palette?.darkVibrant ?? album.palette?.dominant ?? album.palette?.darkMuted
  const onPlay = (): void => {
    const s = usePlayer.getState()
    if (s.context?.type === 'album' && s.context.id === String(album.id) && s.currentId != null) s.toggle()
    else s.playContext(albumContext(album), 0)
  }

  return (
    <div>
      <PageHeader
        kind={album.isCompilation ? t('kinds.compilation') : t('kinds.album')}
        title={album.title}
        color={color}
        art={<Cover hash={album.coverHash} size={640} seed={album.title} className="h-[232px] w-[232px] shadow-[0_12px_48px_-8px_rgb(0_0_0/0.7)]" rounded="md" />}
        meta={
          <>
            {album.artistId != null ? (
              <Link to={`/artist/${album.artistId}`} className="font-bold text-fg hover:underline">
                {album.artist}
              </Link>
            ) : (
              <span className="font-bold text-fg">{album.artist ?? t('library.unknownArtist')}</span>
            )}
            {album.year && (
              <>
                <Dot />
                <span>{album.year}</span>
              </>
            )}
            <Dot />
            <span>
              {t('library.songCount', { count: album.trackCount })}, <span className="text-fg/60">{formatLongDuration(album.durationMs)}</span>
            </span>
          </>
        }
      />
      <div className="relative px-8 pb-6 pt-2">
        <PlayButton playing={playing} onClick={onPlay} label={t('player.playAlbum', { name: album.title })} />
      </div>
      <TrackList tracks={tracks} variant="album" context={{ type: 'album', id: String(album.id), name: album.title }} />
    </div>
  )
}
