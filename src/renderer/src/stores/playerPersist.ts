import { engine } from '../audio/engine'
import { useLibrary } from './library'
import { restoreQueue, usePlayer } from './player'
import { playTracker } from '../audio/playTracker'

/**
 * Player state between restarts (DECISIONS D34): restored paused once the library is in memory; then the
 * queue is saved when it changes (debounced), the position every 5 s while playing and on pause, and a final
 * save when main asks before quitting.
 */
const QUEUE_DEBOUNCE_MS = 1000
const POSITION_EVERY_MS = 5000

export function initPlayerPersistence(): () => void {
  const api = window.resonance.player
  let restored = false
  let savedQueue: unknown = null
  let queueTimer: ReturnType<typeof setTimeout> | null = null
  const offs: (() => void)[] = []

  const save = (final = false): void => {
    if (!restored) return
    const { queue, currentId } = usePlayer.getState()
    const queueChanged = queue !== savedQueue
    savedQueue = queue
    void api
      .saveState({ ...(queueChanged ? { queue } : {}), trackId: currentId, positionMs: engine.positionMs, ...(final ? { final } : {}) })
      .catch((e) => console.warn('[player] save failed', e))
  }

  const restore = async (): Promise<void> => {
    try {
      const saved = await api.loadState()
      if (saved?.queue) restoreQueue(saved.queue, saved.positionMs, saved.trackId)
    } catch (e) {
      console.warn('[player] restore failed', e)
    } finally {
      savedQueue = usePlayer.getState().queue
      restored = true
    }
  }

  // wait for the first library snapshot: the queue needs it to know what is playable
  if (useLibrary.getState().status === 'ready') void restore()
  else {
    const off = useLibrary.subscribe((s) => {
      if (s.status === 'ready') {
        off()
        void restore()
      }
    })
    offs.push(off)
  }

  offs.push(
    usePlayer.subscribe((s, prev) => {
      if (!restored) return
      if (s.queue !== prev.queue) {
        if (queueTimer) clearTimeout(queueTimer)
        queueTimer = setTimeout(() => save(), QUEUE_DEBOUNCE_MS)
      }
      if (prev.isPlaying && !s.isPlaying) save()
    })
  )
  const interval = setInterval(() => {
    if (usePlayer.getState().isPlaying) save()
  }, POSITION_EVERY_MS)
  offs.push(() => clearInterval(interval))
  offs.push(
    api.onFlush(() => {
      // log the play in progress first: main handles IPC in order, so it lands before the final save
      playTracker.end('quit')
      save(true)
    })
  )

  return () => offs.forEach((off) => off())
}
