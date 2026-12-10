import type { DB } from '../db/connection'
import type { FeedbackState } from '@shared/types'

/**
 * Likes and negative signals (brief §E; DECISIONS D144–D146), in `track_feedback` / `artist_feedback`.
 * - liked: the heart; "Liked Songs" lists them newest first; a strong positive for the recommender.
 * - hidden: "Hide from recommendations"; never picked by mixes, radio, autoplay or smart shuffle.
 * - blocked artists: "Don't recommend this artist".
 * Nothing here stops a song from playing when the user picks it.
 */
export class FeedbackService {
  private readonly q

  constructor(
    private db: DB,
    private opts: { onChange?: (state: FeedbackState) => void; now?: () => number } = {}
  ) {
    this.q = {
      liked: db.prepare<[], { id: number; at: number }>(
        'SELECT f.track_id AS id, f.liked_at AS at FROM track_feedback f JOIN tracks t ON t.id = f.track_id WHERE f.liked_at IS NOT NULL ORDER BY f.liked_at DESC, f.track_id DESC'
      ),
      hidden: db.prepare<[], { id: number }>('SELECT track_id AS id FROM track_feedback WHERE hidden_at IS NOT NULL ORDER BY track_id'),
      blocked: db.prepare<[], { id: number }>('SELECT artist_id AS id FROM artist_feedback WHERE not_interested_at IS NOT NULL ORDER BY artist_id'),
      trackExists: db.prepare<[number], { ok: number }>('SELECT 1 AS ok FROM tracks WHERE id = ?'),
      artistExists: db.prepare<[number], { ok: number }>('SELECT 1 AS ok FROM artists WHERE id = ?'),
      setLiked: db.prepare<[{ id: number; at: number | null }]>(
        'INSERT INTO track_feedback (track_id, liked_at) VALUES (@id, @at) ON CONFLICT(track_id) DO UPDATE SET liked_at = CASE WHEN @at IS NULL THEN NULL ELSE COALESCE(liked_at, @at) END'
      ),
      setHidden: db.prepare<[{ id: number; at: number | null }]>(
        'INSERT INTO track_feedback (track_id, hidden_at) VALUES (@id, @at) ON CONFLICT(track_id) DO UPDATE SET hidden_at = CASE WHEN @at IS NULL THEN NULL ELSE COALESCE(hidden_at, @at) END'
      ),
      prune: db.prepare('DELETE FROM track_feedback WHERE liked_at IS NULL AND hidden_at IS NULL AND not_interested_at IS NULL'),
      setBlocked: db.prepare<[{ id: number; at: number | null }]>(
        'INSERT INTO artist_feedback (artist_id, not_interested_at) VALUES (@id, @at) ON CONFLICT(artist_id) DO UPDATE SET not_interested_at = @at'
      ),
      pruneArtists: db.prepare('DELETE FROM artist_feedback WHERE not_interested_at IS NULL')
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  state(): FeedbackState {
    return {
      liked: this.q.liked.all(),
      hidden: this.q.hidden.all().map((r) => r.id),
      blockedArtists: this.q.blocked.all().map((r) => r.id)
    }
  }

  setLiked(trackId: number, liked: boolean): void {
    if (!this.q.trackExists.get(trackId)) return
    this.db.transaction(() => {
      this.q.setLiked.run({ id: trackId, at: liked ? this.now() : null })
      this.q.prune.run()
    })()
    this.changed()
  }

  setHidden(trackId: number, hidden: boolean): void {
    if (!this.q.trackExists.get(trackId)) return
    this.db.transaction(() => {
      this.q.setHidden.run({ id: trackId, at: hidden ? this.now() : null })
      this.q.prune.run()
    })()
    this.changed()
  }

  setArtistBlocked(artistId: number, blocked: boolean): void {
    if (!this.q.artistExists.get(artistId)) return
    this.db.transaction(() => {
      this.q.setBlocked.run({ id: artistId, at: blocked ? this.now() : null })
      this.q.pruneArtists.run()
    })()
    this.changed()
  }

  private changed(): void {
    this.opts.onChange?.(this.state())
  }
}
