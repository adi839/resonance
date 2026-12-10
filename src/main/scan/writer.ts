import { dirname } from 'node:path'
import type { ArtistCredit } from '@shared/core/artists'
import { normalize, sortKey } from '@shared/core/normalize'
import type { DB } from '../db/connection'
import type { ParsedTrack } from './metadata'

const VARIOUS = 'Various Artists'

export interface ExistingTrack {
  id: number
  path: string
  size: number
  mtime_ms: number
  missing: number
  folder_id: number
  album_id: number | null
}

/** All library writes for the scanner (worker-thread connection). Callers wrap batches in transactions. */
export class LibraryWriter {
  private artistIds = new Map<string, number>()
  private genreIds = new Map<string, number>()
  private s

  constructor(private db: DB) {
    this.s = {
      upsertArtist: db.prepare(
        `INSERT INTO artists (name, sort_name, name_norm) VALUES (?, ?, ?)
         ON CONFLICT(name_norm) DO UPDATE SET name_norm = name_norm RETURNING id`
      ),
      upsertGenre: db.prepare(
        `INSERT INTO genres (name, name_norm) VALUES (?, ?)
         ON CONFLICT(name_norm) DO UPDATE SET name_norm = name_norm RETURNING id`
      ),
      upsertAlbum: db.prepare(
        `INSERT INTO albums (title, title_norm, album_artist_id, group_key, year, is_compilation, added_at)
         VALUES (@title, @titleNorm, @albumArtistId, @groupKey, @year, @compilation, @now)
         ON CONFLICT(group_key) DO UPDATE SET
           album_artist_id = COALESCE(excluded.album_artist_id, albums.album_artist_id),
           is_compilation = MAX(albums.is_compilation, excluded.is_compilation)
         RETURNING id`
      ),
      byPath: db.prepare('SELECT id, path, size, mtime_ms, missing, folder_id, album_id FROM tracks WHERE path = ?'),
      moveCandidate: db.prepare(
        `SELECT id FROM tracks
          WHERE missing = 1 AND size = @size AND abs(duration_ms - @durationMs) <= 1500
            AND (title_norm = @titleNorm OR meta_source = 'filename')
          ORDER BY missing_since DESC LIMIT 1`
      ),
      insertTrack: db.prepare(
        `INSERT INTO tracks (path, folder_id, size, mtime_ms, title, title_norm, album_id, artist_display,
           track_no, track_total, disc_no, disc_total, year, duration_ms, bitrate, sample_rate, codec, lossless, playable,
           rg_track_gain, rg_track_peak, rg_album_gain, rg_album_peak, isrc, cover_id, meta_source, missing, added_at, updated_at)
         VALUES (@path, @folderId, @size, @mtimeMs, @title, @titleNorm, @albumId, @artistDisplay,
           @trackNo, @trackTotal, @discNo, @discTotal, @year, @durationMs, @bitrate, @sampleRate, @codec, @lossless, @playable,
           @rgTrackGain, @rgTrackPeak, @rgAlbumGain, @rgAlbumPeak, @isrc, @coverId, @metaSource, 0, @now, @now)`
      ),
      updateTrack: db.prepare(
        `UPDATE tracks SET path = @path, folder_id = @folderId, size = @size, mtime_ms = @mtimeMs, title = @title,
           title_norm = @titleNorm, album_id = @albumId, artist_display = @artistDisplay, track_no = @trackNo,
           track_total = @trackTotal, disc_no = @discNo, disc_total = @discTotal, year = @year, duration_ms = @durationMs,
           bitrate = @bitrate, sample_rate = @sampleRate, codec = @codec, lossless = @lossless, playable = @playable,
           rg_track_gain = @rgTrackGain, rg_track_peak = @rgTrackPeak, rg_album_gain = @rgAlbumGain,
           rg_album_peak = @rgAlbumPeak, isrc = @isrc, cover_id = @coverId, meta_source = @metaSource, missing = 0,
           missing_since = NULL, updated_at = @now
         WHERE id = @id`
      ),
      setFolder: db.prepare('UPDATE tracks SET folder_id = ? WHERE id = ?'),
      // local lyrics found while reading tags (D129); the user's sync offset survives
      upsertLyrics: db.prepare(
        `INSERT INTO lyrics (track_id, source, synced, plain, has_word_timing, instrumental, lrclib_id, user_offset_ms, fetched_at, retry_after)
         VALUES (@id, @source, @synced, @plain, @hasWordTiming, 0, NULL, 0, @now, @retryAfter)
         ON CONFLICT(track_id) DO UPDATE SET source = excluded.source, synced = excluded.synced, plain = excluded.plain,
           has_word_timing = excluded.has_word_timing, instrumental = 0, lrclib_id = NULL, fetched_at = excluded.fetched_at,
           retry_after = excluded.retry_after`
      ),
      // the file no longer has the lyrics it had: forget them (the lyrics view looks again when shown)
      clearLocalLyrics: db.prepare(
        `UPDATE lyrics SET source = 'none', synced = NULL, plain = NULL, has_word_timing = 0, fetched_at = 0, retry_after = 0
          WHERE track_id = ? AND source IN ('lrc_file', 'sylt', 'embedded_lrc', 'uslt')`
      ),
      clearArtists: db.prepare('DELETE FROM track_artists WHERE track_id = ?'),
      addArtist: db.prepare('INSERT OR IGNORE INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, ?, ?)'),
      clearGenres: db.prepare('DELETE FROM track_genres WHERE track_id = ?'),
      addGenre: db.prepare('INSERT OR IGNORE INTO track_genres (track_id, genre_id) VALUES (?, ?)'),
      markMissing: db.prepare('UPDATE tracks SET missing = 1, missing_since = ? WHERE id = ? AND missing = 0'),
      missingUnder: db.prepare(
        `SELECT id, album_id FROM tracks WHERE missing = 0 AND (path LIKE ? ESCAPE '\\')`
      ),
      albumKey: db.prepare('SELECT group_key FROM albums WHERE id = ?'),
      // a cover found online (Cover Art Archive) stays until the album's own files bring one
      albumCoverYear: db.prepare(
        `UPDATE albums SET
           cover_id = COALESCE(
             (SELECT cover_id FROM tracks WHERE album_id = @id AND missing = 0 AND cover_id IS NOT NULL
               ORDER BY COALESCE(disc_no, 1), COALESCE(track_no, 9999) LIMIT 1),
             (SELECT c.id FROM covers c WHERE c.id = albums.cover_id AND c.source = 'caa')),
           year = COALESCE((SELECT MAX(year) FROM tracks WHERE album_id = @id AND missing = 0), year)
         WHERE id = @id`
      ),
      albumPrimaryArtists: db.prepare(
        `SELECT ta.artist_id AS artistId FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
          WHERE t.album_id = ? AND t.missing = 0 AND ta.role = 'primary' AND ta.position = 0
          GROUP BY ta.artist_id`
      ),
      setAlbumArtist: db.prepare('UPDATE albums SET album_artist_id = ?, is_compilation = ? WHERE id = ?'),
      // the artist's most used cover; else the cover of one of their albums (one found online)
      artistImages: db.prepare(
        `UPDATE artists SET image_cover_id = COALESCE(
           (SELECT t.cover_id FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
             WHERE ta.artist_id = artists.id AND t.missing = 0 AND t.cover_id IS NOT NULL
             GROUP BY t.cover_id
             ORDER BY MIN(ta.role = 'featured'), COUNT(*) DESC LIMIT 1),
           (SELECT al.cover_id FROM albums al
             WHERE al.album_artist_id = artists.id AND al.cover_id IS NOT NULL
               AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing = 0)
             ORDER BY al.year DESC, al.id LIMIT 1))`
      )
    }
  }

