import { normalize } from '@shared/core/normalize'
import type { SearchKind } from '@shared/types'
import type { DB } from './connection'

/**
 * Keeps the search tables (ARCHITECTURE §3) in step with the library:
 *   search_fts — words and prefixes (unicode61, diacritics removed), bm25-ranked;
 *   search_tri — trigrams, for substrings and typos;
 *   lyrics_fts — stored lyrics (M5), rowid = track id; kept apart so lyrics never slow a name search.
 * search_fts and search_tri hold normalised text and share one rowid per item: kind × 1e9 + id. Written by the
 * scanner worker (incrementally after each scan) and, for lyrics found later, by the lyrics service in main;
 * read by SearchService in main.
 */
/** 2 (M5): stored lyrics are indexed in lyrics_fts */
export const SEARCH_INDEX_VERSION = 2

const KIND_NUM: Record<SearchKind, number> = { track: 1, album: 2, artist: 3, genre: 4 }
const NUM_KIND: SearchKind[] = ['track', 'track', 'album', 'artist', 'genre']
const BASE = 1_000_000_000
/** ids of one kind live in [kind × BASE, kind × BASE + ROWID_SPAN) */
export const ROWID_SPAN = BASE

export const rowidOf = (kind: SearchKind, id: number): number => KIND_NUM[kind] * BASE + id
export const fromRowid = (rowid: number): { kind: SearchKind; id: number } => ({ kind: NUM_KIND[Math.floor(rowid / BASE)], id: rowid % BASE })

const join = (...parts: (string | null | undefined)[]): string => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of parts) {
    const n = normalize(p)
    if (n && !seen.has(n)) {
      seen.add(n)
      out.push(n)
    }
  }
  return out.join(' ')
}

interface TrackIndexRow {
  id: number
  title: string
  artist: string
  album: string | null
  albumArtist: string | null
  lyrics: string | null
}

type LyricsStmts = { del: { run(id: number): unknown }; ins: { run(text: string, id: number): unknown } }
const lyricsStmts = new WeakMap<DB, LyricsStmts>()

/**
 * A track's lyrics changed (LyricsService, main): re-index them. Only lyrics stored locally are searchable;
 * trigrams skip them (typo matching over whole lyrics would swamp the results).
 */
export function setTrackLyrics(db: DB, trackId: number, text: string | null): void {
  let s = lyricsStmts.get(db)
  if (!s) {
    s = {
      del: db.prepare<[number]>('DELETE FROM lyrics_fts WHERE rowid = ?'),
      ins: db.prepare<[string, number]>('INSERT INTO lyrics_fts (rowid, text) SELECT id, ? FROM tracks WHERE id = ? AND missing = 0')
    }
    lyricsStmts.set(db, s)
  }
  const norm = normalize(text)
  db.transaction(() => {
    s.del.run(trackId)
    if (norm) s.ins.run(norm, trackId)
  })()
}

/**
 * Rows written since the last segment merge after which `optimizeIfNeeded` merges. Chunked scanner writes
 * leave many small FTS5 segments that every query has to merge: at 20k tracks a query took 3–4× longer
 * until `optimize` (≈80 ms) folded them into one.
 */
const OPTIMIZE_AFTER = 500

export class SearchIndexWriter {
  private s
  private writes = 0

  constructor(private db: DB) {
    const trackSql = `SELECT t.id, t.title, t.artist_display AS artist, al.title AS album, aa.name AS albumArtist, ly.plain AS lyrics
        FROM tracks t
        LEFT JOIN albums al ON al.id = t.album_id
        LEFT JOIN artists aa ON aa.id = al.album_artist_id
        LEFT JOIN lyrics ly ON ly.track_id = t.id
       WHERE t.missing = 0`
    this.s = {
      insFts: db.prepare('INSERT INTO search_fts (rowid, kind, ref_id, primary_text, secondary_text, lyrics) VALUES (?, ?, ?, ?, ?, ?)'),
      insTri: db.prepare('INSERT INTO search_tri (rowid, kind, ref_id, text) VALUES (?, ?, ?, ?)'),
      delFts: db.prepare('DELETE FROM search_fts WHERE rowid = ?'),
      insLyrics: db.prepare('INSERT INTO lyrics_fts (rowid, text) VALUES (?, ?)'),
      delLyrics: db.prepare('DELETE FROM lyrics_fts WHERE rowid = ?'),
      dropMissingLyrics: db.prepare('DELETE FROM lyrics_fts WHERE rowid IN (SELECT id FROM tracks WHERE missing = 1)'),
      delTri: db.prepare('DELETE FROM search_tri WHERE rowid = ?'),
      delGroupsFts: db.prepare('DELETE FROM search_fts WHERE rowid >= ?'),
      delGroupsTri: db.prepare('DELETE FROM search_tri WHERE rowid >= ?'),
      dropMissingFts: db.prepare(`DELETE FROM search_fts WHERE rowid IN (SELECT ${BASE} + id FROM tracks WHERE missing = 1)`),
      dropMissingTri: db.prepare(`DELETE FROM search_tri WHERE rowid IN (SELECT ${BASE} + id FROM tracks WHERE missing = 1)`),
      track: db.prepare(`${trackSql} AND t.id = ?`),
      allTracks: db.prepare(trackSql),
      albums: db.prepare(`SELECT al.id, al.title, ar.name AS artist FROM albums al LEFT JOIN artists ar ON ar.id = al.album_artist_id
         WHERE EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing = 0)`),
      artists: db.prepare(`SELECT ar.id, ar.name FROM artists ar
         WHERE EXISTS (SELECT 1 FROM track_artists ta JOIN tracks t ON t.id = ta.track_id AND t.missing = 0 WHERE ta.artist_id = ar.id)`),
      genres: db.prepare(`SELECT g.id, g.name FROM genres g
         WHERE EXISTS (SELECT 1 FROM track_genres tg JOIN tracks t ON t.id = tg.track_id AND t.missing = 0 WHERE tg.genre_id = g.id)`),
      getVersion: db.prepare("SELECT value_json FROM kv WHERE key = 'search.version'"),
      setVersion: db.prepare(
        "INSERT INTO kv (key, value_json) VALUES ('search.version', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json"
      )
    }
  }

