import type { ImportItem, MatchResult } from '../playlists'
import { osaDistance, trigrams } from './fuzzy'
import { foldDiacritics, normalize } from './normalize'

/**
 * Matching imported songs to files in the library (M7, DECISIONS D76):
 * ISRC first, then the file path (M3U), then a score from title, artist and length.
 * ≥ 0.85 is a match, 0.60–0.85 asks the user, below that the song is missing.
 * Version words (live, acoustic, remix, …) in the title's decoration must agree, otherwise the best a
 * candidate can reach is "please confirm".
 */

export const AUTO_MATCH = 0.85
export const REVIEW_MATCH = 0.6
const VERSION_MISMATCH_CAP = 0.75

export interface MatchTrack {
  id: number
  title: string
  artists: string[]
  album: string | null
  durationMs: number
  isrc: string | null
  path: string | null
}

const VERSION_PATTERNS: [string, RegExp][] = [
  ['live', /\blive\b/],
  ['acoustic', /\b(acoustic|unplugged)\b/],
  ['remix', /\b(remix|rmx|remixed|bootleg)\b/],
  ['instrumental', /\binstrumental\b/],
  ['demo', /\bdemo\b/],
  ['edit', /\b(edit|radio version)\b/],
  ['extended', /\b(extended|club mix|12 inch)\b/],
  ['karaoke', /\bkaraoke\b/]
]

/** The decoration of a title: text in brackets and after a spaced dash ("Song - Live at Wembley"). */
function decoration(title: string): string {
  const parts: string[] = []
  title.replace(/[([{]([^)\]}]*)[)\]}]/g, (_, inner: string) => {
    parts.push(inner)
    return ''
  })
  const dash = /\s[-–—]\s(.+)$/.exec(title)
  if (dash) parts.push(dash[1])
  return normalize(parts.join(' '))
}

/** Which version words a title carries (only in its decoration: "Live Forever" is not a live version). */
export function versionTags(title: string): string[] {
  const deco = decoration(title)
  if (!deco) return []
  return VERSION_PATTERNS.filter(([, re]) => re.test(deco)).map(([tag]) => tag)
}

/** The title without decoration and featured artists, normalised: "Song (feat. X) - 2011 Remaster" → "song". */
export function coreTitle(title: string): string {
  const stripped = title
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\s[-–—]\s.+$/, ' ')
    .replace(/\s(feat\.?|ft\.?|featuring|with)\s.+$/i, ' ')
  const core = normalize(stripped)
  return core || normalize(title)
}

const ARTIST_SPLIT = /\s*(?:,|;|\/|&|\+|\sx\s|\sfeat\.?\s|\sft\.?\s|\sfeaturing\s|\swith\s|\svs\.?\s|\sand\s)\s*/i

/** "A, B & C feat. D" → ["a", "b", "c", "d"], normalised. */
export function splitArtists(artist: string | null | undefined): string[] {
  if (!artist) return []
  const parts = foldDiacritics(artist).split(ARTIST_SPLIT).map(normalize).filter(Boolean)
  const whole = normalize(artist)
  return [...new Set(whole && !parts.includes(whole) ? [...parts, whole] : parts)]
}

/** Similarity of two normalised strings in [0, 1]: edit distance for short strings, trigram Dice for long ones. */
export function similarity(a: string, b: string): number {
  if (a === b) return a ? 1 : 0
  if (!a || !b) return 0
  const longest = Math.max(a.length, b.length)
  const edits = osaDistance(a, b, Math.ceil(longest / 2))
  const byEdits = edits > longest / 2 ? 0 : 1 - edits / longest
  if (longest < 12) return byEdits
  const ta = trigrams(a)
  const tb = new Set(trigrams(b))
  const common = ta.filter((x) => tb.has(x)).length
  const dice = (2 * common) / (ta.length + tb.size || 1)
  return Math.max(byEdits, dice)
}

/** What matching needs from a song or an imported item, computed once. */
interface Prepared {
  core: string
  norm: string
  artists: string[]
  tags: string[]
  album: string
  durationMs: number | null
}

function prepareItem(item: ImportItem): Prepared {
  return {
    core: coreTitle(item.title),
    norm: normalize(item.title),
    artists: splitArtists(item.artist),
    tags: versionTags(item.title),
    album: normalize(item.album),
    durationMs: item.durationMs
  }
}

function prepareTrack(t: MatchTrack): Prepared & { id: number } {
  return {
    id: t.id,
    core: coreTitle(t.title),
    norm: normalize(t.title),
    artists: [...new Set(t.artists.flatMap((a) => splitArtists(a)))],
    tags: versionTags(t.title),
    album: normalize(t.album),
    durationMs: t.durationMs
  }
}

function artistScore(query: string[], candidate: string[]): number {
  if (!query.length || !candidate.length) return 0
  let best = 0
  for (const q of query) for (const c of candidate) best = Math.max(best, similarity(q, c))
  // the first credited artists agreeing is the strongest sign
  return Math.min(1, best + (similarity(query[0], candidate[0]) > 0.9 ? 0.05 : 0))
}

