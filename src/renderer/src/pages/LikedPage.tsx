import { Heart } from 'lucide-react'
import { useMemo } from 'react'
import { t } from '@shared/i18n'
import type { TrackRow } from '@shared/types'
import { PlayButton } from '../components/common/controls'
import { Dot, PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/tracks/TrackList'
import { formatLongDuration } from '../lib/format'
import { cn } from '../lib/util'
import { useFeedback } from '../stores/feedback'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { EmptyState, HeaderSkeleton } from './common'

/** The Liked Songs tile: a violet gradient with a white heart (sidebar, page header). */
export function LikedArt({ className, iconClassName }: { className?: string; iconClassName?: string }) {
  return (
    <div className={cn('flex items-center justify-center rounded-md bg-[linear-gradient(135deg,#3b1d8f_0%,#7c5cf0_55%,#d8b4fe_100%)] text-white', className)}>
      <Heart className={cn('h-1/2 w-1/2 drop-shadow-[0_4px_12px_rgb(0_0_0/0.35)]', iconClassName)} fill="currentColor" strokeWidth={0} />
    </div>
  )
}

const CTX = { type: 'liked' as const, id: 'liked' }

/** Liked Songs (M6): every hearted song, newest first; the date column shows when it was liked. */
export function LikedPage() {
  const liked = useFeedback((s) => s.liked)
  const ready = useFeedback((s) => s.ready)
  const status = useLibrary((s) => s.status)
  const trackById = useLibrary((s) => s.trackById)
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'liked')
  const tracks = useMemo(
    () =>
      [...liked.entries()]
        .sort((a, b) => b[1] - a[1] || b[0] - a[0])
        .map(([id]) => trackById.get(id))
        .filter((x): x is TrackRow => !!x),
    [liked, trackById]
  )
  const ctx = useMemo(() => ({ ...CTX, name: t('likes.title') }), [])
  const total = useMemo(() => tracks.reduce((n, x) => n + x.durationMs, 0), [tracks])
  if (!ready || status !== 'ready') return <HeaderSkeleton />

  return (
    <div data-testid="liked-page">
      <PageHeader
        kind={t('kinds.playlist')}
        title={t('likes.title')}
        color="#4b31a8"
        art={<LikedArt className="h-[232px] w-[232px] shadow-[0_12px_48px_-8px_rgb(0_0_0/0.7)]" />}
        meta={
          <>
            <span>{t('library.songCount', { count: tracks.length })}</span>
            {total > 0 && (
              <>
                <Dot />
                <span>{formatLongDuration(total)}</span>
              </>
            )}
          </>
        }
      />
      {tracks.length === 0 ? (
        <EmptyState icon={<Heart className="h-9 w-9" />} title={t('likes.empty')}>
          <p className="text-sm text-muted">{t('likes.emptyHint')}</p>
        </EmptyState>
      ) : (
        <>
          <div className="relative px-8 pb-6 pt-2">
            <PlayButton
              playing={playing}
              label={t('player.playAlbum', { name: t('likes.title') })}
              onClick={() => {
                const s = usePlayer.getState()
                if (s.context?.type === 'liked' && s.currentId != null) s.toggle()
                else s.playContext({ ...ctx, trackIds: tracks.map((x) => x.id) })
              }}
            />
          </div>
          <TrackList tracks={tracks} context={ctx} dateOf={(x) => liked.get(x.id) ?? x.addedAt} />
        </>
      )}
    </div>
  )
}
