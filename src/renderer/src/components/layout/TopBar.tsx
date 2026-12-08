import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import { IconButton } from '../common/controls'
import { Logo } from './Logo'

/** Window title row: drag region, history navigation and the search entry. Windows controls sit on the right (overlay). */
export function TopBar() {
  const navigate = useNavigate()
  const location = useLocation()
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0

  return (
    <header className="drag flex h-11 shrink-0 items-center gap-2 pl-4 pr-[148px]">
      <div className="flex w-[268px] shrink-0 items-center gap-2.5">
        <Logo className="h-6 w-6" />
        <span className="text-[15px] font-semibold tracking-tight text-fg">{t('app.name')}</span>
      </div>
      <div className="flex items-center gap-1">
        <IconButton label={t('nav.back')} size="sm" disabled={idx <= 0} onClick={() => navigate(-1)} className="bg-fg/[0.06]">
          <ChevronLeft className="h-5 w-5" />
        </IconButton>
        <IconButton label={t('nav.forward')} size="sm" onClick={() => navigate(1)} className="bg-fg/[0.06]">
          <ChevronRight className="h-5 w-5" />
        </IconButton>
      </div>
      <div className="flex flex-1 justify-center">
        <button
          type="button"
          onClick={() => navigate('/search')}
          className={`no-drag flex h-9 w-full max-w-[460px] items-center gap-2.5 rounded-full bg-fg/[0.07] px-4 text-sm text-subtle ring-1 ring-inset ring-line transition-colors hover:bg-fg/[0.1] hover:text-muted ${location.pathname === '/search' ? 'ring-fg/30' : ''}`}
        >
          <Search className="h-4 w-4" aria-hidden />
          <span className="flex-1 text-left">{t('nav.search')}</span>
          <kbd className="rounded bg-fg/[0.08] px-1.5 py-0.5 font-sans text-[11px] text-subtle">Ctrl K</kbd>
        </button>
      </div>
    </header>
  )
}
