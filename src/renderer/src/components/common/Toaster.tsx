import { AnimatePresence, motion } from 'motion/react'
import { useToasts } from '../../stores/toast'

export function Toaster() {
  const items = useToasts((s) => s.items)
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[100px] z-50 flex justify-center" role="status" aria-live="polite">
      <AnimatePresence>
        {items.map((it) => (
          <motion.div
            key={it.id}
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}
            className="rounded-full bg-fg px-4 py-2 text-sm font-medium text-bg shadow-lg"
          >
            {it.message}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
