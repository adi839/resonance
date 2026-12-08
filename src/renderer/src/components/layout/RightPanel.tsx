import { AnimatePresence, motion } from 'motion/react'
import { useSettings } from '../../stores/settings'
import { QueuePanel } from '../queue/QueuePanel'

/** Toggleable right column (Queue now; Lyrics and Now Playing info arrive in M3/M5). */
export function RightPanel() {
  const panel = useSettings((s) => s.settings?.ui.rightPanel ?? null)
  return (
    <AnimatePresence initial={false}>
      {panel === 'queue' && (
        <motion.aside
          key="queue"
          aria-label="Queue"
          // width snaps (no per-frame relayout of the main lists); the panel itself slides and fades
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 24 }}
          transition={{ type: 'spring', stiffness: 420, damping: 40 }}
          className="w-[340px] shrink-0 overflow-hidden rounded-xl bg-elevated max-[1100px]:w-[300px]"
        >
          <QueuePanel />
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

export function toggleQueuePanel(): void {
  const s = useSettings.getState()
  const open = s.settings?.ui.rightPanel === 'queue'
  void s.update({ ui: { rightPanel: open ? null : 'queue' } })
}
