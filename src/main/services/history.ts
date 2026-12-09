import type { DB } from '../db/connection'
import { tzOffsetMin } from '@shared/core/localTime'
import { classify, type Classification } from '@shared/core/playClassifier'
import type { PlayEventInput, RecentItem } from '@shared/types'

/** A gap longer than this between plays starts a new listening session (brief, D-section). */
export const SESSION_GAP_MS = 30 * 60_000
/** Plays with less than this heard are not logged: nothing was really listened to (load errors, restore). */
export const MIN_HEARD_MS = 1000
/** Clock skew tolerated for timestamps from the renderer. */
const FUTURE_SLACK_MS = 60_000

export interface LoggedPlay extends Classification {
  id: number
  sessionId: number
}

/**
 * The listening log (ARCHITECTURE §4 History). Every finished play arrives here from the renderer,
 * is classified with the shared classifier, grouped into a session and written together with the
 * denormalised `track_stats` counters in one transaction. Nothing is logged while history is paused.
 */
export class HistoryService {
  private trackDuration
  private lastSession
  private newSession
  private extendSession
  private insertEvent
  private upsertStats
  private recentRows
  private tx

  constructor(
    private db: DB,
    private isPaused: () => boolean = () => false
  ) {
    this.trackDuration = db.prepare('SELECT duration_ms FROM tracks WHERE id = ?')
    this.lastSession = db.prepare('SELECT id, ended_at FROM sessions ORDER BY id DESC LIMIT 1')
    this.newSession = db.prepare('INSERT INTO sessions (started_at, ended_at) VALUES (?, ?)')
    this.extendSession = db.prepare('UPDATE sessions SET ended_at = MAX(ended_at, ?) WHERE id = ?')
    this.insertEvent = db.prepare(`
      INSERT INTO play_events (track_id, session_id, started_at, ended_at, ms_listened, duration_ms, pct_listened,
        outcome, counted, early_skip, end_reason, context_type, context_id, source, tz_offset_min)
      VALUES (@trackId, @sessionId, @startedAt, @endedAt, @ms, @durationMs, @pct,
        @outcome, @counted, @earlySkip, @endReason, @contextType, @contextId, @source, @tz)`)
    this.upsertStats = db.prepare(`
      INSERT INTO track_stats (track_id, play_count, skip_count, early_skip_count, ms_total, first_played_at, last_played_at)
      VALUES (@trackId, @counted, @skipped, @earlySkip, @ms, @startedAt, @startedAt)
      ON CONFLICT(track_id) DO UPDATE SET
        play_count = play_count + excluded.play_count,
        skip_count = skip_count + excluded.skip_count,
        early_skip_count = early_skip_count + excluded.early_skip_count,
        ms_total = ms_total + excluded.ms_total,
        first_played_at = MIN(COALESCE(first_played_at, excluded.first_played_at), excluded.first_played_at),
        last_played_at = MAX(COALESCE(last_played_at, 0), excluded.last_played_at)`)
    this.recentRows = db.prepare(`
      SELECT e.track_id AS trackId, e.context_type AS ctxType, e.context_id AS ctxId, e.started_at AS at, t.album_id AS albumId
      FROM play_events e JOIN tracks t ON t.id = e.track_id
      ORDER BY e.started_at DESC, e.id DESC LIMIT ?`)
    this.tx = db.transaction((row: Record<string, unknown>) => {
      const id = Number(this.insertEvent.run(row).lastInsertRowid)
      this.upsertStats.run(row)
      return id
    })
  }

  /** Log one finished play. Returns what it counted as, or null when it was not logged. */
  log(e: PlayEventInput, now = Date.now()): LoggedPlay | null {
    if (this.isPaused()) return null
    const row = this.trackDuration.get(e.trackId) as { duration_ms: number } | undefined
    if (!row) return null
    const endedAt = Math.min(Math.max(e.endedAt, e.startedAt), now + FUTURE_SLACK_MS)
    const startedAt = Math.min(e.startedAt, endedAt)
    if (startedAt <= 0) return null
    // heard time can't exceed the wall time the play spanned
    const ms = Math.round(Math.min(Math.max(0, e.msListened), endedAt - startedAt + 1000))
    if (ms < MIN_HEARD_MS) return null
    const durationMs = e.durationMs > 0 ? Math.round(e.durationMs) : row.duration_ms
    const c = classify({ msListened: ms, durationMs, endReason: e.endReason })

    const sessionId = this.sessionFor(startedAt, endedAt)
    const id = this.tx({
      trackId: e.trackId,
      sessionId,
      startedAt,
      endedAt,
      ms,
      durationMs,
      pct: c.pct,
      outcome: c.outcome,
      counted: c.counted ? 1 : 0,
      skipped: c.outcome === 'skipped' ? 1 : 0,
      earlySkip: c.earlySkip ? 1 : 0,
      endReason: e.endReason,
      contextType: e.contextType,
      contextId: e.contextId,
      source: e.source,
      tz: tzOffsetMin(startedAt)
    })
    return { ...c, id, sessionId }
  }

  private sessionFor(startedAt: number, endedAt: number): number {
    const last = this.lastSession.get() as { id: number; ended_at: number } | undefined
    if (last && startedAt - last.ended_at <= SESSION_GAP_MS) {
      this.extendSession.run(endedAt, last.id)
      return last.id
    }
    return Number(this.newSession.run(startedAt, endedAt).lastInsertRowid)
  }

  /**
   * Home's "Recently played": newest first, one card per context. Album / artist / genre contexts are
   * shown as themselves; anything else (songs list, search, queue, …) as the album of the track.
   */
  recent(limit: number): RecentItem[] {
    const rows = this.recentRows.all(Math.min(2000, limit * 25)) as {
      trackId: number
      ctxType: string | null
      ctxId: string | null
      at: number
      albumId: number | null
    }[]
    const out: RecentItem[] = []
    const seen = new Set<string>()
    for (const r of rows) {
      let kind: RecentItem['kind'] = 'track'
      let id = r.trackId
      const ctxNum = r.ctxId != null && /^\d+$/.test(r.ctxId) ? Number(r.ctxId) : null
      if ((r.ctxType === 'album' || r.ctxType === 'artist' || r.ctxType === 'genre') && ctxNum != null) {
        kind = r.ctxType
        id = ctxNum
      } else if (r.albumId != null) {
        kind = 'album'
        id = r.albumId
      }
      const key = `${kind}:${id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ kind, id, trackId: r.trackId, playedAt: r.at })
      if (out.length >= limit) break
    }
    return out
  }

  /** Forget all listening history (the UI confirms first, D51). */
  clear(): void {
    this.db.transaction(() => {
      this.db.exec('DELETE FROM play_events; DELETE FROM sessions; DELETE FROM track_stats;')
    })()
  }

  /** Number of logged events (tests, cold-start checks). */
  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM play_events').get() as { n: number }).n
  }
}
