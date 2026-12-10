import { matchScore, trigrams } from '@shared/core/fuzzy'
import { normalize } from '@shared/core/normalize'
import type { LyricsSearchHit, SearchHit, SearchKind, SearchResults } from '@shared/types'
import type { DB } from '../db/connection'
import { fromRowid, ROWID_SPAN, rowidOf } from '../db/searchIndex'

const LIMITS: Record<SearchKind, number> = { track: 50, album: 20, artist: 20, genre: 10 }
/** FTS candidates per kind and stage, before the fuzzy re-rank trims them to LIMITS. */
const CANDIDATES: Record<SearchKind, number> = { track: 300, album: 80, artist: 80, genre: 30 }
const KINDS: SearchKind[] = ['track', 'album', 'artist', 'genre']
/** Ties in the top result go to artists, then albums: a query that names an artist usually means the artist. */
const TOP_BIAS: Record<SearchKind, number> = { artist: 0.03, album: 0.015, genre: 0.005, track: 0 }
/** Songs you play often win near-ties: +0.012 per doubling of counted plays, at most +0.04 (an exact title still beats a prefix). */
const POPULARITY_STEP = 0.012
const POPULARITY_MAX = 0.04
/** Below this many word/prefix hits the trigram index is asked too (ARCHITECTURE §3). */
const TRIGRAM_BELOW = 10
/**
 * Lyrics (M5, D130): a query of at least this many characters is also looked up in stored lyrics, as a phrase
 * (its last word a prefix), then as all-words-anywhere. Lyric matches get a fixed base score: they are listed apart
 * ("From lyrics") and never become the top result.
 */
