import { normalize } from '@shared/core/normalize'
import type { OnlineStatus } from '@shared/online'
import type { DB } from '../db/connection'
import { pickReleaseGroup, type CoverArtClient } from '../net/coverArt'
import { isLastfmKey, LastfmKeyError, type ArtistTag, type LastfmClient } from '../net/lastfm'
import { NetError, OfflineError } from '../net/netClient'
import type { CoverStore } from '../scan/covers'

/**
 * Online enrichment in the background (brief: optional online enrichment; D46 rules apply through NetClient):
 * - covers: albums without one get the front cover of their MusicBrainz release group from the Cover Art
 *   Archive (1 request a second per host, only album title and artist are sent);
 * - Last.fm: for each library artist (most played first), similar artists that are also in the library and
 *   the artist's top tags. The recommender reads both (external_similar / external_tags) and reloads when
 *   `kv external.version` moves.
 * Each album / artist is looked up once a month at most (`online_lookups`); a scan pauses the cover job.
 */

const DAY = 86_400_000
/** tags about how someone feels or what they own, not about the music */
const TAG_STOPLIST = new Set([
  'seen live', 'favorites', 'favourites', 'favorite', 'favourite', 'my favorite', 'my favourite', 'albums i own',
  'under 2000 listeners', 'spotify', 'check out', 'awesome', 'love', 'beautiful', 'cool', 'good', 'best', 'amazing', 'music'
])
const MAX_TAGS = 8
/** Last.fm tag counts are relative to the artist's top tag (100) */
const MIN_TAG_COUNT = 10
const MIN_MATCH = 0.05
/** artists between two "recommender, reload" signals */
const BATCH = 25
const MAX_RETRY_WAIT_MS = 10 * 60_000

export interface EnrichmentOptions {
  /** the online master switch */
  online: () => boolean
  /** Settings → cover art from MusicBrainz */
  coverArt: () => boolean
  lastfmKey: () => string
  /** null: that lookup never runs (tests without a mock server) */
  lastfm: LastfmClient | null
  coverArtClient: CoverArtClient | null
  covers: CoverStore
  /** a scan is running: it writes covers itself */
  busy: () => boolean
  /** songs whose cover changed (their album got one) */
  onCovers: (trackIds: number[]) => void
  onStatus: () => void
  now?: () => number
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class EnrichmentService {
  private now: () => number
  private q
  private saveArtist
  private coversRunning = false
  private lastfmRunning = false
  private jobs = new Set<Promise<void>>()
  private stopped = false
  private badKey: string | null = null
  private progress = { covers: { done: 0, total: 0 }, lastfm: { done: 0, total: 0 } }
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** the last few things the lookups did (diagnostics; tests read it) */
  readonly events: string[] = []

  private note(event: string): void {
    this.events.push(`${new Date(this.now()).toISOString().slice(11, 23)} ${event}`)
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200)
  }

