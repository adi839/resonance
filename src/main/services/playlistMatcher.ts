import type { DB } from '../db/connection'
import { MatchIndex, type MatchTrack } from '@shared/core/playlistMatch'
import type { ImportedPlaylist, ImportItem, ImportPreviewPlaylist } from '@shared/playlists'

/**
 * Matching imported songs and placeholders to the library (runs in the analytics worker: building the
 * index for a large library takes a moment). The index is rebuilt when the library changes.
 */
export class PlaylistMatcher {
  private index: MatchIndex | null = null
  private version = -1
  private readonly q

  constructor(db: DB) {
    this.q = {
      tracks: db.prepare<[], { id: number; title: string; artist: string; album: string | null; ms: number; isrc: string | null; path: string; artists: string | null }>(
        `SELECT t.id AS id, t.title AS title, t.artist_display AS artist, al.title AS album, t.duration_ms AS ms, t.isrc AS isrc, t.path AS path,
           (SELECT group_concat(a.name, char(31)) FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id) AS artists
         FROM tracks t LEFT JOIN albums al ON al.id = t.album_id WHERE t.missing = 0`
      ),
      placeholders: db.prepare<[], { id: number; title: string; artist: string | null; album: string | null; ms: number | null; isrc: string | null }>(
        'SELECT id, title, artist, album, duration_ms AS ms, isrc FROM playlist_entries WHERE track_id IS NULL LIMIT 50000'
      )
    }
  }

  /** `version` changes whenever the library does (main counts library deltas). */
  private ensure(version: number): MatchIndex {
    if (this.index && version === this.version) return this.index
    const rows = this.q.tracks.all()
    const tracks: MatchTrack[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      artists: [...new Set([...(r.artists ? r.artists.split('\u001f') : []), r.artist])],
      album: r.album,
      durationMs: r.ms,
      isrc: r.isrc,
      path: r.path
    }))
    this.index = new MatchIndex(tracks)
    this.version = version
    return this.index
  }

  preview(playlists: ImportedPlaylist[], version: number): ImportPreviewPlaylist[] {
    const index = this.ensure(version)
    return playlists.map((p) => ({ ...p, matches: p.items.map((it) => index.match(it)) }))
  }

  /** [entryId, trackId] for placeholders that now match a library song with confidence. */
  placeholders(version: number): [number, number][] {
    const rows = this.q.placeholders.all()
    if (!rows.length) return []
    const index = this.ensure(version)
    const out: [number, number][] = []
    for (const r of rows) {
      const item: ImportItem = { title: r.title, artist: r.artist, album: r.album, durationMs: r.ms, isrc: r.isrc }
      const m = index.match(item)
      if (m.status === 'matched' && m.trackId != null) out.push([r.id, m.trackId])
    }
    return out
  }
}
