import { ArrowLeft, ExternalLink, Home, ListPlus, RotateCw, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { t } from '@shared/i18n'
import { LISTEN_SERVICES } from '@shared/listenOnline'
import { cn } from '../../lib/util'
import { clearRecentSearches, closeListenPanel, listenNav, setListenService, useListen, useListenPanelOpen, useListenService } from '../../stores/listenOnline'
import { openGetSong } from '../../stores/getSong'
import { IconButton, Tooltip } from '../common/controls'

/**
 * Listen online (D196, D204, D223): Resonance's own search box over a small browser with YouTube Music's,
 * YouTube's or Spotify's pages (the switch above the box), in the right column (not a page of its own). The
 * browser lives in ListenOnlineHost and sits over this panel's lower part, so its music goes on after the panel
 * closes.
 */
export function OnlinePanel() {
  const area = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const open = useListenPanelOpen()
  const { canGoBack, loading, query } = useListen(useShallow((s) => ({ canGoBack: s.canGoBack, loading: s.loading, query: s.query })))
  const service = useListenService()
  const serviceName = t(`listen.services.${service}`)
  const [words, setWords] = useState(query)
  useEffect(() => setWords(query), [query])

  // the view shows over the browser area while the panel is open (hidden at once when it starts to close);
  // it is made by the first search (or Home), not by opening the panel
  useLayoutEffect(() => {
    if (!open) return
    useListen.setState({ anchor: area.current })
    return () => useListen.setState({ anchor: null })
  }, [open])
  // opened without a search: ready to type
  useEffect(() => {
    if (open && !useListen.getState().query) input.current?.focus()
  }, [open])

  return (
    <div className="flex h-full flex-col" data-testid="listen-panel">
      <div className="flex h-14 shrink-0 items-center gap-0.5 pl-5 pr-3">
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold">{t('listen.title')}</h2>
        <IconButton label={t('listen.back')} size="sm" disabled={!canGoBack} onClick={listenNav.back} data-testid="listen-back">
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <IconButton label={t('listen.homeOf', { service: serviceName })} size="sm" onClick={listenNav.home} data-testid="listen-home">
          <Home className="h-4 w-4" />
        </IconButton>
        <IconButton label={t('listen.reload')} size="sm" onClick={listenNav.reload} data-testid="listen-reload">
          <RotateCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </IconButton>
        <IconButton label={t('listen.openInBrowser')} size="sm" onClick={listenNav.openInBrowser} data-testid="listen-browser">
          <ExternalLink className="h-4 w-4" />
        </IconButton>
        <IconButton label={t('listen.close')} size="sm" onClick={closeListenPanel} data-testid="listen-close">
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="flex shrink-0 items-center gap-2 px-4 pb-2.5">
        <div role="group" aria-label={t('listen.service')} className="flex shrink-0 gap-2" data-testid="listen-service">
          {LISTEN_SERVICES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={service === s}
              onClick={() => setListenService(s, words)}
              className={cn(
                'rounded-full px-3.5 py-1 text-[13px] font-semibold transition-colors',
                service === s ? 'bg-fg text-bg' : 'bg-fg/[0.07] text-fg hover:bg-fg/[0.12]'
              )}
              data-testid={`listen-service-${s}`}
            >
              {t(`listen.services.${s}`)}
            </button>
          ))}
        </div>
        {/* Get this song (D219): into a playlist, then a free download or a store; never from the service. Its
            name shows on hover: beside three services there is room for its icon only (D223) */}
        <Tooltip label={t('getSong.button')}>
          <button
            type="button"
            aria-label={t('getSong.button')}
            onClick={() => void openGetSong()}
            className="ml-auto flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full text-muted ring-1 ring-inset ring-line transition-colors hover:bg-fg/[0.07] hover:text-fg"
            data-testid="listen-get-song"
          >
            <ListPlus className="h-4 w-4" aria-hidden />
          </button>
        </Tooltip>
      </div>
      <form
        role="search"
        className="shrink-0 px-4 pb-3"
        onSubmit={(e) => {
          e.preventDefault()
          listenNav.search(words)
        }}
      >
        <label className="flex h-10 items-center gap-2 rounded-full bg-fg/[0.07] pl-3.5 pr-1 ring-accent transition-colors focus-within:bg-fg/[0.1] focus-within:ring-2">
          <Search className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          <input
            ref={input}
            value={words}
            onChange={(e) => setWords(e.target.value)}
            placeholder={t('listen.searchPlaceholder', { service: serviceName })}
            aria-label={t('listen.searchPlaceholder', { service: serviceName })}
            maxLength={200}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-subtle"
            data-testid="listen-search"
          />
          {words && (
            <IconButton
              label={t('search.clear')}
              size="sm"
              type="button"
              onClick={() => {
                setWords('')
                input.current?.focus()
              }}
            >
              <X className="h-3.5 w-3.5" />
            </IconButton>
          )}
        </label>
        {service === 'spotify' ? (
          <p className="mt-2 px-1 text-[11px] leading-4 text-subtle" data-testid="listen-note">
            {t('listen.noteSpotify')}{' '}
            <button type="button" onClick={listenNav.openInBrowser} className="font-semibold text-muted underline-offset-2 hover:text-fg hover:underline" data-testid="listen-play-browser">
              {t('listen.playInBrowser')}
            </button>
          </p>
        ) : (
          <p className="mt-2 px-1 text-[11px] leading-4 text-subtle" data-testid="listen-note">
            {t(service === 'videos' ? 'listen.noteVideos' : 'listen.note')}
          </p>
        )}
      </form>
      <div ref={area} className="relative min-h-0 flex-1" data-testid="listen-area">
        <StartHere />
      </div>
    </div>
  )
}

/** Before the first search (no page loaded yet): what to do, and the last searches. */
function StartHere() {
  const started = useListen((s) => s.open)
  const recent = useListen((s) => s.recent)
  const service = useListenService()
  if (started) return null
  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 pb-6 pt-6" data-testid="listen-start">
      <div className="flex flex-col items-center px-4 text-center">
        <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-fg/[0.07] text-muted">
          <Search className="h-6 w-6" aria-hidden />
        </span>
        <p className="text-[17px] font-bold">{t('listen.startTitle')}</p>
        <p className="mt-1.5 max-w-xs text-sm text-muted">{t(service === 'videos' ? 'listen.startHintVideos' : 'listen.startHint')}</p>
      </div>
      {recent.length > 0 && (
        <section className="mt-8" aria-label={t('listen.recent')}>
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="text-xs font-bold uppercase tracking-[0.08em] text-subtle">{t('listen.recent')}</h3>
            <button type="button" onClick={clearRecentSearches} className="text-xs font-semibold text-muted hover:text-fg" data-testid="listen-recent-clear">
              {t('listen.recentClear')}
            </button>
          </div>
          <ul className="flex flex-wrap gap-2">
            {recent.map((w) => (
              <li key={w}>
                <button
                  type="button"
                  onClick={() => listenNav.search(w)}
                  className="max-w-[240px] truncate rounded-full bg-fg/[0.07] px-3.5 py-1.5 text-sm font-medium transition-colors hover:bg-fg/[0.12]"
                  data-testid="listen-recent"
                >
                  {w}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
