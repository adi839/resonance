import { BarChart3 } from 'lucide-react'
import { t } from '@shared/i18n'
import { EmptyState } from './common'

/** Placeholder until M4 (history, stats, Wrapped). */
export function StatsPage() {
  return (
    <EmptyState icon={<BarChart3 className="h-9 w-9" />} title={t('stats.title')}>
      <p className="max-w-[420px] text-sm text-muted">{t('stats.comingSoon')}</p>
    </EmptyState>
  )
}
