import { Sparkles } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router'
import { t } from '@shared/i18n'
import type { MixDetail, TrackRow } from '@shared/types'
import { PlayButton } from '../components/common/controls'
import { MixArt, mixColor } from '../components/mixes/MixCard'
import { Dot, PageHeader } from '../components/PageHeader'
import { TrackList } from '../components/tracks/TrackList'
import { formatLongDuration } from '../lib/format'
import { useFeedback } from '../stores/feedback'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { mixContext, mixExplanation, mixTitle } from '../stores/recs'
import { EmptyState, HeaderSkeleton } from './common'

/** One "Made for you" mix (M6): what is in it and why. Hidden songs drop out as soon as they are hidden. */
export function MixPage() {
  const { key = '' } = useParams()
  const [detail, setDetail] = useState<MixDetail | null | undefined>(undefined)
  const hidden = useFeedback((s) => s.hidden)
  const blocked = useFeedback((s) => s.blockedArtists)
  useEffect(() => {
    let alive = true
    setDetail(undefined)
    window.resonance.recs
      .mix(key)
      .then((d) => alive && setDetail(d))
      .catch(() => alive && setDetail(null))
    return () => {
      alive = false
    }
  }, [key, hidden, blocked])
  const trackById = useLibrary((s) => s.trackById)
  const status = useLibrary((s) => s.status)
  const tracks = useMemo(() => (detail?.trackIds ?? []).map((id) => trackById.get(id)).filter((x): x is TrackRow => !!x), [detail, trackById])
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'mix' && s.context.id === key)
  const total = useMemo(() => tracks.reduce((n, x) => n + x.durationMs, 0), [tracks])
  const ctx = useMemo(() => (detail ? mixContext(detail, tracks.map((x) => x.id)) : null), [detail, tracks])

  if (detail === undefined || status !== 'ready') return <HeaderSkeleton />
  if (!detail || !ctx) {
    return (
      <EmptyState icon={<Sparkles className="h-9 w-9" />} title={t('mixes.gone')}>
        <p className="text-sm text-muted">{t('mixes.goneHint')}</p>
      </EmptyState>
    )
  }
  return (
    <div data-testid="mix-page" data-mix={key}>
      <PageHeader
        kind={t('mixes.madeForYou')}
        title={mixTitle(detail)}
        color={mixColor(detail)}
        art={<MixArt mix={detail} className="h-[232px] w-[232px] shadow-[0_12px_48px_-8px_rgb(0_0_0/0.7)]" />}
        meta={
          <>
            <span className="w-full pb-1 text-fg/70">{mixExplanation(detail)}</span>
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
      {detail.coldStart && (
        <div className="mx-8 mb-4 flex items-center gap-3 rounded-lg bg-fg/[0.06] px-4 py-3 text-sm text-fg/80" data-testid="cold-start-note">
          <Sparkles className="h-4 w-4 shrink-0 text-accent" />
          {t('mixes.coldStartNote')}
        </div>
      )}
      <div className="relative px-8 pb-6 pt-2">
        <PlayButton
          playing={playing}
          label={t('player.playAlbum', { name: mixTitle(detail) })}
          onClick={() => {
            const s = usePlayer.getState()
            if (s.context?.type === 'mix' && s.context.id === key && s.currentId != null) s.toggle()
            else s.playContext(ctx)
          }}
        />
      </div>
      <TrackList tracks={tracks} context={ctx} />
    </div>
  )
}
