import { writeFile } from 'node:fs/promises'
import { parseLrc, type LrcLine, type ParsedLyrics } from '@shared/core/lrc'
import type { LyricsMiss, LyricsResult, LyricsSource } from '@shared/types'
import type { DB } from '../db/connection'
import type { LrclibClient, LrclibRecord } from '../net/lrclib'
import { NetError, OfflineError } from '../net/netClient'
import { readEmbeddedLyrics, readSidecar, sidecarPaths } from './lyricsLocal'

/**
 * Lyrics for one track (brief §F, D49), in this order:
 *  1. a sidecar `.lrc` next to the file (always re-read: it is cheap and the user may edit it);
 *  2. embedded tags: LRC text in USLT / LYRICS, then ID3 SYLT (ms timestamps);
 *  3. LRCLIB, when online lyrics are on (exact match, then search within ±2 s);
 *  4. plain lyrics (embedded first, then LRCLIB's) as the fallback.
 * Everything lands in the `lyrics` table, misses too: a miss is retried after 7 days, a network error after
 * 10 minutes, and "online lyrics off" as soon as they are turned on. The row is reused until the audio file
 * changes (tracks.updated_at), so tags are read once per file version. The user's offset survives refetches.
 * With "Save lyrics next to files" on, synced lyrics from LRCLIB are also written as `<file>.lrc`, never
 * replacing an existing file. Audio files are never written.
 */

const DAY = 86_400_000
export const MISS_RETRY_MS = 7 * DAY
export const PLAIN_RETRY_MS = 30 * DAY
export const ERROR_RETRY_MS = 10 * 60_000

interface TrackInfo {
  path: string
  title: string
  artist: string
  album: string | null
  durationMs: number
  updatedAt: number
  missing: number
}

interface Row {
  source: string
  synced: string | null
  plain: string | null
  has_word_timing: number
  instrumental: number
  lrclib_id: number | null
  user_offset_ms: number
  fetched_at: number
  retry_after: number | null
}

interface Found {
  source: LyricsSource | 'none'
  /** LRC text (synced sources) */
  synced: string | null
  plain: string | null
  instrumental?: boolean
  lrclibId?: number | null
  retryAfter: number | null
}

export interface LyricsServiceOptions {
  /** online master switch AND the lyrics source switch */
  onlineLyrics: () => boolean
  saveLrcFiles: () => boolean
  lrclib: LrclibClient | null
  /** lyrics text changed for a track (search index) */
  onText?: (trackId: number, text: string | null) => void
  now?: () => number
}

function parsedOf(row: { synced: string | null }): ParsedLyrics | null {
  return row.synced ? parseLrc(row.synced) : null
}

export class LyricsService {
  private inflight = new Map<number, Promise<LyricsResult>>()
  /** transient reasons (errors) for the session; definitive ones are derived from the row */
  private lastMiss = new Map<number, LyricsMiss>()
  private trackQ
  private rowQ
  private upsert
  private offsetQ
  private now: () => number

  constructor(
    db: DB,
    private opts: LyricsServiceOptions
  ) {
    this.now = opts.now ?? Date.now
    this.trackQ = db.prepare(
      `SELECT t.path, t.title, t.artist_display AS artist, a.title AS album, t.duration_ms AS durationMs, t.updated_at AS updatedAt, t.missing
         FROM tracks t LEFT JOIN albums a ON a.id = t.album_id WHERE t.id = ?`
    )
    this.rowQ = db.prepare('SELECT * FROM lyrics WHERE track_id = ?')
    this.upsert = db.prepare(
      `INSERT INTO lyrics (track_id, source, synced, plain, has_word_timing, instrumental, lrclib_id, user_offset_ms, fetched_at, retry_after)
       VALUES (@trackId, @source, @synced, @plain, @hasWordTiming, @instrumental, @lrclibId, 0, @fetchedAt, @retryAfter)
       ON CONFLICT(track_id) DO UPDATE SET source = excluded.source, synced = excluded.synced, plain = excluded.plain,
         has_word_timing = excluded.has_word_timing, instrumental = excluded.instrumental, lrclib_id = excluded.lrclib_id,
         fetched_at = excluded.fetched_at, retry_after = excluded.retry_after`
    )
    this.offsetQ = db.prepare(
      `INSERT INTO lyrics (track_id, source, user_offset_ms, fetched_at, retry_after) VALUES (?, 'none', ?, 0, 0)
       ON CONFLICT(track_id) DO UPDATE SET user_offset_ms = excluded.user_offset_ms`
    )
  }

