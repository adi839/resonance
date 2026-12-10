import { ListenClock } from '@shared/core/listenClock'
import type { EndReason } from '@shared/core/playClassifier'
import type { QueueAction, QueueState } from '@shared/core/queue'
import type { ContextType, PlayEventInput, PlaySource } from '@shared/types'
import { useSettings } from '../stores/settings'
import { engine } from './engine'

/**
 * Turns playback into play events (ARCHITECTURE §4 Playback, D35).
 *
 * The player store tells the tracker which track is current ("armed") at every queue transition, with
 * the reason the previous one ended. A play starts when audio for the armed track actually runs, and the
 * ListenClock measures what is really heard (seeks and pauses don't count). When the play ends, the raw
 * facts go to main, which classifies and stores them; plays with nothing heard are dropped there.
 */

interface Armed {
  trackId: number
  contextType: ContextType | null
  contextId: string | null
  source: PlaySource
}

interface Play extends Armed {
  clock: ListenClock
  startedAt: number
  durationMs: number
}

const SAMPLE_EVERY_MS = 1000

let armed: Armed | null = null
let play: Play | null = null
let timer: ReturnType<typeof setInterval> | null = null
/** last few events sent, for the debug hook */
const sent: PlayEventInput[] = []

function sample(now = Date.now()): void {
  if (!play || engine.trackId !== play.trackId) return
  play.clock.sample(engine.positionMs, now, !engine.paused)
  const d = engine.durationMs
  if (d > 0) play.durationMs = d
}

function startTimer(): void {
  if (!timer) timer = setInterval(() => sample(), SAMPLE_EVERY_MS)
}

function stopTimer(): void {
  if (timer) clearInterval(timer)
  timer = null
}

/** Audio for the armed track is running: begin a play if none is open. */
function begin(now = Date.now()): void {
  if (play || !armed || engine.trackId !== armed.trackId || engine.paused) return
  play = { ...armed, clock: new ListenClock(), startedAt: now, durationMs: engine.durationMs }
  play.clock.sample(engine.positionMs, now, true)
  startTimer()
}

function end(reason: EndReason): void {
  if (!play) return
  const now = Date.now()
  sample(now)
  const p = play
  play = null
  stopTimer()
  const ms = p.clock.finish(now)
  if (ms < 1000 || useSettings.getState().settings?.history.paused) return
  const e: PlayEventInput = {
    trackId: p.trackId,
    startedAt: p.startedAt,
    endedAt: p.clock.lastHeardAt || now,
    msListened: ms,
    durationMs: Math.round(p.durationMs),
    endReason: reason,
    contextType: p.contextType,
    contextId: p.contextId,
    source: p.source
  }
  sent.push(e)
  if (sent.length > 20) sent.shift()
  window.resonance.history.log(e).catch((err) => console.warn('[history] log failed', err))
}

/** What to record about the current queue item: where it was played from and why. */
function armedFrom(q: QueueState): Armed | null {
  const cur = q.current
  if (!cur) return null
  const ctx = q.context
  if (cur.origin === 'priority') return { trackId: cur.trackId, contextType: 'queue', contextId: null, source: 'user' }
  if (cur.origin === 'smart') return { trackId: cur.trackId, contextType: ctx?.type ?? null, contextId: ctx?.id ?? null, source: 'smart_shuffle' }
  // a station keeps going on recommendations: those plays are the radio's
  if (cur.origin === 'autoplay') {
    return ctx?.type === 'radio'
      ? { trackId: cur.trackId, contextType: 'radio', contextId: ctx.id, source: 'radio' }
      : { trackId: cur.trackId, contextType: 'radio', contextId: null, source: 'autoplay' }
  }
  const source: PlaySource = ctx?.type === 'mix' ? 'mix' : ctx?.type === 'radio' ? 'radio' : 'user'
  return { trackId: cur.trackId, contextType: ctx?.type ?? null, contextId: ctx?.id ?? null, source }
}

export function endReasonFor(a: QueueAction): EndReason {
  if (a.type === 'next') return a.auto ? 'ended' : 'next'
  if (a.type === 'prev') return 'prev'
  return 'select'
}

export const playTracker = {
  /** The queue moved to another play (before the engine is told): close the open play, arm the new item. */
  transition(q: QueueState, reason: EndReason): void {
    end(reason)
    armed = armedFrom(q)
  },
  /** After the engine was told: a restart or gapless hand-over is already audible, so begin right away. */
  afterSync(): void {
    begin()
  },
  /** Before / after a user seek, so the jump neither adds nor loses listening time. */
  beforeSeek(): void {
    sample()
  },
  afterSeek(): void {
    if (play && engine.trackId === play.trackId) play.clock.rebase(engine.positionMs, Date.now(), !engine.paused)
  },
  /** Stop button, or the app is quitting. */
  end(reason: 'stop' | 'quit'): void {
    end(reason)
  },
  debug(): Record<string, unknown> {
    return { armed, open: play ? { trackId: play.trackId, ms: Math.round(play.clock.ms), startedAt: play.startedAt } : null, sent: [...sent] }
  }
}

/** Connect to the engine's play / pause / natural end. */
export function initPlayTracker(): () => void {
  const offs = [
    engine.on('play', () => {
      if (play) {
        sample()
        startTimer()
      } else begin()
    }),
    engine.on('pause', () => {
      sample()
      stopTimer()
    }),
    // the track ran out (the queue may not move on: end of the context with repeat off)
    engine.on('ended', () => {
      if (play && engine.trackId === play.trackId) end('ended')
    })
  ]
  return () => {
    offs.forEach((off) => off())
    stopTimer()
  }
}