function durationScore(a: number | null, b: number | null): number | null {
  if (a == null || b == null || !(a > 0) || !(b > 0)) return null
  const d = Math.abs(a - b) / 1000
  return d <= 2 ? 1 : d >= 20 ? 0 : 1 - (d - 2) / 18
}

/** How well a library song fits an imported one, in [0, 1]. */
export function scoreMatch(item: ImportItem, track: MatchTrack): number {
  return scorePrepared(prepareItem(item), prepareTrack(track))
}

function scorePrepared(q: Prepared, t: Prepared): number {
  const titleSim = q.core === t.core ? 1 : Math.max(similarity(q.core, t.core), q.norm === t.norm ? 1 : similarity(q.norm, t.norm))
  const aSim = q.artists.length ? artistScore(q.artists, t.artists) : null
  const dSim = durationScore(q.durationMs, t.durationMs)
  let score: number
  if (aSim == null) {
    // no artist given (plain titles): the title alone can't be trusted with more than "please confirm"
    score = Math.min(VERSION_MISMATCH_CAP, dSim == null ? titleSim * 0.8 : titleSim * 0.7 + dSim * 0.1)
  } else {
    score = dSim == null ? titleSim * 0.6 + aSim * 0.4 : titleSim * 0.55 + aSim * 0.35 + dSim * 0.1
  }
  // another song by the same artist is not a candidate: titles this different never match
  if (titleSim < 0.7) score = Math.min(score, 0.55)
  if (q.album && q.album === t.album) score = Math.min(1, score + 0.03)
  const agree = q.tags.length === t.tags.length && q.tags.every((x) => t.tags.includes(x))
  if (!agree) score = Math.min(score, VERSION_MISMATCH_CAP)
  return Math.round(score * 1000) / 1000
}

export const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()

const statusOf = (score: number): MatchResult['status'] => (score >= AUTO_MATCH ? 'matched' : score >= REVIEW_MATCH ? 'review' : 'missing')

/**
 * The library, indexed for matching: ISRC, path, exact titles, title words and artists. Each song is
 * prepared once; a match first looks at the artist's songs and same-titled songs, and only falls back to
 * songs sharing a rare title word when those give nothing usable.
 */
export class MatchIndex {
  private byIsrc = new Map<string, number>()
  private byPath = new Map<string, number>()
  private byCore = new Map<string, number[]>()
  private byWord = new Map<string, number[]>()
  private byArtist = new Map<string, number[]>()
  private tracks = new Map<number, Prepared & { id: number }>()

  constructor(tracks: Iterable<MatchTrack>) {
    for (const t of tracks) {
      const p = prepareTrack(t)
      this.tracks.set(t.id, p)
      if (t.isrc) this.byIsrc.set(t.isrc.toUpperCase(), t.id)
      if (t.path) this.byPath.set(normPath(t.path), t.id)
      push(this.byCore, p.core, t.id)
      for (const w of new Set(p.core.split(' '))) if (w) push(this.byWord, w, t.id)
      for (const a of p.artists) push(this.byArtist, a, t.id)
    }
  }

  get size(): number {
    return this.tracks.size
  }

  match(item: ImportItem): MatchResult {
    if (item.isrc) {
      const id = this.byIsrc.get(item.isrc.toUpperCase())
      if (id != null) return { status: 'matched', trackId: id, score: 1, by: 'isrc' }
    }
    if (item.path) {
      const id = this.byPath.get(normPath(item.path))
      if (id != null) return { status: 'matched', trackId: id, score: 1, by: 'path' }
    }
    if (!item.title.trim()) return { status: 'missing', trackId: null, score: 0, by: null }
    const q = prepareItem(item)
    const seen = new Set<number>()
    let best: { id: number; score: number } | null = null
    const consider = (ids: Iterable<number>): void => {
      for (const id of ids) {
        if (seen.has(id)) continue
        seen.add(id)
        const t = this.tracks.get(id)
        if (!t) continue
        const score = scorePrepared(q, t)
        if (!best || score > best.score || (score === best.score && id < best.id)) best = { id, score }
      }
    }
    // 1. the artist's songs (catches typos in the title) and songs with the same title (other credits)
    for (const a of q.artists) consider((this.byArtist.get(a) ?? []).slice(0, 2000))
    consider((this.byCore.get(q.core) ?? []).slice(0, 500))
    // 2. nothing usable: songs sharing the title's rarest words
    if (!best || (best as { score: number }).score < REVIEW_MATCH) {
      const lists = q.core
        .split(' ')
        .filter(Boolean)
        .map((w) => this.byWord.get(w) ?? [])
        .filter((l) => l.length > 0)
        .sort((a, b) => a.length - b.length)
      for (const l of lists.slice(0, 2)) consider(l.slice(0, 300))
    }
    const found = best as { id: number; score: number } | null
    if (!found || found.score < 0.4) return { status: 'missing', trackId: null, score: found?.score ?? 0, by: null }
    return { status: statusOf(found.score), trackId: found.id, score: found.score, by: 'fuzzy' }
  }
}

function push(map: Map<string, number[]>, key: string, id: number): void {
  const l = map.get(key)
  if (l) l.push(id)
  else map.set(key, [id])
}