  allTracks(): ExistingTrack[] {
    return this.db.prepare('SELECT id, path, size, mtime_ms, missing, folder_id, album_id FROM tracks').all() as ExistingTrack[]
  }

  byPath(path: string): ExistingTrack | undefined {
    return this.s.byPath.get(path) as ExistingTrack | undefined
  }

  artistId(name: string, sort?: string): number {
    const key = normalize(name)
    const cached = this.artistIds.get(key)
    if (cached != null) return cached
    const row = this.s.upsertArtist.get(name, sort ? sortKey(sort) : sortKey(name), key) as { id: number }
    this.artistIds.set(key, row.id)
    return row.id
  }

  genreId(name: string): number {
    const key = normalize(name)
    const cached = this.genreIds.get(key)
    if (cached != null) return cached
    const row = this.s.upsertGenre.get(name, key) as { id: number }
    this.genreIds.set(key, row.id)
    return row.id
  }

  /**
   * Album identity = normalised title + album artist, or + folder when there is no album artist
   * (so two different "Greatest Hits" never merge, and untagged compilations stay together).
   */
  albumId(p: ParsedTrack, now: number): number | null {
    if (!p.album) return null
    const titleNorm = normalize(p.album)
    const albumArtistId = p.albumArtist ? this.artistId(p.albumArtist) : null
    const groupKey = p.albumArtist
      ? `${titleNorm}|${normalize(p.albumArtist)}`
      : `${titleNorm}|dir:${dirname(p.path).toLowerCase()}`
    const compilation = p.compilation || (p.albumArtist ? normalize(p.albumArtist) === normalize(VARIOUS) : false)
    const row = this.s.upsertAlbum.get({
      title: p.album,
      titleNorm,
      albumArtistId,
      groupKey,
      year: p.year ?? null,
      compilation: compilation ? 1 : 0,
      now
    }) as { id: number }
    return row.id
  }