  constructor(
    private db: DB,
    private o: EnrichmentOptions
  ) {
    this.now = o.now ?? Date.now
    const retry = `(CASE l.status WHEN 'error' THEN ${7 * DAY} ELSE ${30 * DAY} END)`
    this.q = {
      albumsNeedingCovers: db.prepare<[number], { id: number; title: string; artist: string; compilation: number }>(
        `SELECT al.id, al.title, COALESCE(ar.name, '') AS artist, al.is_compilation AS compilation
           FROM albums al
           LEFT JOIN artists ar ON ar.id = al.album_artist_id
           LEFT JOIN online_lookups l ON l.kind = 'cover-album' AND l.entity_id = al.id
          WHERE al.cover_id IS NULL AND TRIM(al.title) <> ''
            AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing = 0)
            AND (l.looked_at IS NULL OR l.looked_at < ? - ${retry})
          ORDER BY al.added_at DESC, al.id
          LIMIT 1000`
      ),
      coverId: db.prepare<[string], { id: number }>('SELECT id FROM covers WHERE hash = ?'),
      setAlbumCover: db.prepare('UPDATE albums SET cover_id = ? WHERE id = ? AND cover_id IS NULL'),
      setArtistImage: db.prepare(
        'UPDATE artists SET image_cover_id = ? WHERE id = (SELECT album_artist_id FROM albums WHERE id = ?) AND image_cover_id IS NULL'
      ),
      albumTracks: db.prepare<[number], { id: number }>('SELECT id FROM tracks WHERE album_id = ? AND missing = 0'),
      artistsNeedingLastfm: db.prepare<[number], { id: number; name: string }>(
        `SELECT ar.id, ar.name
           FROM artists ar
           JOIN track_artists ta ON ta.artist_id = ar.id
           JOIN tracks t ON t.id = ta.track_id AND t.missing = 0
           LEFT JOIN track_stats s ON s.track_id = t.id
           LEFT JOIN online_lookups l ON l.kind = 'lastfm-artist' AND l.entity_id = ar.id
          WHERE ar.name_norm NOT IN ('', 'various artists', 'unknown artist')
            AND (l.looked_at IS NULL OR l.looked_at < ? - ${retry})
          GROUP BY ar.id
          ORDER BY COALESCE(SUM(s.play_count), 0) DESC, COUNT(*) DESC, ar.id
          LIMIT 2000`
      ),
      artistNames: db.prepare<[], { id: number; norm: string }>('SELECT id, name_norm AS norm FROM artists'),
      mark: db.prepare(
        `INSERT INTO online_lookups (kind, entity_id, status, looked_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, entity_id) DO UPDATE SET status = excluded.status, looked_at = excluded.looked_at`
      ),
      delSimilar: db.prepare("DELETE FROM external_similar WHERE source = 'lastfm' AND kind = 'artist' AND from_id = ?"),
      addSimilar: db.prepare("INSERT OR REPLACE INTO external_similar (source, kind, from_id, to_id, match) VALUES ('lastfm', 'artist', ?, ?, ?)"),
      delTags: db.prepare("DELETE FROM external_tags WHERE source = 'lastfm' AND kind = 'artist' AND entity_id = ?"),
      addTag: db.prepare("INSERT OR REPLACE INTO external_tags (source, kind, entity_id, tag, weight) VALUES ('lastfm', 'artist', ?, ?, ?)"),
      bump: db.prepare(
        `INSERT INTO kv (key, value_json) VALUES ('external.version', '1')
         ON CONFLICT(key) DO UPDATE SET value_json = CAST(CAST(value_json AS INTEGER) + 1 AS TEXT)`
      ),
      caaAlbums: db.prepare<[], { n: number }>(
        `SELECT COUNT(*) AS n FROM albums al JOIN covers c ON c.id = al.cover_id
          WHERE c.source = 'caa' AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing = 0)`
      ),
      similarArtists: db.prepare<[], { n: number }>("SELECT COUNT(DISTINCT from_id) AS n FROM external_similar WHERE source = 'lastfm'"),
      taggedArtists: db.prepare<[], { n: number }>("SELECT COUNT(DISTINCT entity_id) AS n FROM external_tags WHERE source = 'lastfm'")
    }
    this.saveArtist = db.transaction((id: number, links: [number, number][], tags: ArtistTag[]) => {
      this.q.delSimilar.run(id)
      for (const [to, match] of links) this.q.addSimilar.run(id, to, match)
      this.q.delTags.run(id)
      for (const t of tags) this.q.addTag.run(id, t.name, Math.min(1, t.count / 100))
    })
  }

  private coversOn(): boolean {
    return !!this.o.coverArtClient && this.o.online() && this.o.coverArt()
  }

  private lastfmOn(): boolean {
    const key = this.o.lastfmKey().trim()
    return !!this.o.lastfm && this.o.online() && isLastfmKey(key) && this.badKey !== key
  }

  /** Start whatever is switched on and not already running (after launch, a scan, a settings change). */
  kick(): void {
    if (this.stopped) return
    if (!this.coversRunning && this.coversOn()) this.track(this.runCovers())
    if (!this.lastfmRunning && this.lastfmOn()) this.track(this.runLastfm())
    this.o.onStatus()
  }

  private track(job: Promise<void>): void {
    this.jobs.add(job)
    void job.finally(() => this.jobs.delete(job))
  }

  /** Resolves once no lookup is running (tests). */
  async whenIdle(): Promise<void> {
    while (this.jobs.size) await Promise.all([...this.jobs])
  }

  stop(): void {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
  }

  /** after a cache clear: everything may be looked up again */
  reset(): void {
    this.badKey = null
    this.q.bump.run()
  }

  status(): OnlineStatus {
    const key = this.o.lastfmKey().trim()
    const lastfmState = !this.o.lastfm || !this.o.online() || !isLastfmKey(key) ? 'off' : this.badKey === key ? 'invalidKey' : this.lastfmRunning ? 'running' : 'idle'
    return {
      covers: {
        state: !this.coversOn() ? 'off' : this.coversRunning ? 'running' : 'idle',
        ...this.progress.covers,
        found: this.q.caaAlbums.get()?.n ?? 0
      },
      lastfm: {
        state: lastfmState,
        ...this.progress.lastfm,
        artists: this.q.similarArtists.get()?.n ?? 0,
        tagged: this.q.taggedArtists.get()?.n ?? 0
      }
    }
  }

