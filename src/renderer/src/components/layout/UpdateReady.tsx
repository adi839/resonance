import { ArrowDownToLine } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { followUpdates, useUpdates } from '../../stores/updates'
import { Tooltip } from '../common/controls'

/**
 * A downloaded update (D215), in the sidebar above Settings: it installs when the app closes; Restart installs
 * it now and opens the app again. Nothing shows while a check or download runs.
 */
export function UpdateReady({ collapsed }: { collapsed: boolean }) {
  useEffect(() => followUpdates(), [])
  const version = useUpdates((s) => (s.status?.state === 'ready' ? s.status.version : null))
  const restart = (): void => void window.resonance.updates.restart()
  const hint = version ? t('updates.pillHint', { version }) : ''
  return (
    <AnimatePresence>
      {version && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          role="status"
          data-testid="update-ready"
          className="flex items-center gap-3 rounded-lg bg-fg/[0.05] px-3 py-2 text-xs"
        >
          {collapsed ? (
            <Tooltip label={hint} side="right">
              <button type="button" onClick={restart} aria-label={hint} className="mx-auto flex h-6 w-6 items-center justify-center text-accent">
                <ArrowDownToLine className="h-5 w-5" />
              </button>
            </Tooltip>
          ) : (
            <>
              <ArrowDownToLine className="h-5 w-5 shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-medium text-fg" title={hint}>
                {t('updates.pill')}
              </span>
              <button
                type="button"
                onClick={restart}
                title={hint}
                data-testid="update-restart"
                className="shrink-0 rounded-full bg-accent px-3 py-1 text-[11px] font-bold text-accent-fg transition hover:brightness-110"
              >
                {t('updates.pillRestart')}
              </button>
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