  private params(p: ParsedTrack, folderId: number, albumId: number | null, coverId: number | null, now: number) {
    return {
      path: p.path,
      folderId,
      size: p.size,
      mtimeMs: p.mtimeMs,
      title: p.title,
      titleNorm: p.titleNorm,
      albumId,
      artistDisplay: p.artistDisplay,
      trackNo: p.trackNo ?? null,
      trackTotal: p.trackTotal ?? null,
      discNo: p.discNo ?? null,
      discTotal: p.discTotal ?? null,
      year: p.year ?? null,
      durationMs: p.durationMs,
      bitrate: p.bitrate ?? null,
      sampleRate: p.sampleRate ?? null,
      codec: p.codec ?? null,
      lossless: p.lossless ? 1 : 0,
      playable: p.playable ? 1 : 0,
      rgTrackGain: p.rgTrackGain ?? null,
      rgTrackPeak: p.rgTrackPeak ?? null,
      rgAlbumGain: p.rgAlbumGain ?? null,
      rgAlbumPeak: p.rgAlbumPeak ?? null,
      isrc: p.isrc ?? null,
      coverId,
      metaSource: p.metaSource,
      now
    }
  }

  /**
   * Insert or update one parsed file. Returns the track id and whether it was new.
   * A new path that matches a recently-missing track (same size and duration, same title or
   * untagged) is treated as a move: the old id is kept so history and likes survive.
   */
  upsertTrack(
    p: ParsedTrack,
    folderId: number,
    coverId: number | null,
    now: number
  ): { id: number; kind: 'added' | 'updated'; prevAlbumId: number | null; albumId: number | null } {
    const albumId = this.albumId(p, now)
    const params = this.params(p, folderId, albumId, coverId, now)
    const existing = this.byPath(p.path)
    let id: number
    let kind: 'added' | 'updated'
    let prevAlbumId: number | null = null
    if (existing) {
      id = existing.id
      prevAlbumId = existing.album_id
      this.s.updateTrack.run({ ...params, id })
      kind = existing.missing ? 'added' : 'updated'
    } else {
      const moved = this.s.moveCandidate.get({ size: p.size, durationMs: p.durationMs, titleNorm: p.titleNorm }) as
        | { id: number }
        | undefined
      if (moved) {
        id = moved.id
        this.s.updateTrack.run({ ...params, id })
        kind = 'added'
      } else {
        id = Number(this.s.insertTrack.run(params).lastInsertRowid)
        kind = 'added'
      }
    }
    this.setArtists(id, p.credits, p.artistSort)
    this.setGenres(id, p.genres)
    if (p.lyrics) {
      const l = p.lyrics
      // plain-only lyrics may still have a synced version online: retry_after 0 lets the lyrics view look
      this.s.upsertLyrics.run({ id, source: l.source, synced: l.synced, plain: l.plain, hasWordTiming: l.hasWordTiming ? 1 : 0, now, retryAfter: l.synced ? null : 0 })
    } else this.s.clearLocalLyrics.run(id)
    return { id, kind, prevAlbumId, albumId }
  }

  setFolder(trackId: number, folderId: number): void {
    this.s.setFolder.run(folderId, trackId)
  }

  private setArtists(trackId: number, credits: ArtistCredit[], primarySort?: string): void {
    this.s.clearArtists.run(trackId)
    let primaryPos = 0
    let featPos = 0
    credits.forEach((c, i) => {
      const artistId = this.artistId(c.name, i === 0 ? primarySort : undefined)
      this.s.addArtist.run(trackId, artistId, c.role, c.role === 'primary' ? primaryPos++ : featPos++)
    })
  }

  private setGenres(trackId: number, genres: string[]): void {
    this.s.clearGenres.run(trackId)
    for (const g of genres) this.s.addGenre.run(trackId, this.genreId(g))
  }

  markMissing(ids: Iterable<number>, now: number): void {
    for (const id of ids) this.s.markMissing.run(now, id)
  }

  /** Non-missing tracks whose path is under `dir`. */
  tracksUnder(dir: string): { id: number; album_id: number | null }[] {
    const prefix = dir.replace(/[\\/]+$/, '') + (dir.includes('/') ? '/' : '\\')
    const escaped = prefix.replace(/[\\%_]/g, (ch) => '\\' + ch)
    return this.s.missingUnder.all(escaped + '%') as { id: number; album_id: number | null }[]
  }

  /** Recompute cover/year, and album artist for albums that had none tagged. */
  finalizeAlbums(albumIds: Iterable<number>): void {
    let variousId: number | null = null
    for (const id of albumIds) {
      this.s.albumCoverYear.run({ id })
      const key = (this.s.albumKey.get(id) as { group_key: string } | undefined)?.group_key
      if (!key || !key.includes('|dir:')) continue
      const artists = this.s.albumPrimaryArtists.all(id) as { artistId: number }[]
      if (artists.length === 1) this.s.setAlbumArtist.run(artists[0].artistId, 0, id)
      else if (artists.length > 1) {
        variousId ??= this.artistId(VARIOUS)
        this.s.setAlbumArtist.run(variousId, 1, id)
      }
    }
  }

  refreshArtistImages(): void {
    this.s.artistImages.run()
  }
}
