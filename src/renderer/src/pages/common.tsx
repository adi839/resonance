import { Compass } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { t } from '@shared/i18n'

export function NotFound() {
  return (
    <EmptyState icon={<Compass className="h-10 w-10" />} title={t('library.noResults')}>
      <Link to="/" className="text-sm font-semibold text-accent hover:underline">
        {t('nav.home')}
      </Link>
    </EmptyState>
  )
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-8 text-center">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-fg/[0.06] text-muted">{icon}</div>
      <h2 className="text-2xl font-bold tracking-tight text-fg">{title}</h2>
      {children}
    </div>
  )
}

export function HeaderSkeleton() {
  return (
    <div className="flex items-end gap-6 px-8 pb-6 pt-16" aria-busy>
      <div className="skeleton h-[232px] w-[232px] rounded-md" />
      <div className="flex flex-1 flex-col gap-4 pb-2">
        <div className="skeleton h-4 w-20 rounded" />
        <div className="skeleton h-14 w-2/3 rounded-lg" />
        <div className="skeleton h-4 w-1/3 rounded" />
      </div>
    </div>
  )
}

export function GridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-1 px-4 md:px-6" aria-busy>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3 p-3">
          <div className="skeleton aspect-square w-full rounded-md" />
          <div className="skeleton h-4 w-3/4 rounded" />
          <div className="skeleton h-3 w-1/2 rounded" />
        </div>
      ))}
    </div>
  )
}
