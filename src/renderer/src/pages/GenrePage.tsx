import { useMemo } from 'react'
import { useParams } from 'react-router'
import { t } from '@shared/i18n'
import type { TrackRow } from '@shared/types'
import { PlayButton } from '../components/common/controls'
import { PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/tracks/TrackList'
import { genreColor } from '../lib/genreColor'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { HeaderSkeleton, NotFound } from './common'

const EMPTY: TrackRow[] = []

export function GenrePage() {
  const genreId = Number(useParams().id)
  const genre = useLibrary((s) => s.genreById.get(genreId))
  const status = useLibrary((s) => s.status)
  const raw = useLibrary((s) => s.indexes.tracksByGenre.get(genreId)) ?? EMPTY
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'genre' && s.context.id === String(genreId))
  const tracks = useMemo(
    () => [...raw].sort((a, b) => a.artist.localeCompare(b.artist) || (a.album ?? '').localeCompare(b.album ?? '') || (a.trackNo ?? 0) - (b.trackNo ?? 0)),
    [raw]
  )

  if (!genre) return status === 'ready' ? <NotFound /> : <HeaderSkeleton />
  const ctx = { type: 'genre' as const, id: String(genre.id), name: genre.name }

  return (
    <div>
      <PageHeader kind={t('kinds.genre')} title={genre.name} color={genreColor(genre.name)} meta={<span>{t('library.songCount', { count: genre.trackCount })}</span>} />
      <div className="relative px-8 pb-6 pt-2">
        <PlayButton
          playing={playing}
          label={t('player.playAlbum', { name: genre.name })}
          onClick={() => {
            const s = usePlayer.getState()
            if (s.context?.type === 'genre' && s.context.id === ctx.id && s.currentId != null) s.toggle()
            else s.playContext({ ...ctx, trackIds: tracks.map((x) => x.id) }, 0)
          }}
        />
      </div>
      <TrackList tracks={tracks} context={ctx} />
    </div>
  )
}
