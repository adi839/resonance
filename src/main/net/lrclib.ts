import { normalize } from '@shared/core/normalize'
import type { NetClient } from './netClient'

/**
 * LRCLIB (https://lrclib.net, free, no key; RESEARCH "Synced lyrics"):
 * 1. `/api/get` with title, artist, album and duration (LRCLIB only answers within ±2 s);
 * 2. on a miss, `/api/search` by title and artist, keeping the best record within ±2 s whose title and
 *    artist match after normalising (feat. credits, "Remastered", brackets dropped). Synced beats plain.
 * Hits are cached for good, misses for 7 days (D47).
 */

export interface LrclibRecord {
  id: number
  trackName: string
  artistName: string
  albumName: string | null
  duration: number
  instrumental: boolean
  plainLyrics: string | null
  syncedLyrics: string | null
}

export interface LyricsQuery {
  title: string
  artist: string
  album?: string | null
  durationMs: number
}

const DAY = 86_400_000
export const HIT_TTL_MS = 3650 * DAY
export const MISS_TTL_MS = 7 * DAY
const DURATION_TOLERANCE_S = 2

const JUNK = [
  /\s*[([](?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi,
  /\s+(?:feat\.?|ft\.?|featuring)\s.*$/i,
  /\s*[([][^)\]]*(?:remaster(?:ed)?|official|video|audio|lyrics?|explicit|clean|radio edit|mono|stereo)[^)\]]*[)\]]/gi,
  /\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|single version|radio edit|mono|stereo)\b.*$/i
]

/** Title without credits and edition noise: "Night Drive (feat. Lumen) - Remastered 2011" → "night drive". */
export function simplifyTitle(title: string): string {
  let t = title
  for (const re of JUNK) t = t.replace(re, '')
  return normalize(t)
}

/** First credited artist, normalised: "Kito & Mara feat. Lumen" → "kito and mara". */
function mainArtist(artist: string): string {
  return normalize(artist.split(/\s+(?:feat\.?|ft\.?|featuring|with|x|vs\.?)\s+|\s*[,;/]\s*/i)[0] ?? artist)
}

function artistMatches(a: string, b: string): boolean {
  const x = mainArtist(a)
  const y = mainArtist(b)
  return !!x && !!y && (x === y || normalize(b).includes(x) || normalize(a).includes(y))
}

function usable(r: LrclibRecord | null | undefined): r is LrclibRecord {
  return !!r && typeof r.id === 'number' && (!!r.syncedLyrics || !!r.plainLyrics || !!r.instrumental)
}

/** Best search result for the query, or null. */
export function pickBest(records: readonly LrclibRecord[], q: LyricsQuery): LrclibRecord | null {
  const title = simplifyTitle(q.title)
  const durS = q.durationMs / 1000
  let best: { r: LrclibRecord; rank: number } | null = null
  for (const r of records) {
    if (!usable(r)) continue
    if (durS > 0 && typeof r.duration === 'number' && Math.abs(r.duration - durS) > DURATION_TOLERANCE_S) continue
    if (simplifyTitle(r.trackName) !== title) continue
    if (!artistMatches(q.artist, r.artistName)) continue
    // synced first, then plain, then instrumental markers; closer durations break ties
    const kind = r.syncedLyrics ? 0 : r.plainLyrics ? 1 : 2
    const rank = kind * 10 + (durS > 0 ? Math.abs(r.duration - durS) : 0)
    if (!best || rank < best.rank) best = { r, rank }
  }
  return best?.r ?? null
}

export class LrclibClient {
  constructor(
    private net: NetClient,
    private base = 'https://lrclib.net'
  ) {}

  async find(q: LyricsQuery, opts: { bypassCache?: boolean } = {}): Promise<LrclibRecord | null> {
    const dur = Math.round(q.durationMs / 1000)
    const exact = new URLSearchParams({ track_name: q.title, artist_name: q.artist })
    if (q.album) exact.set('album_name', q.album)
    if (dur > 0) exact.set('duration', String(dur))
    const got = await this.net.getJson<LrclibRecord>(`${this.base}/api/get?${exact}`, {
      ttl: (s) => (s === 200 ? HIT_TTL_MS : s === 404 ? MISS_TTL_MS : 0),
      bypassCache: opts.bypassCache
    })
    if (got.status === 200 && usable(got.body)) return got.body

    const cleanTitle = q.title.replace(JUNK[0], '').replace(JUNK[1], '').trim() || q.title
    const search = new URLSearchParams({ track_name: cleanTitle, artist_name: q.artist })
    const found = await this.net.getJson<LrclibRecord[]>(`${this.base}/api/search?${search}`, {
      ttl: (s) => (s === 200 || s === 404 ? MISS_TTL_MS : 0),
      bypassCache: opts.bypassCache
    })
    return Array.isArray(found.body) ? pickBest(found.body, q) : null
  }
}
