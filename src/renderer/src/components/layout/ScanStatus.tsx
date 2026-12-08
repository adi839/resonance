import { CheckCircle2, Loader2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { useLibrary } from '../../stores/library'

/** Compact scan indicator for the sidebar: progress ring while scanning, a brief "up to date" after. */
export function ScanStatus({ collapsed }: { collapsed: boolean }) {
  const scan = useLibrary((s) => s.scan)
  const [showDone, setShowDone] = useState(false)

  useEffect(() => {
    if (!scan.running && scan.finishedAt && Date.now() - scan.finishedAt < 4000) {
      setShowDone(true)
      const id = setTimeout(() => setShowDone(false), 3500)
      return () => clearTimeout(id)
    }
    return undefined
  }, [scan.running, scan.finishedAt])

  const pct = scan.total > 0 ? scan.done / scan.total : 0
  const label =
    scan.phase === 'walking'
      ? t('library.scanWalking')
      : scan.phase === 'finalizing'
        ? t('library.scanFinalizing')
        : t('library.scanProgress', { done: scan.done, total: scan.total })

  return (
    <AnimatePresence>
      {(scan.running || showDone) && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
          role="status"
          aria-live="polite"
          className="flex items-center gap-3 rounded-lg bg-fg/[0.05] px-3 py-2.5 text-xs text-muted"
        >
          {scan.running ? (
            <span className="relative h-5 w-5 shrink-0">
              {scan.phase === 'parsing' && scan.total > 0 ? (
                <svg viewBox="0 0 20 20" className="h-5 w-5 -rotate-90">
                  <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
                  <circle
                    cx="10"
                    cy="10"
                    r="8"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeDasharray={`${pct * 50.27} 50.27`}
                    style={{ transition: 'stroke-dasharray 200ms linear' }}
                  />
                </svg>
              ) : (
                <Loader2 className="h-5 w-5 animate-spin text-accent" />
              )}
            </span>
          ) : (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-accent" />
          )}
          {!collapsed && <span className="min-w-0 truncate tabular">{scan.running ? label : t('library.scanDone')}</span>}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
