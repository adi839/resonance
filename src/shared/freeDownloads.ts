/**
 * Free, legal downloads for songs a playlist is missing (after 1.1.0, D186–D195). Only sources whose licence
 * allows a free download, reached without any key:
 * - the Internet Archive's **Netlabels** collection, Creative Commons or public domain only (D187);
 * - its **Live Music Archive** (`etree`): concerts by bands that allow sharing them, never "stream only" (D187);
 * - **ccMixter**: Creative Commons uploads by their own artists (D188).
 * Never Spotify, YouTube, SoundCloud or similar, never download tools or page scraping (D72). Nothing is
 * downloaded before the user confirms a list that shows each song's source, licence and size (D190).
 * Shared by main and the renderer.
 */

export type FreeCollection = 'netlabels' | 'etree' | 'ccmixter'
export type FreeSourceId = 'archive' | 'ccmixter'

/** One file that could fill a placeholder. Download and page addresses stay in main (D191). */
export interface FreeCandidate {
  /** stable within a search: "ia:<item>/<file>" or "cc:<upload>/<file>" */
  key: string
  collection: FreeCollection
  title: string
  artist: string
  /** the album, the show ("Live at …") or null */
  album: string | null
  durationMs: number | null
  /** file extension without the dot: mp3, flac, ogg, opus or m4a */
  ext: string
  sizeBytes: number | null
  /** short licence name ("CC BY-NC-SA 4.0", "CC0 1.0", "Public domain"); null for the Live Music Archive */
  license: string | null
  /** a concert recording (Live Music Archive): the same song, not the same recording */
  live: boolean
  /** how well it fits the placeholder, 0–1 (the import matcher's score, D76) */
  score: number
  /** good enough to tick by default: a studio file scoring at least AUTO_MATCH */
  sure: boolean
}

/** A placeholder that was looked up, with what was found (best first; empty: nothing). */
export interface FreeMatch {
  entryId: number
  title: string
  artist: string | null
  album: string | null
  durationMs: number | null
  candidates: FreeCandidate[]
}

export interface FreeSearchResult {
  matches: FreeMatch[]
  /**
   * songs not looked up: placeholders without an artist (a title alone can't be trusted), and songs whose
   * file went away (they come back with their file)
   */
  skipped: number
  /** sources that couldn't be reached (network trouble or a rate limit); the others still answered */
  failed: FreeSourceId[]
  /** online features are off: nothing was sent */
  offline: boolean
  /** the user started another search or cancelled this one */
  cancelled: boolean
}

export type FreeDownloadError =
  | 'offline'
  | 'network'
  | 'gone'
  | 'tooLarge'
  | 'noSpace'
  | 'notAudio'
  | 'folder'
  | 'expired'
  | 'cancelled'
  | 'failed'

export interface FreeDownloadOutcome {
  entryId: number
  key: string
  title: string
  artist: string
  ok: boolean
  /** the file's name in the download folder (ok) */
  fileName: string | null
  error: FreeDownloadError | null
}

export interface FreeDownloadsStatus {
  /** a search in progress: placeholders looked up so far */
  search: { done: number; total: number } | null
  /** the current (or last) batch of downloads */
  download: {
    running: boolean
    /** files finished, saved or not */
    done: number
    total: number
    /** the file being downloaded */
    title: string | null
    received: number
    size: number | null
    outcomes: FreeDownloadOutcome[]
  } | null
  /** where downloads are saved */
  folder: string
}

/** What the user confirmed: a placeholder and the candidate (by key) from the latest search. */
export interface FreeDownloadPick {
  entryId: number
  key: string
}

/** Placeholders one search may look up. */
export const FREE_MAX_SEARCH = 2000
/** Files one confirmation may download. */
export const FREE_MAX_DOWNLOADS = 500
/** The largest single file accepted (a long concert track in 24-bit FLAC is a few hundred MB). */
export const FREE_MAX_FILE_BYTES = 1024 ** 3
/** Candidates kept per placeholder. */
export const FREE_MAX_CANDIDATES = 3

const LICENSE_CODE = /^(by|nc|nd|sa)(-(by|nc|nd|sa))*$/

/**
 * A licence that allows downloading the whole song for free (D187): a Creative Commons licence or public
 * domain mark/dedication on creativecommons.org. The old "Sampling" licence (sampling only, no copies of the
 * whole work) doesn't qualify; "Sampling+" and "NC Sampling+" allow non-commercial copies and do.
 * Returns the licence's short name, or null.
 */
export function freeLicenseName(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || url.length > 300) return null
  let u: URL
  try {
    u = new URL(url.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.hostname.toLowerCase().replace(/^www\./, '') !== 'creativecommons.org') return null
  let parts: string[]
  try {
    parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p).toLowerCase())
  } catch {
    return null
  }
  const version = parts[2] && /^\d+(\.\d+)?$/.test(parts[2]) ? ` ${parts[2]}` : ''
  if (parts[0] === 'publicdomain') {
    if (parts[1] === 'zero') return `CC0${version}`
    if (parts[1] === 'mark') return 'Public domain'
    return null
  }
  if (parts[0] !== 'licenses' || !parts[1]) return null
  const code = parts[1]
  if (code === 'publicdomain') return 'Public domain'
  if (code === 'sampling+') return `CC Sampling+${version}`
  if (code === 'nc-sampling+') return `CC NC Sampling+${version}`
  if (LICENSE_CODE.test(code)) return `CC ${code.toUpperCase()}${version}`
  return null
}

/** "04:29", "1:02:03" or "264.71" (seconds) → milliseconds; null when it isn't a length. */
export function parseLength(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 && value < 86_400 ? Math.round(value * 1000) : null
  if (typeof value !== 'string') return null
  const s = value.trim()
  if (/^\d+(\.\d+)?$/.test(s)) return parseLength(Number(s))
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) return null
  const secs = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return secs > 0 && secs < 86_400 ? Math.round(secs * 1000) : null
}

/**
 * A name that is safe as one Windows/macOS/Linux path segment: no separators or reserved characters, no
 * control characters, no trailing dots or spaces, not a reserved device name, at most `max` characters.
 */
export function safeFileName(name: string | null | undefined, max = 120): string {
  if (!name) return ''
  let s = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > max) s = s.slice(0, max).trim()
  s = s.replace(/[. ]+$/, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`
  return s
}