  private put(kind: SearchKind, id: number, primary: string, secondary: string): void {
    this.writes++
    const rowid = rowidOf(kind, id)
    this.s.insFts.run(rowid, kind, id, primary, secondary, '')
    this.s.insTri.run(rowid, kind, id, secondary ? `${primary} ${secondary}` : primary)
  }

  private putTrack(t: TrackIndexRow): void {
    this.put('track', t.id, normalize(t.title), join(t.artist, t.album, t.albumArtist))
    const lyrics = normalize(t.lyrics)
    if (lyrics) this.s.insLyrics.run(t.id, lyrics)
  }

  /** Rebuild everything when the index format changed (or was never built). Returns true if it rebuilt. */
  ensureCurrent(): boolean {
    const row = this.s.getVersion.get() as { value_json: string } | undefined
    if (row && Number(row.value_json) === SEARCH_INDEX_VERSION) return false
    this.rebuildAll()
    return true
  }

  rebuildAll(): void {
    this.db.transaction(() => {
      this.db.exec('DELETE FROM search_fts; DELETE FROM search_tri; DELETE FROM lyrics_fts;')
      // .all(), not .iterate(): better-sqlite3 refuses writes while a read cursor is open on the connection
      for (const t of this.s.allTracks.all() as TrackIndexRow[]) {
        this.putTrack(t)
      }
      this.writeGroups()
      this.s.setVersion.run(String(SEARCH_INDEX_VERSION))
    })()
    this.optimize()
  }

  /** Merge the index segments (see OPTIMIZE_AFTER). Call outside a long transaction, after a batch of writes. */
  optimizeIfNeeded(): boolean {
    if (this.writes < OPTIMIZE_AFTER) return false
    this.optimize()
    return true
  }

  private optimize(): void {
    this.db.exec(
      "INSERT INTO search_fts(search_fts) VALUES('optimize'); INSERT INTO search_tri(search_tri) VALUES('optimize'); INSERT INTO lyrics_fts(lyrics_fts) VALUES('optimize');"
    )
    this.writes = 0
  }

  /**
   * Re-index these tracks: missing ones drop out, the rest are rewritten. Cheap (≈10 µs a track), so the scanner
   * calls it for every chunk it writes; call `syncGroups()` once at the end. Runs inside the caller's transaction.
   */
  syncTracks(ids: Iterable<number>): void {
    for (const id of ids) {
      const rowid = rowidOf('track', id)
      this.s.delFts.run(rowid)
      this.s.delTri.run(rowid)
      this.s.delLyrics.run(id)
      const t = this.s.track.get(id) as TrackIndexRow | undefined
      if (t) this.putTrack(t)
    }
  }

  /** Drop every track that is now missing (e.g. its folder was removed), then rewrite the groups. */
  dropMissing(): void {
    this.s.dropMissingFts.run()
    this.s.dropMissingTri.run()
    this.s.dropMissingLyrics.run()
  }

  /** Albums, artists and genres are few: rewrite them all (names and membership may have changed). */
  syncGroups(): void {
    this.writeGroups()
  }

  private writeGroups(): void {
    const from = rowidOf('album', 0)
    this.s.delGroupsFts.run(from)
    this.s.delGroupsTri.run(from)
    for (const a of this.s.albums.all() as { id: number; title: string; artist: string | null }[]) this.put('album', a.id, normalize(a.title), normalize(a.artist))
    for (const a of this.s.artists.all() as { id: number; name: string }[]) this.put('artist', a.id, normalize(a.name), '')
    for (const g of this.s.genres.all() as { id: number; name: string }[]) this.put('genre', g.id, normalize(g.name), '')
  }
}
