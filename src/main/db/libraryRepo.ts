import type { DB } from './connection'
import type { AlbumRow, ArtistRow, Folder, GenreRow, Palette, TrackRow, TracksPage } from '@shared/types'

const idList = (s: string | null): number[] => (s ? s.split(',').map(Number) : [])

function parsePalette(json: string | null): Palette | null {
  if (!json) return null
  try {
    return JSON.parse(json) as Palette
  } catch {
    return null
  }
}

/** Read-only library queries used by IPC handlers (main-process connection). */
export class LibraryRepo {
  private tracksStmt
  private albumsStmt
  private artistsStmt
  private genresStmt
  private foldersStmt
  private countStmt
  private pathStmt
  private livePathStmt
  private idByPathStmt

  constructor(private db: DB) {
    this.tracksStmt = db.prepare(`
      SELECT t.id, t.title, t.artist_display AS artist, t.album_id AS albumId, al.title AS album, aa.name AS albumArtist,
             t.track_no AS trackNo, t.disc_no AS discNo, t.year, t.duration_ms AS durationMs, COALESCE(c.hash, ac.hash) AS coverHash,
             t.folder_id AS folderId, t.path, t.codec, t.bitrate, t.lossless, t.playable, t.added_at AS addedAt,
             t.rg_track_gain AS rgTrackGain, t.rg_track_peak AS rgTrackPeak,
             t.rg_album_gain AS rgAlbumGain, t.rg_album_peak AS rgAlbumPeak,
             (SELECT group_concat(ta.artist_id, ',' ORDER BY ta.role = 'featured', ta.position)
                FROM track_artists ta WHERE ta.track_id = t.id) AS artistIds,
             (SELECT group_concat(tg.genre_id) FROM track_genres tg WHERE tg.track_id = t.id) AS genreIds
        FROM tracks t
        LEFT JOIN albums al ON al.id = t.album_id
        LEFT JOIN artists aa ON aa.id = al.album_artist_id
        LEFT JOIN covers c ON c.id = t.cover_id
        -- a song without a picture of its own shows its album's (which may come from the Cover Art Archive)
        LEFT JOIN covers ac ON ac.id = al.cover_id
       WHERE t.missing = 0 AND t.id > ?
       ORDER BY t.id
       LIMIT ?`)
    this.countStmt = db.prepare('SELECT COUNT(*) AS n FROM tracks WHERE missing = 0')
    this.albumsStmt = db.prepare(`
      SELECT al.id, al.title, ar.name AS artist, al.album_artist_id AS artistId, al.year, c.hash AS coverHash,
             c.palette_json AS paletteJson, al.is_compilation AS isCompilation, al.added_at AS addedAt,
             COUNT(t.id) AS trackCount, COALESCE(SUM(t.duration_ms), 0) AS durationMs
        FROM albums al
        JOIN tracks t ON t.album_id = al.id AND t.missing = 0
        LEFT JOIN artists ar ON ar.id = al.album_artist_id
        LEFT JOIN covers c ON c.id = al.cover_id
       GROUP BY al.id`)
    this.artistsStmt = db.prepare(`
      SELECT ar.id, ar.name, ar.sort_name AS sortName, COUNT(DISTINCT ta.track_id) AS trackCount,
             COUNT(DISTINCT t.album_id) AS albumCount, c.hash AS coverHash
        FROM artists ar
        JOIN track_artists ta ON ta.artist_id = ar.id
        JOIN tracks t ON t.id = ta.track_id AND t.missing = 0
        LEFT JOIN covers c ON c.id = ar.image_cover_id
       GROUP BY ar.id`)
    this.genresStmt = db.prepare(`
      SELECT g.id, g.name, COUNT(*) AS trackCount
        FROM genres g
        JOIN track_genres tg ON tg.genre_id = g.id
        JOIN tracks t ON t.id = tg.track_id AND t.missing = 0
       GROUP BY g.id`)
    this.foldersStmt = db.prepare(`
      SELECT f.id, f.path, f.enabled, f.added_at AS addedAt, f.last_scan_at AS lastScanAt,
             (SELECT COUNT(*) FROM tracks t WHERE t.folder_id = f.id AND t.missing = 0) AS trackCount
        FROM folders f WHERE f.enabled = 1 ORDER BY f.path`)
    this.pathStmt = db.prepare('SELECT path FROM tracks WHERE id = ?')
    this.livePathStmt = db.prepare('SELECT path FROM tracks WHERE id = ? AND missing = 0')
    this.idByPathStmt = db.prepare('SELECT id FROM tracks WHERE path = ? AND missing = 0')
  }

  getTracks(cursor: number, limit: number): TracksPage {
    type Raw = Omit<TrackRow, 'artistIds' | 'genreIds' | 'lossless' | 'playable'> & {
      artistIds: string | null
      genreIds: string | null
      lossless: number
      playable: number
    }
    const raw = this.tracksStmt.all(cursor, limit) as Raw[]
    const rows: TrackRow[] = raw.map((r) => ({
      ...r,
      artistIds: idList(r.artistIds),
      genreIds: idList(r.genreIds),
      lossless: !!r.lossless,
      playable: !!r.playable
    }))
    const total = (this.countStmt.get() as { n: number }).n
    return { rows, total, next: rows.length === limit ? rows[rows.length - 1].id : null }
  }

  getAlbums(): AlbumRow[] {
    type Raw = Omit<AlbumRow, 'palette' | 'isCompilation'> & { paletteJson: string | null; isCompilation: number }
    return (this.albumsStmt.all() as Raw[]).map(({ paletteJson, isCompilation, ...r }) => ({
      ...r,
      palette: parsePalette(paletteJson),
      isCompilation: !!isCompilation
    }))
  }

  getArtists(): ArtistRow[] {
    return this.artistsStmt.all() as ArtistRow[]
  }

  getGenres(): GenreRow[] {
    return this.genresStmt.all() as GenreRow[]
  }

  getFolders(): Folder[] {
    type Raw = Omit<Folder, 'enabled'> & { enabled: number }
    return (this.foldersStmt.all() as Raw[]).map((f) => ({ ...f, enabled: !!f.enabled }))
  }

  trackPath(id: number): string | null {
    const row = this.pathStmt.get(id) as { path: string } | undefined
    return row?.path ?? null
  }

  /** The file of a song that is in the library now (not one whose file went missing). */
  liveTrackPath(id: number): string | null {
    const row = this.livePathStmt.get(id) as { path: string } | undefined
    return row?.path ?? null
  }

  /** The song indexed from this file (free downloads bind a placeholder to the file picked for it, D192). */
  trackIdByPath(path: string): number | null {
    const row = this.idByPathStmt.get(path) as { id: number } | undefined
    return row?.id ?? null
  }
}