  /** A host asked us to wait (429/503): try again once it should be fine. */
  private retryLater(e: unknown): boolean {
    if (!(e instanceof NetError) || !e.retryAfterMs) return false
    if (!this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        this.kick()
      }, Math.min(MAX_RETRY_WAIT_MS, e.retryAfterMs + 1000))
    }
    return true
  }

  private async runCovers(): Promise<void> {
    const client = this.o.coverArtClient
    if (!client) return
    this.coversRunning = true
    const changed: number[] = []
    const flush = (): void => {
      if (changed.length) this.o.onCovers(changed.splice(0))
    }
    try {
      const todo = this.q.albumsNeedingCovers.all(this.now())
      this.note(`covers: ${todo.length} albums to look up`)
      this.progress.covers = { done: 0, total: todo.length }
      this.o.onStatus()
      for (const al of todo) {
        if (this.stopped || !this.coversOn() || this.o.busy()) {
          this.note(`covers: paused (${this.stopped ? 'stopped' : !this.coversOn() ? 'switched off' : 'scanning'})`)
          break
        }
        let status: 'found' | 'none' | 'error' = 'none'
        try {
          const artist = al.compilation ? 'Various Artists' : al.artist
          const hit = pickReleaseGroup(await client.searchReleaseGroups(artist, al.title), artist, al.title)
          const image = hit ? await client.frontCover(hit.id) : null
          const hash = image ? await this.o.covers.storeImage(image, 'caa') : null
          const coverId = hash ? this.q.coverId.get(hash)?.id : undefined
          if (coverId != null && this.q.setAlbumCover.run(coverId, al.id).changes) {
            this.q.setArtistImage.run(coverId, al.id)
            for (const t of this.q.albumTracks.all(al.id)) changed.push(t.id)
            status = 'found'
          }
        } catch (e) {
          this.note(`covers: album ${al.id} failed: ${e instanceof Error ? e.message : String(e)}`)
          if (e instanceof OfflineError || this.retryLater(e)) break
          status = 'error'
        }
        this.q.mark.run('cover-album', al.id, status, this.now())
        this.note(`covers: album ${al.id} ${status}`)
        this.progress.covers.done++
        if (changed.length >= 50) flush()
        this.o.onStatus()
      }
    } catch (e) {
      this.note(`covers: stopped: ${e instanceof Error ? e.message : String(e)}`)
      console.warn('[online] cover lookups stopped', e)
    } finally {
      flush()
      this.coversRunning = false
      this.o.onStatus()
    }
  }

  private async runLastfm(): Promise<void> {
    const client = this.o.lastfm
    if (!client) return
    this.lastfmRunning = true
    const key = this.o.lastfmKey().trim()
    let sinceBump = 0
    try {
      const todo = this.q.artistsNeedingLastfm.all(this.now())
      const local = new Map(this.q.artistNames.all().map((r) => [r.norm, r.id]))
      this.progress.lastfm = { done: 0, total: todo.length }
      this.o.onStatus()
      for (const ar of todo) {
        if (this.stopped || !this.lastfmOn() || this.o.lastfmKey().trim() !== key) break
        let status: 'found' | 'none' | 'error' = 'none'
        try {
          const similar = await client.similarArtists(ar.name)
          const tags = await client.topTags(ar.name)
          const links: [number, number][] = []
          for (const s of similar) {
            const id = local.get(normalize(s.name))
            if (id != null && id !== ar.id && s.match >= MIN_MATCH) links.push([id, s.match])
          }
          const keep = tags.filter((t) => t.count >= MIN_TAG_COUNT && !TAG_STOPLIST.has(t.name)).slice(0, MAX_TAGS)
          this.saveArtist(ar.id, links, keep)
          if (links.length || keep.length) status = 'found'
        } catch (e) {
          if (e instanceof LastfmKeyError) {
            this.badKey = key
            this.note('lastfm: the key was turned down')
            break
          }
          if (e instanceof OfflineError || this.retryLater(e)) break
          status = 'error'
        }
        this.q.mark.run('lastfm-artist', ar.id, status, this.now())
        this.progress.lastfm.done++
        if (status === 'found' && ++sinceBump >= BATCH) {
          this.q.bump.run()
          sinceBump = 0
        }
        this.o.onStatus()
        // other work in main gets a turn between artists
        await sleep(0)
      }
    } catch (e) {
      this.note(`lastfm: stopped: ${e instanceof Error ? e.message : String(e)}`)
      console.warn('[online] Last.fm lookups stopped', e)
    } finally {
      if (sinceBump) this.q.bump.run()
      this.lastfmRunning = false
      this.o.onStatus()
    }
  }
}