const LYRICS_MIN_QUERY = 3
const LYRICS_CANDIDATES = 60
const LYRICS_LIMIT = 10
const LYRICS_PHRASE_SCORE = 0.4
const LYRICS_WORDS_SCORE = 0.3

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`

/** The lyrics line that holds the (normalised) query, else the one with most of its words. */
export function matchingLine(plain: string, q: string): string {
  const words = q.split(' ')
  let best = ''
  let bestN = 0
  for (const raw of plain.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const n = normalize(line)
    if (n.includes(q)) return line
    const count = words.filter((w) => n.includes(w)).length
    if (count > bestN || !best) {
      if (count > bestN) bestN = count
      if (count > 0 || !best) best = line
    }
  }
  return best
}

type Row = { rowid: number; p: string; s: string }

/**
 * Search pipeline (ARCHITECTURE §3): FTS5 word/prefix query → trigram fallback for substrings and typos →
 * in-memory re-rank with the fuzzy scorer → grouped hits. Returns ids; the renderer holds the rows.
 *
 * The FTS stage runs per kind, inside that kind's rowid range (rowid = kind × 1e9 + id, see searchIndex.ts):
 *  1. title matches, ranked by bm25 — usually a small set, so ranking it is cheap;
 *  2. matches through artist/album text, in rowid order (no ranking, stops at the limit).
 * Ranking every match instead cost ~30 ms at 20k tracks for generic words ("a", a name every album shares),
 * and one overall limit let albums crowd every song out of the candidates.
 */
export class SearchService {
  private titled
  private any
  private tri
  private byRowid
  private plays
  private lyricRows
  private lyricText

  constructor(db: DB) {
    this.titled = db.prepare(
      `SELECT rowid, primary_text AS p, secondary_text AS s FROM search_fts
        WHERE search_fts MATCH ? AND rowid BETWEEN ? AND ? ORDER BY bm25(search_fts, 0, 0, 10, 3, 1) LIMIT ?`
    )
    this.any = db.prepare(
      `SELECT rowid, primary_text AS p, secondary_text AS s FROM search_fts
        WHERE search_fts MATCH ? AND rowid BETWEEN ? AND ? LIMIT ?`
    )
    this.tri = db.prepare('SELECT rowid, bm25(search_tri) AS r FROM search_tri WHERE search_tri MATCH ? ORDER BY r LIMIT 300')
    this.byRowid = db.prepare('SELECT primary_text AS p, secondary_text AS s FROM search_fts WHERE rowid = ?')
    this.plays = db.prepare('SELECT play_count AS n FROM track_stats WHERE track_id = ?')
    this.lyricRows = db.prepare('SELECT rowid FROM lyrics_fts WHERE lyrics_fts MATCH ? LIMIT ?')
    this.lyricText = db.prepare('SELECT plain FROM lyrics WHERE track_id = ?')
  }

  private popularity(trackId: number): number {
    const r = this.plays.get(trackId) as { n: number } | undefined
    return r && r.n > 0 ? Math.min(POPULARITY_MAX, POPULARITY_STEP * Math.log2(1 + r.n)) : 0
  }

  /** Songs whose stored lyrics contain the query, with the line that matched; songs already found by name are left out. */
  private lyrics(q: string, found: Set<number>): LyricsSearchHit[] {
    const base = new Map<number, number>()
    // a one-letter word is matched whole, not as a prefix: the prefix index starts at two letters, and expanding
    // "t*" over every lyric word took ~20 ms at 20k songs
    const words = q.split(' ')
    const prefixed = (w: string): string => (w.length >= 2 ? `${quote(w)}*` : quote(w))
    const phrase = words[words.length - 1].length >= 2 ? `${quote(q)}*` : quote(q)
    const allWords = words.map(prefixed).join(' ')
    try {
      for (const r of this.lyricRows.all(phrase, LYRICS_CANDIDATES) as { rowid: number }[]) base.set(r.rowid, LYRICS_PHRASE_SCORE)
      if (base.size < LYRICS_LIMIT && words.length > 1) {
        for (const r of this.lyricRows.all(allWords, LYRICS_CANDIDATES) as { rowid: number }[]) {
          if (!base.has(r.rowid)) base.set(r.rowid, LYRICS_WORDS_SCORE)
        }
      }
    } catch {
      return []
    }
    const hits: LyricsSearchHit[] = []
    for (const [id, score] of base) {
      if (!found.has(id)) hits.push({ id, score: score + this.popularity(id), line: '' })
    }
    hits.sort((a, b) => b.score - a.score)
    const top = hits.slice(0, LYRICS_LIMIT)
    for (const h of top) h.line = matchingLine((this.lyricText.get(h.id) as { plain: string | null } | undefined)?.plain ?? '', q)
    return top
  }

  query(raw: string): SearchResults {
    const t0 = performance.now()
    const q = normalize(raw)
    const empty: SearchResults = { query: raw, top: null, tracks: [], albums: [], artists: [], genres: [], lyrics: [], tookMs: 0, usedTrigram: false }
    if (!q) return empty

    const cands = new Map<number, { p: string; s: string; order: number }>()
    let order = 0
    const add = (r: Row): void => {
      if (!cands.has(r.rowid)) cands.set(r.rowid, { p: r.p, s: r.s, order: order++ })
    }
    const terms = q.split(' ').map((w) => `${quote(w)}*`).join(' ')
    try {
      for (const kind of KINDS) {
        const lo = rowidOf(kind, 0)
        const hi = rowidOf(kind, ROWID_SPAN - 1)
        const n = CANDIDATES[kind]
        for (const r of this.titled.all(`primary_text : (${terms})`, lo, hi, n) as Row[]) add(r)
        for (const r of this.any.all(terms, lo, hi, n) as Row[]) add(r)
      }
    } catch {
      /* a query FTS can't parse: fall through to trigrams */
    }

    let usedTrigram = false
    if (cands.size < TRIGRAM_BELOW && q.length >= 3) {
      const grams = trigrams(q).filter((g) => g.trim().length === 3)
      if (grams.length) {
        usedTrigram = true
        for (const r of this.tri.all(grams.map(quote).join(' OR ')) as { rowid: number }[]) {
          if (cands.has(r.rowid)) continue
          const row = this.byRowid.get(r.rowid) as { p: string; s: string } | undefined
          if (row) add({ rowid: r.rowid, ...row })
        }
      }
    }

    const groups: Record<SearchKind, SearchHit[]> = { track: [], album: [], artist: [], genre: [] }
    for (const [rowid, c] of cands) {
      const direct = matchScore(q, c.p)
      const score = Math.max(direct, c.s ? 0.85 * matchScore(q, `${c.p} ${c.s}`) : 0)
      if (score <= 0) continue
      const { kind, id } = fromRowid(rowid)
      const boost = kind === 'track' ? this.popularity(id) : 0
      // candidate order (title matches by bm25 first) breaks ties between equal fuzzy scores
      groups[kind].push({ kind, id, score: score + boost - c.order * 1e-6 })
    }
    for (const k of Object.keys(groups) as SearchKind[]) {
      groups[k].sort((a, b) => b.score - a.score)
      groups[k] = groups[k].slice(0, LIMITS[k])
    }
    let top: SearchHit | null = null
    for (const k of Object.keys(groups) as SearchKind[]) {
      const h = groups[k][0]
      if (h && (!top || h.score + TOP_BIAS[k] > top.score + TOP_BIAS[top.kind])) top = h
    }
    return {
      query: raw,
      top,
      tracks: groups.track,
      albums: groups.album,
      artists: groups.artist,
      genres: groups.genre,
      lyrics: q.length >= LYRICS_MIN_QUERY ? this.lyrics(q, new Set(groups.track.map((h) => h.id))) : [],
      tookMs: Math.round((performance.now() - t0) * 10) / 10,
      usedTrigram
    }
  }
}
