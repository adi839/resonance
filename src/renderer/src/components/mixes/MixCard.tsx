import { memo } from 'react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { MixSummary } from '@shared/types'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { mixArtists, mixContext, mixExplanation, mixTitle } from '../../stores/recs'
import { CardShell } from '../cards/Cards'
import { Cover } from '../Cover'

const DAILY = ['#7c5cf0', '#e05a8a', '#22a06b', '#e0902f', '#3b82f6', '#c2410c']
const KIND: Record<Exclude<MixSummary['kind'], 'daily'>, string> = {
  discover: '#0e9ac7',
  onRepeat: '#db2777',
  repeatRewind: '#b7791f',
  timeCapsule: '#8b5e34',
  recentlyAdded: '#0f9f74'
}

export function mixColor(m: Pick<MixSummary, 'kind' | 'slot'>): string {
  return m.kind === 'daily' ? DAILY[(m.slot - 1 + DAILY.length) % DAILY.length] : KIND[m.kind]
}

/** Mix artwork: a collage of the mix's covers under a colour wash, with the mix's name on it. */
export function MixArt({ mix, className, titleClassName }: { mix: MixSummary; className?: string; titleClassName?: string }) {
  const trackById = useLibrary((s) => s.trackById)
  const covers = mix.coverTrackIds.map((id) => trackById.get(id)).filter((x) => !!x)
  const color = mixColor(mix)
  return (
    <div className={cn('@container relative overflow-hidden rounded-md', className)} style={{ background: `linear-gradient(140deg, ${color} 0%, #121214 100%)` }}>
      {covers.length >= 4 ? (
        <div className="absolute inset-0 grid grid-cols-2 grid-rows-2">
          {covers.slice(0, 4).map((c) => (
            <Cover key={c.id} hash={c.coverHash} size={256} seed={c.album ?? c.title} className="h-full w-full" rounded="sm" />
          ))}
        </div>
      ) : covers[0] ? (
        <Cover hash={covers[0].coverHash} size={640} seed={covers[0].album ?? covers[0].title} className="absolute inset-0 h-full w-full" rounded="sm" />
      ) : null}
      <div className="absolute inset-0" style={{ background: `linear-gradient(to top, ${color} 0%, ${color}cc 26%, ${color}33 58%, transparent 80%)` }} />
      <div className="absolute inset-x-0 bottom-0 p-[6cqw]">
        <div className={cn('text-[12cqw] font-black leading-[0.95] tracking-[-0.03em] text-white drop-shadow-[0_2px_8px_rgb(0_0_0/0.35)]', titleClassName)}>{mixTitle(mix)}</div>
      </div>
    </div>
  )
}

/** A mix on the Home shelf: opens the mix; the play button loads and plays it. */
export const MixCard = memo(function MixCard({ mix }: { mix: MixSummary }) {
  const navigate = useNavigate()
  const playing = usePlayer((s) => s.isPlaying && s.context?.type === 'mix' && s.context.id === mix.key)
  const subtitle = mix.kind === 'daily' && !mix.coldStart ? mixArtists(mix) || mixExplanation(mix) : mixExplanation(mix)
  return (
    <div data-testid="mix-card" data-mix={mix.key}>
      <CardShell
        onOpen={() => navigate(`/mix/${mix.key}`)}
        art={<MixArt mix={mix} className="aspect-square w-full shadow-card" />}
        title={mixTitle(mix)}
        subtitle={subtitle}
        twoLines
        playing={playing}
        onPlay={() => void playMix(mix)}
        playLabel={t('player.playAlbum', { name: mixTitle(mix) })}
      />
    </div>
  )
})

export async function playMix(mix: MixSummary): Promise<void> {
  const s = usePlayer.getState()
  if (s.context?.type === 'mix' && s.context.id === mix.key && s.currentId != null) {
    s.toggle()
    return
  }
  const detail = await window.resonance.recs.mix(mix.key).catch(() => null)
  if (detail?.trackIds.length) usePlayer.getState().playContext(mixContext(detail, detail.trackIds))
}
