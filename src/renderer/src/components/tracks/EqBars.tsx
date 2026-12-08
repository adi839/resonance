import { cn } from '../../lib/util'

/** Animated equaliser bars shown on the playing row. Freezes when paused. */
export function EqBars({ playing, className }: { playing: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex h-3.5 items-end gap-[2px]', !playing && 'eq-paused', className)} aria-hidden>
      {[0, 0.25, 0.5, 0.15].map((delay, i) => (
        <span
          key={i}
          className="eq-bar block w-[3px] rounded-[1px] bg-accent"
          style={{ height: '100%', animationDelay: `-${delay}s`, animationDuration: `${0.8 + i * 0.12}s` }}
        />
      ))}
    </span>
  )
}