  get(trackId: number): Promise<LyricsResult> {
    return this.run(trackId, false)
  }

  refetch(trackId: number): Promise<LyricsResult> {
    return this.run(trackId, true)
  }

  setOffset(trackId: number, ms: number): void {
    this.offsetQ.run(trackId, Math.round(ms))
  }

  private run(trackId: number, refetch: boolean): Promise<LyricsResult> {
    const running = this.inflight.get(trackId)
    if (running && !refetch) return running
    const p = this.resolve(trackId, refetch).finally(() => {
      if (this.inflight.get(trackId) === p) this.inflight.delete(trackId)
    })
    this.inflight.set(trackId, p)
    return p
  }

  private async resolve(trackId: number, refetch: boolean): Promise<LyricsResult> {
    const t = this.trackQ.get(trackId) as TrackInfo | undefined
    if (!t) return this.empty(trackId, 0, 'unavailable')
    const row = this.rowQ.get(trackId) as Row | undefined
    const now = this.now()

    // 1. sidecar .lrc
    const side = t.missing ? null : await readSidecar(t.path)
    if (side != null) {
      const p = parseLrc(side)
      if (p.synced || p.plain) return this.store(trackId, row, { source: 'lrc_file', synced: p.synced ? side : null, plain: p.synced ? null : p.plain, retryAfter: null })
    }

    // the row describes the current file version (its tags were already read)
    const current = !!row && row.source !== 'lrc_file' && row.fetched_at >= t.updatedAt
    const online = this.opts.onlineLyrics() && !!this.opts.lrclib
    if (current && !refetch) {
      const done = !!row.synced || !!row.instrumental || row.retry_after == null || row.retry_after > now || !online
      if (done) return this.result(trackId, row)
    }

    // 2. embedded tags
    let embeddedPlain: string | null = null
    if (current && !refetch) embeddedPlain = row.source === 'uslt' ? row.plain : null
    else if (!t.missing) {
      const emb = await readEmbeddedLyrics(t.path)
      if (emb.lrc) return this.store(trackId, row, { source: emb.source!, synced: emb.lrc, plain: null, retryAfter: null })
      embeddedPlain = emb.plain
    }
    const fallback = (retryAfter: number): Found => (embeddedPlain ? { source: 'uslt', synced: null, plain: embeddedPlain, retryAfter } : { source: 'none', synced: null, plain: null, retryAfter })

    // 3. LRCLIB
    if (!online || t.missing) {
      this.lastMiss.delete(trackId)
      // retry as soon as online lyrics are allowed again
      return this.store(trackId, row, fallback(now))
    }
    let rec: LrclibRecord | null
    try {
      rec = await this.opts.lrclib!.find({ title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs }, { bypassCache: refetch })
    } catch (e) {
      const miss: LyricsMiss = e instanceof OfflineError ? 'offline' : 'error'
      this.lastMiss.set(trackId, miss)
      const wait = e instanceof NetError && e.retryAfterMs ? Math.max(e.retryAfterMs, ERROR_RETRY_MS) : ERROR_RETRY_MS
      return this.store(trackId, row, fallback(miss === 'offline' ? now : now + wait))
    }
    this.lastMiss.delete(trackId)
    if (rec?.syncedLyrics && parseLrc(rec.syncedLyrics).synced) {
      const found: Found = { source: 'lrclib', synced: rec.syncedLyrics, plain: rec.plainLyrics, lrclibId: rec.id, retryAfter: null }
      const res = this.store(trackId, row, found)
      if (this.opts.saveLrcFiles()) void this.saveSidecar(t, rec)
      return res
    }
    if (rec?.instrumental) return this.store(trackId, row, { source: 'lrclib', synced: null, plain: null, instrumental: true, lrclibId: rec.id, retryAfter: null })
    if (rec?.plainLyrics && !embeddedPlain) return this.store(trackId, row, { source: 'lrclib', synced: null, plain: rec.plainLyrics.trim(), lrclibId: rec.id, retryAfter: now + PLAIN_RETRY_MS })
    return this.store(trackId, row, fallback(now + (rec ? PLAIN_RETRY_MS : MISS_RETRY_MS)))
  }

