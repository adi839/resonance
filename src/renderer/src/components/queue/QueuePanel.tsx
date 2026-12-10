import { Play, Sparkles, X } from 'lucide-react'
import { motion, Reorder } from 'motion/react'
import { memo, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { t } from '@shared/i18n'
import { upcoming, type QueueItem } from '@shared/core/queue'
import { formatDuration } from '../../lib/format'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { useSettings } from '../../stores/settings'
import { Cover } from '../Cover'
import { IconButton, keepFocus, Pill } from '../common/controls'
import { ScrollArea } from '../layout/ScrollArea'
import { RemoveFromQueueItem, TrackMenuArea } from '../menus/menus'
import { EqBars } from '../tracks/EqBars'

const PAGE = 100

export function closeRightPanel(): void {
  void useSettings.getState().update({ ui: { rightPanel: null } })
}

/** Right panel: what plays now, the priority queue, the rest of the context, and recently played. */
export function QueuePanel() {
  const [tab, setTab] = useState<'queue' | 'recent'>('queue')
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <div role="group" className="flex gap-2">
          <Pill active={tab === 'queue'} onClick={() => setTab('queue')}>
            {t('queue.title')}
          </Pill>
          <Pill active={tab === 'recent'} onClick={() => setTab('recent')}>
            {t('queue.recent')}
          </Pill>
        </div>
        <div className="flex-1" />
        <IconButton label={t('queue.close')} size="sm" onClick={closeRightPanel}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1">
        <ScrollArea resetOnNavigate={false}>{tab === 'queue' ? <QueueTab /> : <RecentTab />}</ScrollArea>
      </div>
    </div>
  )
}

/* ───────── rows ───────── */

const QueueRow = memo(function QueueRow({
  trackId,
  current,
  playing,
  onPlay,
  onRemove,
  muted,
  smart
}: {
  trackId: number
  current?: boolean
  playing?: boolean
  onPlay?: () => void
  onRemove?: () => void
  muted?: boolean
  /** a Smart Shuffle pick: marked with a sparkle */
  smart?: boolean
}) {
  const track = useLibrary((s) => s.trackById.get(trackId))
  if (!track) return null
  return (
    <div
      role="listitem"
      onDoubleClick={onPlay}
      className={cn('group flex h-14 items-center gap-3 rounded-md px-2 transition-colors hover:bg-fg/[0.06]', muted && 'opacity-60')}
    >
      <div className="relative h-10 w-10 shrink-0">
        <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} className="h-10 w-10" rounded="sm" kind="track" />
        {onPlay && !current && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('menu.play')}
            onMouseDown={keepFocus}
            onClick={onPlay}
            className="absolute inset-0 hidden items-center justify-center rounded-[4px] bg-black/50 text-white group-hover:flex"
          >
            <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
          </button>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className={cn('flex items-center gap-2 truncate text-sm font-medium', current ? 'text-accent' : 'text-fg')}>
          {current && <EqBars playing={!!playing} className="shrink-0" />}
          <span className="truncate">{track.title}</span>
          {smart && (
            <span title={t('queue.smartPick')} className="shrink-0 text-accent" data-testid="smart-pick">
              <Sparkles className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.5} />
            </span>
          )}
        </div>
        <div className="truncate text-[13px] text-muted">
          {track.artistIds[0] != null ? (
            <Link to={`/artist/${track.artistIds[0]}`} className="hover:text-fg hover:underline" onDoubleClick={(e) => e.stopPropagation()}>
              {track.artist}
            </Link>
          ) : (
            track.artist || t('library.unknownArtist')
          )}
        </div>
      </div>
      {onRemove ? (
        <>
          <span className="text-xs text-subtle tabular group-hover:hidden">{formatDuration(track.durationMs)}</span>
          <button
            type="button"
            aria-label={t('queue.remove')}
            onMouseDown={keepFocus}
            onClick={onRemove}
            className="hidden h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-fg/10 hover:text-fg group-hover:flex"
          >
            <X className="h-4 w-4" />
          </button>
        </>
      ) : (
        <span className="text-xs text-subtle tabular">{formatDuration(track.durationMs)}</span>
      )}
    </div>
  )
})

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-1 flex items-center justify-between px-2">
        <h3 className="truncate text-sm font-bold text-fg">{title}</h3>
        {action}
      </div>
      <div role="list">{children}</div>
    </section>
  )
}

/* ───────── queue tab ───────── */

/** A queued song: drag the whole row to reorder (a short press still clicks / double-clicks). */
function PriorityItem({ item }: { item: QueueItem }) {
  const { jumpToPriority, removePriority } = usePlayer.getState()
  return (
    <Reorder.Item
      as="div"
      value={item.uid}
      data-track-id={item.trackId}
      data-uid={item.uid}
      aria-roledescription={t('queue.dragToReorder')}
      className="relative cursor-grab rounded-md active:cursor-grabbing"
      whileDrag={{ scale: 1.02, zIndex: 10, backgroundColor: 'var(--surface-active)', boxShadow: '0 12px 28px -10px rgb(0 0 0 / 0.6)' }}
    >
      <QueueRow trackId={item.trackId} onPlay={() => jumpToPriority(item.uid)} onRemove={() => removePriority([item.uid])} />
    </Reorder.Item>
  )
}

