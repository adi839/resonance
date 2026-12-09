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

/** Track-row placeholders (songs list, search results). Widths vary so it doesn't look like a barcode. */
export function ListSkeleton({ rows = 12, className }: { rows?: number; className?: string }) {
  return (
    <div className={className ?? 'px-4 md:px-6'} aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-14 items-center gap-3 px-4">
          <div className="skeleton h-10 w-10 shrink-0 rounded-[4px]" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="skeleton h-3.5 rounded" style={{ width: `${38 + ((i * 37) % 30)}%` }} />
            <div className="skeleton h-3 rounded" style={{ width: `${18 + ((i * 53) % 18)}%` }} />
          </div>
          <div className="skeleton hidden h-3 w-10 rounded sm:block" />
        </div>
      ))}
    </div>
  )
}

/** Search page placeholder: top result card + a few rows. */
export function SearchSkeleton() {
  return (
    <div className="delayed-in grid gap-6 px-8 @[900px]:grid-cols-[minmax(320px,2fr)_3fr]" aria-busy data-testid="search-skeleton">
      <div>
        <div className="skeleton mb-3 h-6 w-32 rounded" />
        <div className="skeleton h-[220px] rounded-xl" />
      </div>
      <div>
        <div className="skeleton mb-3 h-6 w-24 rounded" />
        <ListSkeleton rows={4} className="-mx-4" />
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
