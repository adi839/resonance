import { Heart } from 'lucide-react'
import { motion } from 'motion/react'
import { t } from '@shared/i18n'
import { cn } from '../../lib/util'
import { toggleLike, useIsLiked } from '../../stores/feedback'

/**
 * The heart (M6). Filled in the accent colour when liked; `hoverOnly` hides an unliked heart until its
 * row (a `group`) is hovered or focused, like the song lists people know.
 */
export function LikeButton({ trackId, size = 'md', hoverOnly = false, className }: { trackId: number; size?: 'sm' | 'md' | 'lg'; hoverOnly?: boolean; className?: string }) {
  const liked = useIsLiked(trackId)
  const px = size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-6 w-6' : 'h-[18px] w-[18px]'
  return (
    <motion.button
      type="button"
      data-testid="like-button"
      aria-pressed={liked}
      aria-label={t(liked ? 'likes.unlike' : 'likes.like')}
      title={t(liked ? 'likes.unlike' : 'likes.like')}
      whileTap={{ scale: 0.82 }}
      onClick={(e) => {
        e.stopPropagation()
        toggleLike(trackId)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full outline-none transition-[color,opacity] focus-visible:ring-1 focus-visible:ring-accent/70',
        size === 'lg' ? 'h-10 w-10' : 'h-8 w-8',
        liked ? 'text-accent' : 'text-muted hover:text-fg',
        hoverOnly && !liked && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-visible:opacity-100',
        className
      )}
    >
      <motion.span key={String(liked)} initial={liked ? { scale: 0.6 } : false} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 520, damping: 16 }} className="flex">
        <Heart className={px} fill={liked ? 'currentColor' : 'none'} strokeWidth={liked ? 0 : 2} />
      </motion.span>
    </motion.button>
  )
}