function QueueTab() {
  const queue = usePlayer((s) => s.queue)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const [limit, setLimit] = useState(PAGE)
  const up = useMemo(() => upcoming(queue, limit), [queue, limit])
  const p = usePlayer.getState()

  if (!queue.current && !up.priority.length) {
    return <Empty title={t('queue.empty')} hint={t('queue.emptyHint')} />
  }

  return (
    <TrackMenuArea
      className="px-2 pb-6"
      extra={(_trackId, row) => {
        const uid = row.dataset.uid
        const pos = row.dataset.pos
        const smartUid = row.dataset.smartUid
        if (smartUid) return <RemoveFromQueueItem onSelect={() => p.removeSmart([Number(smartUid)])} />
        if (uid) return <RemoveFromQueueItem onSelect={() => p.removePriority([Number(uid)])} />
        if (pos) return <RemoveFromQueueItem onSelect={() => p.removeUpcoming([Number(pos)])} />
        return null
      }}
    >
      {queue.current && (
        <Section title={t('queue.nowPlaying')}>
          <div data-track-id={queue.current.trackId}>
            <QueueRow trackId={queue.current.trackId} current playing={isPlaying} smart={queue.current.origin === 'smart'} />
          </div>
        </Section>
      )}

      {up.priority.length > 0 && (
        <Section
          title={t('queue.nextInQueue')}
          action={
            <button type="button" onMouseDown={keepFocus} onClick={p.clearQueue} className="text-xs font-semibold text-muted hover:text-fg hover:underline">
              {t('queue.clear')}
            </button>
          }
        >
          <Reorder.Group as="div" axis="y" values={up.priority.map((x) => x.uid)} onReorder={(uids: number[]) => p.reorderPriority(uids)}>
            {up.priority.map((item) => (
              <PriorityItem key={item.uid} item={item} />
            ))}
          </Reorder.Group>
        </Section>
      )}

      {queue.context && up.context.length > 0 && (
        <Section title={t('queue.nextFrom', { name: queue.context.name })}>
          {up.context.map((c) =>
            c.smartUid != null ? (
              <div key={`s${c.smartUid}`} data-track-id={c.trackId} data-smart-uid={c.smartUid}>
                <QueueRow trackId={c.trackId} smart onPlay={() => p.jumpToSmart(c.smartUid!)} onRemove={() => p.removeSmart([c.smartUid!])} />
              </div>
            ) : (
              <div key={`${c.position}:${c.trackId}`} data-track-id={c.trackId} data-pos={c.position}>
                <QueueRow trackId={c.trackId} onPlay={() => p.jumpToContext(c.position)} onRemove={() => p.removeUpcoming([c.position])} />
              </div>
            )
          )}
          {up.contextRemaining > up.context.length && (
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => setLimit((l) => l + PAGE * 4)}
              className="mt-1 w-full rounded-md px-2 py-2 text-left text-[13px] text-muted hover:bg-fg/[0.06] hover:text-fg"
            >
              {t('queue.more', { count: up.contextRemaining - up.context.length })} · {t('queue.showMore')}
            </button>
          )}
        </Section>
      )}

      {up.autoplay.length > 0 && (
        <Section title={t('queue.autoplay')} action={<Sparkles className="h-4 w-4 text-accent" />}>
          {up.autoplay.map((a) => (
            <div key={a.uid} data-track-id={a.trackId}>
              <QueueRow trackId={a.trackId} muted />
            </div>
          ))}
        </Section>
      )}
    </TrackMenuArea>
  )
}

/* ───────── recently played ───────── */

function RecentTab() {
  const history = usePlayer((s) => s.queue.history)
  const items = useMemo(() => history.slice(-PAGE * 5).reverse(), [history])
  const playNow = usePlayer.getState().playNow
  if (!items.length) return <Empty title={t('queue.nothingPlayed')} hint={t('queue.nothingPlayedHint')} />
  return (
    <TrackMenuArea className="px-2 pb-6" onPlay={(id) => playNow(id)}>
      <div role="list">
        {items.map((h, i) => (
          <motion.div key={`${h.uid}:${i}`} data-track-id={h.trackId} initial={i < 12 ? { opacity: 0, y: 4 } : false} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.015 }}>
            <QueueRow trackId={h.trackId} onPlay={() => playNow(h.trackId)} />
          </motion.div>
        ))}
      </div>
    </TrackMenuArea>
  )
}

function Empty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex flex-col items-center px-8 py-16 text-center">
      <p className="text-base font-semibold text-fg">{title}</p>
      <p className="mt-1 text-sm text-muted">{hint}</p>
    </div>
  )
}
