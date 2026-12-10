import { Pause, Play } from 'lucide-react'
import { motion } from 'motion/react'
import { Slider as RSlider, Tooltip as RTooltip } from 'radix-ui'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '../../lib/util'

/** Mouse clicks don't move focus onto media controls, so Space keeps meaning play/pause. Tab still reaches them. */
export const keepFocus = (e: React.MouseEvent): void => e.preventDefault()

/* ───────── Tooltip ───────── */
export function Tooltip({ label, children, side = 'top' }: { label: string; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Root delayDuration={500}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          sideOffset={6}
          className="z-50 rounded-md bg-surface-active px-2.5 py-1.5 text-xs font-medium text-fg shadow-lg ring-1 ring-line"
        >
          {label}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  )
}

/* ───────── Icon button ───────── */
interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  active?: boolean
  size?: 'sm' | 'md' | 'lg'
  tooltip?: boolean
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, active, size = 'md', tooltip = true, className, children, ...rest },
  ref
) {
  const btn = (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      onMouseDown={keepFocus}
      className={cn(
        'no-drag inline-flex items-center justify-center rounded-full text-muted transition-colors duration-150 hover:text-fg disabled:pointer-events-none disabled:opacity-35',
        size === 'sm' && 'h-8 w-8',
        size === 'md' && 'h-9 w-9',
        size === 'lg' && 'h-11 w-11',
        active && 'text-accent hover:text-accent',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )
  return tooltip ? <Tooltip label={label}>{btn}</Tooltip> : btn
})

/* ───────── Big round play button (cards, headers) ───────── */
interface PlayButtonProps {
  playing: boolean
  onClick: () => void
  label: string
  size?: 'md' | 'lg'
  className?: string
}

export function PlayButton({ playing, onClick, label, size = 'lg', className }: PlayButtonProps) {
  const Icon = playing ? Pause : Play
  return (
    <motion.button
      type="button"
      aria-label={label}
      onMouseDown={keepFocus}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      whileHover={{ scale: 1.06 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: 'spring', stiffness: 500, damping: 28 }}
      className={cn(
        'no-drag inline-flex items-center justify-center rounded-full bg-accent text-accent-fg shadow-[0_8px_24px_-6px_rgb(0_0_0/0.6)]',
        size === 'lg' ? 'h-14 w-14' : 'h-11 w-11',
        className
      )}
    >
      <Icon className={size === 'lg' ? 'h-6 w-6' : 'h-5 w-5'} fill="currentColor" strokeWidth={0} style={playing ? undefined : { marginLeft: 2 }} />
    </motion.button>
  )
}

/* ───────── Slider (seek / volume) ───────── */
interface SliderProps {
  value: number
  max: number
  onChange: (v: number) => void
  onCommit?: (v: number) => void
  label: string
  step?: number
  className?: string
  disabled?: boolean
}

export function Slider({ value, max, onChange, onCommit, label, step = 1, className, disabled }: SliderProps) {
  return (
    <RSlider.Root
      className={cn('group relative flex h-4 touch-none select-none items-center', disabled && 'opacity-40', className ?? 'w-full')}
      value={[Math.min(value, max)]}
      max={max || 1}
      step={step}
      disabled={disabled}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={([v]) => onCommit?.(v)}
      aria-label={label}
    >
      <RSlider.Track className="relative h-1 grow overflow-hidden rounded-full bg-fg/15">
        <RSlider.Range className="absolute h-full rounded-full bg-fg transition-colors group-hover:bg-accent" />
      </RSlider.Track>
      <RSlider.Thumb
        aria-label={label}
        className="block h-3 w-3 scale-0 rounded-full bg-fg shadow-md transition-transform duration-150 group-hover:scale-100 focus-visible:scale-100"
      />
    </RSlider.Root>
  )
}

/* ───────── Pill tabs ───────── */
export function Pill({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors',
        active ? 'bg-fg text-bg' : 'bg-fg/[0.07] text-fg hover:bg-fg/[0.12]'
      )}
    >
      {children}
    </button>
  )
}

/** On/off switch (role="switch"); the label is the visible row text, linked by aria-labelledby or given here. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 disabled:pointer-events-none disabled:opacity-40',
        checked ? 'bg-accent' : 'bg-fg/[0.18] hover:bg-fg/[0.24]'
      )}
    >
      <span
        aria-hidden
        className={cn('absolute left-0.5 h-5 w-5 rounded-full shadow transition-transform duration-200', checked ? 'translate-x-5 bg-accent-fg' : 'translate-x-0 bg-fg')}
      />
    </button>
  )
}

/* ───────── Buttons ───────── */
export function Button({
  variant = 'secondary',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' }) {
  return (
    <button
      type="button"
      className={cn(
        'no-drag inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition-all duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40',
        variant === 'primary' && 'bg-accent text-accent-fg hover:brightness-110',
        variant === 'secondary' && 'bg-fg/[0.08] text-fg ring-1 ring-inset ring-line hover:bg-fg/[0.13]',
        variant === 'ghost' && 'text-muted hover:bg-fg/[0.06] hover:text-fg',
        className
      )}
      {...rest}
    />
  )
}
