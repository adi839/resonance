import { useMemo } from 'react'
import { useParams } from 'react-router'
import { t } from '@shared/i18n'
import type { AlbumRow, TrackRow } from '@shared/types'
import { AlbumCard, artistContext, Shelf } from '../components/cards/Cards'
import { PlayButton } from '../components/common/controls'
import { Cover } from '../components/Cover'
import { Dot, PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/tracks/TrackList'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { HeaderSkeleton, NotFound } from './common'

const EMPTY_T: TrackRow[] = []
const EMPTY_A: AlbumRow[] = []

export function ArtistPage() {
  const artistId = Number(useParams().id)
  const artist = useLibrary((s) => s.artistById.get(artistId))
  const status = useLibrary((s) => s.status)
  const tracks = useLibrary((s) => s.indexes.tracksByArtist.get(artistId)) ?? EMPTY_T
  const ownAlbums = useLibrary((s) => s.indexes.albumsByArtist.get(artistId)) ?? EMPTY_A
  const albumById = useLibrary((s) => s.albumById)
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'artist' && s.context.id === String(artistId))

  const { songs, appearsOn, loose } = useMemo(() => {
    const own = new Set(ownAlbums.map((a) => a.id))
    const appears = new Map<number, AlbumRow>()
    const looseTracks: TrackRow[] = []
    for (const tr of tracks) {
      if (tr.albumId == null) looseTracks.push(tr)
      else if (!own.has(tr.albumId)) {
        const al = albumById.get(tr.albumId)
        if (al) appears.set(al.id, al)
      }
    }
    const sorted = [...tracks].sort(
      (a, b) =>
        (b.year ?? 0) - (a.year ?? 0) ||
        (a.album ?? '').localeCompare(b.album ?? '') ||
        (a.discNo ?? 1) - (b.discNo ?? 1) ||
        (a.trackNo ?? 0) - (b.trackNo ?? 0)
    )
    return { songs: sorted, appearsOn: [...appears.values()], loose: looseTracks }
  }, [tracks, ownAlbums, albumById])

  if (!artist) return status === 'ready' ? <NotFound /> : <HeaderSkeleton />

  const firstAlbum = ownAlbums[0] ?? appearsOn[0]
  const color = firstAlbum?.palette?.darkVibrant ?? firstAlbum?.palette?.dominant
  const onPlay = (): void => {
    const s = usePlayer.getState()
    if (s.context?.type === 'artist' && s.context.id === String(artist.id) && s.currentId != null) s.toggle()
    else s.playContext({ ...artistContext(artist), trackIds: songs.map((x) => x.id) }, 0)
  }

  return (
    <div className="pb-10">
      <PageHeader
        kind={t('kinds.artist')}
        title={artist.name}
        color={color}
        art={<Cover hash={artist.coverHash} size={640} seed={artist.name} kind="artist" rounded="full" className="h-[232px] w-[232px] shadow-[0_12px_48px_-8px_rgb(0_0_0/0.7)]" />}
        meta={
          <>
            <span>{t('library.songCount', { count: artist.trackCount })}</span>
            <Dot />
            <span>{t('library.albumCount', { count: artist.albumCount })}</span>
          </>
        }
      />
      <div className="relative px-8 pb-4 pt-2">
        <PlayButton playing={playing} onClick={onPlay} label={t('player.playAlbum', { name: artist.name })} />
      </div>

      <h2 className="px-8 pb-2 pt-2 text-[22px] font-bold tracking-tight">{t('library.popular')}</h2>
      <TrackList tracks={songs} variant="compact" context={{ type: 'artist', id: String(artist.id), name: artist.name }} />

      <div className="flex flex-col gap-8">
        <Shelf title={t('library.albums')} items={ownAlbums} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} subtitle={a.year ? String(a.year) : t('kinds.album')} />} />
        <Shelf title={t('library.appearsOn')} items={appearsOn} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} />} />
        {loose.length > 0 && songs.length !== loose.length && (
          <div>
            <h2 className="px-8 pb-2 text-[22px] font-bold tracking-tight">{t('library.singles')}</h2>
            <TrackList tracks={loose} variant="compact" context={{ type: 'artist', id: `${artist.id}:loose`, name: artist.name }} />
          </div>
        )}
      </div>
    </div>
  )
}
