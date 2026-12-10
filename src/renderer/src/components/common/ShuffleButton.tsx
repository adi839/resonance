import { Shuffle, Sparkles } from 'lucide-react'
import { t } from '@shared/i18n'
import { cn } from '../../lib/util'
import { usePlayer } from '../../stores/player'
import { useSettings } from '../../stores/settings'
import { toast } from '../../stores/toast'
import { IconButton } from './controls'

/** Shuffle with three states: off → shuffle → Smart Shuffle (✨, when offered in Settings) → off. */
export function ShuffleButton({ size, className, iconClassName, dot }: { size?: 'sm' | 'md'; className?: string; iconClassName?: string; dot?: boolean }) {
  const shuffle = usePlayer((s) => s.queue.shuffle)
  const smart = usePlayer((s) => s.queue.shuffle && s.queue.smart)
  const isRadio = usePlayer((s) => s.context?.type === 'radio')
  const offerSmart = useSettings((s) => s.settings?.smartShuffle !== false) && !isRadio
  const label = !shuffle ? t('player.shuffleOff') : smart ? t('player.smartShuffleOn') : offerSmart ? t('player.shuffleToSmart') : t('player.shuffleOn')
  return (
    <IconButton
      label={label}
      size={size}
      active={shuffle}
      aria-pressed={shuffle}
      data-testid="shuffle-button"
      data-state={smart ? 'smart' : shuffle ? 'on' : 'off'}
      onClick={() => {
        const was = usePlayer.getState().queue.smart
        usePlayer.getState().toggleShuffle()
        if (!was && usePlayer.getState().queue.smart) toast(t('player.smartToast'))
      }}
      className={cn('relative', className)}
    >
      <Shuffle className={iconClassName} />
      {smart && <Sparkles aria-hidden className="absolute right-0 top-0 h-3 w-3 text-accent" fill="currentColor" strokeWidth={1.5} />}
      {dot && shuffle && <span className="absolute bottom-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent" aria-hidden />}
    </IconButton>
  )
}
