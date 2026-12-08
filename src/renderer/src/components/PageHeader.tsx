import type { ReactNode } from 'react'
import { cn } from '../lib/util'
import { useHero } from './layout/ScrollArea'

interface PageHeaderProps {
  kind: string
  title: string
  meta?: ReactNode
  art?: ReactNode
  /** Header tint, usually from the album palette */
  color?: string
  className?: string
}

/** Big hero header with an album-art driven gradient (smoothly animated via the registered --hero property). */
export function PageHeader({ kind, title, meta, art, color, className }: PageHeaderProps) {
  const len = title.length
  const size = len > 40 ? 'text-4xl' : len > 24 ? 'text-5xl' : len > 14 ? 'text-6xl' : 'text-7xl'
  useHero(color ?? '#3b3b46')
  return (
    <div className={cn('relative', className)}>
      <div className="relative flex items-end gap-6 px-8 pb-6 pt-16">
        {art && <div className="shrink-0">{art}</div>}
        <div className="min-w-0 pb-1">
          <div className="text-sm font-semibold text-fg/90">{kind}</div>
          <h1 className={cn('mt-2 mb-4 line-clamp-2 font-black leading-[1.02] tracking-[-0.035em] text-fg', size)}>{title}</h1>
          {meta && <div className="flex flex-wrap items-center gap-1 text-sm text-fg/80">{meta}</div>}
        </div>
      </div>
    </div>
  )
}

export function Dot() {
  return <span className="px-1 text-fg/50">•</span>
}
