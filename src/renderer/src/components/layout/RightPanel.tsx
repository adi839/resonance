import { X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useNavigate } from 'react-router'
import { t } from '@shared/i18n'
import type { RightPanel as PanelId } from '@shared/settings'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { useSettings } from '../../stores/settings'
import { useUi } from '../../stores/ui'
import { IconButton } from '../common/controls'
import { LyricsView } from '../lyrics/LyricsView'
import { closeRightPanel, QueuePanel } from '../queue/QueuePanel'
import { OnlinePanel } from '../listen/OnlinePanel'
import { useListenOn } from '../../stores/listenOnline'
import { cn } from '../../lib/util'

/** Toggleable right column: the queue, the lyrics of what is playing, or Listen online (D196). */
export function RightPanel() {
  const panel = useSettings((s) => s.settings?.ui.rightPanel ?? null)
  const listenOn = useListenOn()
  const shown = panel === 'queue' || panel === 'lyrics' || (panel === 'online' && listenOn) ? panel : null
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.aside
          key="right-panel"
          aria-label={shown === 'queue' ? t('player.queue') : shown === 'online' ? t('listen.title') : t('lyrics.title')}
          data-panel={shown}
          // width snaps (no per-frame relayout of the main lists); the panel itself slides and fades
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 24 }}
          transition={{ type: 'spring', stiffness: 420, damping: 40 }}
          // Listen online is wider: YouTube Music's pages need the room
          className={cn(
            'shrink-0 overflow-hidden rounded-xl bg-elevated',
            shown === 'online' ? 'w-[440px] max-[1100px]:w-[380px]' : 'w-[340px] max-[1100px]:w-[300px]'
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={shown} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="h-full">
              {shown === 'queue' ? <QueuePanel /> : shown === 'online' ? <OnlinePanel /> : <LyricsPanel />}
            </motion.div>
          </AnimatePresence>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}

function LyricsPanel() {
  const navigate = useNavigate()
  const currentId = usePlayer((s) => s.currentId)
  const title = useLibrary((s) => (currentId != null ? s.trackById.get(currentId)?.title : undefined))
  // Now Playing covers the panel and shows the lyrics itself: no second view following along underneath
  const covered = useUi((s) => s.nowPlaying)
  return (
    <div className="lyrics-panel-bg flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 pl-5 pr-4">
        <h2 className="text-[15px] font-bold">{t('lyrics.title')}</h2>
        <div className="flex-1" />
        <IconButton label={t('lyrics.close')} size="sm" onClick={closeRightPanel}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      {!covered && <LyricsView trackId={currentId} title={title} variant="panel" onOpenSettings={() => navigate('/settings')} className="min-h-0 flex-1" />}
    </div>
  )
}

function togglePanel(id: PanelId): void {
  const s = useSettings.getState()
  void s.update({ ui: { rightPanel: s.settings?.ui.rightPanel === id ? null : id } })
}

export const toggleQueuePanel = (): void => togglePanel('queue')
export const toggleLyricsPanel = (): void => togglePanel('lyrics')