  private store(trackId: number, prev: Row | undefined, f: Found): LyricsResult {
    const parsed = f.synced ? parseLrc(f.synced) : null
    const row: Row = {
      source: f.source,
      synced: f.synced,
      // synced lyrics keep their text too: search indexes this column
      plain: f.plain ?? (parsed?.plain || null),
      has_word_timing: parsed?.hasWordTiming ? 1 : 0,
      instrumental: f.instrumental ? 1 : 0,
      lrclib_id: f.lrclibId ?? null,
      user_offset_ms: prev?.user_offset_ms ?? 0,
      fetched_at: this.now(),
      retry_after: f.retryAfter
    }
    const changed = !prev || prev.synced !== row.synced || prev.plain !== row.plain
    this.upsert.run({
      trackId,
      source: row.source,
      synced: row.synced,
      plain: row.plain,
      hasWordTiming: row.has_word_timing,
      instrumental: row.instrumental,
      lrclibId: row.lrclib_id,
      fetchedAt: row.fetched_at,
      retryAfter: row.retry_after
    })
    if (changed) this.opts.onText?.(trackId, row.plain)
    return this.result(trackId, row, parsed)
  }

  private result(trackId: number, row: Row, parsed: ParsedLyrics | null = parsedOf(row)): LyricsResult {
    const synced = !!parsed?.synced
    const plain = parsed ? parsed.plain || row.plain : row.plain
    let miss: LyricsMiss | null = null
    if (!synced && !row.instrumental) {
      miss = this.lastMiss.get(trackId) ?? (this.opts.onlineLyrics() && this.opts.lrclib ? 'not_found' : 'offline')
    }
    return {
      trackId,
      source: row.source === 'none' ? null : (row.source as LyricsSource),
      synced,
      lines: synced ? parsed!.lines : ([] as LrcLine[]),
      plain: plain || null,
      instrumental: !!row.instrumental,
      hasWordTiming: !!parsed?.hasWordTiming,
      offsetMs: parsed?.offsetMs ?? 0,
      userOffsetMs: row.user_offset_ms,
      miss
    }
  }

  private empty(trackId: number, userOffsetMs: number, miss: LyricsMiss): LyricsResult {
    return { trackId, source: null, synced: false, lines: [], plain: null, instrumental: false, hasWordTiming: false, offsetMs: 0, userOffsetMs, miss }
  }

  /** `<file>.lrc` from LRCLIB's synced lyrics, only when none exists (flag "wx": never overwrite). */
  private async saveSidecar(t: TrackInfo, rec: LrclibRecord): Promise<void> {
    const meta = { ar: t.artist, ti: t.title, al: t.album ?? undefined, by: 'LRCLIB' }
    const head = Object.entries(meta)
      .filter(([, v]) => v)
      .map(([k, v]) => `[${k}:${String(v).replace(/[\r\n\]]/g, ' ')}]`)
      .join('\n')
    try {
      await writeFile(sidecarPaths(t.path)[0], `${head}\n${rec.syncedLyrics!.trim()}\n`, { encoding: 'utf8', flag: 'wx' })
    } catch {
      /* exists, read-only folder… the cached copy still works */
    }
  }
}
