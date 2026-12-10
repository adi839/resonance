import { FEATURE_VERSION } from '@shared/core/audioFeatures'
import { localDay, localMidnight } from '@shared/core/localTime'
import { trackAffinity, type AffinityEvent } from '@shared/core/recommender/affinity'
import { buildCoOccurrence, sessionSequences, type CoOccurrence } from '@shared/core/recommender/cooccurrence'
import { buildMixes, COLD_START_PLAYS, type MixKind, type MixPlan } from '@shared/core/recommender/mixes'
import { NeighborCache, radio, recommendForSet, type TasteContext } from '@shared/core/recommender/radio'
import { SimilarityModel, type RecTrack } from '@shared/core/recommender/similarity'
import { mulberry32 } from '@shared/core/shuffle'
import type { Outcome } from '@shared/core/playClassifier'
import type { MixDetail, MixSummary, RadioResult, RadioSeed, RecItem } from '@shared/types'
import type { DB } from '../db/connection'

const DAY = 86_400_000
const MIX_KEYS: Record<Exclude<MixKind, 'daily'>, string> = {
  onRepeat: 'on-repeat',
  repeatRewind: 'repeat-rewind',
  discover: 'discover',
  timeCapsule: 'time-capsule',
  recentlyAdded: 'recently-added'
}
export const mixKey = (kind: MixKind, slot: number): string => (kind === 'daily' ? `daily-${slot}` : MIX_KEYS[kind])
const ORDER: MixKind[] = ['daily', 'discover', 'onRepeat', 'repeatRewind', 'timeCapsule', 'recentlyAdded']

interface Library {
  sig: string
  tracks: RecTrack[]
  addedAt: Map<number, number>
  features: Map<number, Float32Array>
}

interface History {
  sig: string
  affinity: Map<number, number>
  allTime: Map<number, number>
  playCount: Map<number, number>
  recentCount: Map<number, number>
  lastPlayed: Map<number, number>
  /** the last 50 songs played, for freshness */
  recent: Set<number>
  countedPlays: number
  co: CoOccurrence
  liked: Set<number>
}

interface Feedback {
  hidden: Set<number>
  blockedArtists: Set<number>
}

interface MixRow {
  id: number
  kind: MixKind
  slot: number
  explanation: string | null
  basis: string | null
  cold: number
  generatedAt: number
  validUntil: number
}

interface Basis {
  day: number
  lib: string
  cold: boolean
}

/**
 * The recommender (ARCHITECTURE §5.7), run in the analytics worker: loads the library, audio features and
 * play log into the pure core modules, keeps them while their signatures hold, and stores the day's mixes
 * in `mixes` / `mix_tracks` (stable until local midnight, or until the library or cold-start state changes).
 */
export class RecommenderService {
  private lib: Library | null = null
  private hist: History | null = null
  private model: { lib: Library; hist: History; ext: string; sim: SimilarityModel; cache: NeighborCache | null } | null = null
  private readonly q

  constructor(
    private db: DB,
    private now: () => number = Date.now
  ) {
    this.q = {
      libSig: db.prepare<[], { n: number; u: number | null; a: number | null }>(
        'SELECT COUNT(*) AS n, MAX(updated_at) AS u, MAX(added_at) AS a FROM tracks WHERE missing = 0 AND playable = 1'
      ),
      featSig: db.prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM audio_features WHERE version = ? AND error IS NULL'),
      histSig: db.prepare<[], { id: number | null; n: number }>('SELECT MAX(id) AS id, COUNT(*) AS n FROM play_events'),
      likedSig: db.prepare<[], { n: number; t: number }>('SELECT COUNT(*) AS n, TOTAL(liked_at) AS t FROM track_feedback WHERE liked_at IS NOT NULL'),
      tracks: db.prepare<[], { id: number; albumId: number | null; year: number | null; addedAt: number; albumArtistId: number | null }>(
        `SELECT t.id, t.album_id AS albumId, COALESCE(t.year, a.year) AS year, t.added_at AS addedAt, a.album_artist_id AS albumArtistId
         FROM tracks t LEFT JOIN albums a ON a.id = t.album_id WHERE t.missing = 0 AND t.playable = 1`
      ),
      artists: db.prepare<[], { t: number; a: number }>(
        "SELECT track_id AS t, artist_id AS a FROM track_artists ORDER BY track_id, role = 'featured', position"
      ),
      genres: db.prepare<[], { t: number; g: number }>('SELECT track_id AS t, genre_id AS g FROM track_genres'),
      features: db.prepare<[number], { id: number; vector: Buffer }>(
        'SELECT track_id AS id, vector FROM audio_features WHERE version = ? AND error IS NULL AND vector IS NOT NULL'
      ),
      events: db.prepare<[], { trackId: number; sessionId: number; at: number; counted: number; outcome: Outcome; earlySkip: number; pct: number }>(
        `SELECT track_id AS trackId, session_id AS sessionId, started_at AS at, counted, outcome, early_skip AS earlySkip, pct_listened AS pct
         FROM play_events ORDER BY started_at, id`
      ),
      liked: db.prepare<[], { id: number }>('SELECT track_id AS id FROM track_feedback WHERE liked_at IS NOT NULL'),
      hidden: db.prepare<[], { id: number }>('SELECT track_id AS id FROM track_feedback WHERE hidden_at IS NOT NULL OR not_interested_at IS NOT NULL'),
      blocked: db.prepare<[], { id: number }>('SELECT artist_id AS id FROM artist_feedback WHERE not_interested_at IS NOT NULL'),
      similarArtists: db.prepare<[], { a: number; b: number; m: number }>("SELECT from_id AS a, to_id AS b, match AS m FROM external_similar WHERE kind = 'artist'"),
      artistTags: db.prepare<[], { a: number; tag: string }>("SELECT entity_id AS a, tag FROM external_tags WHERE kind = 'artist' ORDER BY entity_id, weight DESC"),
      // moved by the online lookups (services/enrichment.ts) whenever they stored a batch
      extSig: db.prepare<[], { v: string }>("SELECT value_json AS v FROM kv WHERE key = 'external.version'"),
      mixes: db.prepare<[], MixRow>(
        `SELECT id, kind, slot, explanation_json AS explanation, seed_json AS basis, cold_start AS cold, generated_at AS generatedAt, valid_until AS validUntil
         FROM mixes ORDER BY id`
      ),
      mixTracks: db.prepare<[number], { trackId: number; novel: number; reason: number | null }>(
        `SELECT mt.track_id AS trackId, mt.novel, mt.reason_track_id AS reason FROM mix_tracks mt
         JOIN tracks t ON t.id = mt.track_id AND t.missing = 0 AND t.playable = 1
         WHERE mt.mix_id = ? ORDER BY mt.position`
      ),
      albumOf: db.prepare<[number], { albumId: number | null }>('SELECT album_id AS albumId FROM tracks WHERE id = ?'),
      artistTracks: db.prepare<[number], { id: number }>(
        `SELECT DISTINCT ta.track_id AS id FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
         WHERE ta.artist_id = ? AND t.missing = 0 AND t.playable = 1`
      ),
      albumTracks: db.prepare<[number], { id: number }>(
        'SELECT id FROM tracks WHERE album_id = ? AND missing = 0 AND playable = 1 ORDER BY disc_no, track_no, id'
      )
    }
  }

  /* ───────── data ───────── */

  private library(): Library {
    const s = this.q.libSig.get()!
    const f = this.q.featSig.get(FEATURE_VERSION)!.n
    // rebuild for every song while the library is small, then in steps of 50 as analysis fills in
    const fSig = f < 200 ? f : Math.floor(f / 50) * 50
    const sig = `${s.n}:${s.u}:${s.a}:${fSig}`
    if (this.lib?.sig === sig) return this.lib
    const byId = new Map<number, RecTrack & { artistIds: number[]; genreIds: number[] }>()
    const addedAt = new Map<number, number>()
    for (const r of this.q.tracks.all()) {
      byId.set(r.id, { id: r.id, artistIds: [], albumArtistId: r.albumArtistId, albumId: r.albumId, genreIds: [], year: r.year })
      addedAt.set(r.id, r.addedAt)
    }
    for (const r of this.q.artists.all()) {
      const t = byId.get(r.t)
      if (t && !t.artistIds.includes(r.a)) t.artistIds.push(r.a)
    }
    for (const r of this.q.genres.all()) byId.get(r.t)?.genreIds.push(r.g)
    const features = new Map<number, Float32Array>()
    for (const r of this.q.features.all(FEATURE_VERSION)) {
      if (!byId.has(r.id)) continue
      // copy: a Buffer from SQLite need not be 4-byte aligned
      features.set(r.id, new Float32Array(new Uint8Array(r.vector).buffer))
    }
    this.lib = { sig, tracks: [...byId.values()], addedAt, features }
    return this.lib
  }

  private history(): History {
    const h = this.q.histSig.get()!
    const l = this.q.likedSig.get()!
    const now = this.now()
    // decay moves with time too: rebuild at least once an hour
    const sig = `${h.id}:${h.n}:${l.n}:${l.t}:${Math.floor(now / 3_600_000)}`
    if (this.hist?.sig === sig) return this.hist
    const liked = new Set(this.q.liked.all().map((r) => r.id))
    const rows = this.q.events.all()
    const events: AffinityEvent[] = rows.map((r) => ({ trackId: r.trackId, at: r.at, counted: !!r.counted, outcome: r.outcome, earlySkip: !!r.earlySkip, pct: r.pct }))
    const affinity = trackAffinity(events, now, { liked })
    const allTime = trackAffinity(events, now, { liked, halfLifeDays: Infinity })
    const playCount = new Map<number, number>()
    const recentCount = new Map<number, number>()
    const lastPlayed = new Map<number, number>()
    let countedPlays = 0
    for (const e of events) {
      lastPlayed.set(e.trackId, Math.max(lastPlayed.get(e.trackId) ?? 0, e.at))
      if (!e.counted) continue
      countedPlays++
      playCount.set(e.trackId, (playCount.get(e.trackId) ?? 0) + 1)
      if (now - e.at <= 30 * DAY) recentCount.set(e.trackId, (recentCount.get(e.trackId) ?? 0) + 1)
    }
    const recent = new Set<number>()
    for (let i = rows.length - 1; i >= 0 && recent.size < 50; i--) recent.add(rows[i].trackId)
    const co = buildCoOccurrence(
      sessionSequences(rows.map((r) => ({ trackId: r.trackId, sessionId: r.sessionId, at: r.at, positive: !!r.counted || r.outcome === 'completed' })))
    )
    this.hist = { sig, affinity, allTime, playCount, recentCount, lastPlayed, recent, countedPlays, co, liked }
    return this.hist
  }

  private feedback(): Feedback {
    return { hidden: new Set(this.q.hidden.all().map((r) => r.id)), blockedArtists: new Set(this.q.blocked.all().map((r) => r.id)) }
  }

  private context(): { ctx: TasteContext; lib: Library; hist: History; fb: Feedback; cache: NeighborCache } {
    const lib = this.library()
    const hist = this.history()
    const fb = this.feedback()
    const ext = this.q.extSig.get()?.v ?? '0'
    if (!this.model || this.model.lib !== lib || this.model.hist !== hist || this.model.ext !== ext) {
      const artistSimilar = new Map<number, Map<number, number>>()
      for (const r of this.q.similarArtists.all()) {
        for (const [a, b] of [
          [r.a, r.b],
          [r.b, r.a]
        ]) {
          let m = artistSimilar.get(a)
          if (!m) artistSimilar.set(a, (m = new Map()))
          m.set(b, Math.max(m.get(b) ?? 0, r.m))
        }
      }
      const artistTags = new Map<number, string[]>()
      for (const r of this.q.artistTags.all()) {
        let list = artistTags.get(r.a)
        if (!list) artistTags.set(r.a, (list = []))
        list.push(r.tag)
      }
      this.model = { lib, hist, ext, sim: new SimilarityModel({ tracks: lib.tracks, features: lib.features, co: hist.co, artistSimilar, artistTags }), cache: null }
    }
    const sim = this.model.sim
    const ctx: TasteContext = {
      model: sim,
      affinity: hist.affinity,
      playCount: hist.playCount,
      eligible: (id) => {
        if (fb.hidden.has(id)) return false
        const t = sim.byId.get(id)
        return !!t && !t.artistIds.some((a) => fb.blockedArtists.has(a))
      }
    }
    // neighbour lists depend on the filter too: one cache per feedback state
    const fbKey = `${[...fb.hidden].join()}|${[...fb.blockedArtists].join()}`
    if (!this.model.cache || this.cacheKey !== fbKey) {
      this.model.cache = new NeighborCache(ctx)
      this.cacheKey = fbKey
    }
    return { ctx, lib, hist, fb, cache: this.model.cache }
  }
  private cacheKey = ''

  /* ───────── mixes ───────── */

  private basis(lib: Library, hist: History, now: number): Basis {
    return { day: localDay(now), lib: lib.sig.split(':').slice(0, 3).join(':'), cold: hist.countedPlays < COLD_START_PLAYS }
  }

  /** Generate and store the day's mixes unless the stored ones still hold. */
  private ensureMixes(now: number): void {
    const lib = this.library()
    const hist = this.history()
    const want = this.basis(lib, hist, now)
    const stored = this.q.mixes.all()
    if (stored.length) {
      const b = JSON.parse(stored[0].basis ?? '{}') as Partial<Basis>
      if (stored[0].validUntil > now && b.day === want.day && b.lib === want.lib && b.cold === want.cold) return
    } else {
      const b = this.lastEmpty
      if (b && b.day === want.day && b.lib === want.lib && b.cold === want.cold) return
    }
    const { ctx } = this.context()
    const plans = buildMixes({
      ...ctx,
      ids: lib.tracks.map((t) => t.id),
      addedAt: lib.addedAt,
      allTimeAffinity: hist.allTime,
      recentCount: hist.recentCount,
      lastPlayed: hist.lastPlayed,
      liked: hist.liked,
      countedPlays: hist.countedPlays,
      now,
      day: want.day,
      rng: mulberry32((want.day * 2654435761) >>> 0)
    })
    this.store(plans, want, now)
    this.lastEmpty = plans.length ? null : want
  }
  private lastEmpty: Basis | null = null

  private store(plans: MixPlan[], basis: Basis, now: number): void {
    const validUntil = localMidnight(now, 1)
    const insMix = this.db.prepare(
      `INSERT INTO mixes (kind, slot, title, subtitle, explanation_json, seed_json, cold_start, generated_at, valid_until)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`
    )
    const insTrack = this.db.prepare('INSERT INTO mix_tracks (mix_id, position, track_id, novel, reason_track_id) VALUES (?, ?, ?, ?, ?)')
    const sorted = [...plans].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.slot - b.slot)
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM mix_tracks').run()
      this.db.prepare('DELETE FROM mixes').run()
      for (const p of sorted) {
        const explanation = JSON.stringify({ because: p.because, artistIds: p.artistIds, decade: p.decade ?? null })
        const r = insMix.run(p.kind, p.slot, p.key, explanation, JSON.stringify(basis), p.coldStart ? 1 : 0, now, validUntil)
        const novel = new Set(p.novel)
        p.trackIds.forEach((id, i) => insTrack.run(r.lastInsertRowid, i, id, novel.has(id) ? 1 : 0, p.reasons.get(id) ?? null))
      }
    })()
  }

  private summary(row: MixRow, fb: Feedback, artistOf: (id: number) => readonly number[]): MixDetail {
    const ex = JSON.parse(row.explanation ?? '{}') as { because?: number[]; artistIds?: number[]; decade?: number | null }
    const rows = this.q.mixTracks.all(row.id).filter((t) => !fb.hidden.has(t.trackId) && !artistOf(t.trackId).some((a) => fb.blockedArtists.has(a)))
    const trackIds = rows.map((t) => t.trackId)
    return {
      key: mixKey(row.kind, row.slot),
      kind: row.kind,
      slot: row.slot,
      trackCount: trackIds.length,
      coverTrackIds: this.coverTracks(trackIds),
      artistIds: ex.artistIds ?? [],
      because: ex.because ?? [],
      decade: ex.decade ?? null,
      coldStart: !!row.cold,
      generatedAt: row.generatedAt,
      trackIds,
      novel: rows.filter((t) => t.novel).map((t) => t.trackId),
      reasons: rows.filter((t) => t.reason != null).map((t) => [t.trackId, t.reason!] as [number, number])
    }
  }

  /** up to four songs from different albums, for a cover collage */
  private coverTracks(ids: readonly number[]): number[] {
    const seen = new Set<number>()
    const out: number[] = []
    for (const id of ids) {
      const album = this.q.albumOf.get(id)?.albumId ?? -id
      if (seen.has(album)) continue
      seen.add(album)
      out.push(id)
      if (out.length === 4) break
    }
    return out
  }

  home(now = this.now()): MixSummary[] {
    this.ensureMixes(now)
    const fb = this.feedback()
    const lib = this.library()
    const byId = new Map(lib.tracks.map((t) => [t.id, t]))
    const artistOf = (id: number): readonly number[] => byId.get(id)?.artistIds ?? []
    return this.q.mixes
      .all()
      .map((r) => {
        const { trackIds: _t, novel: _n, reasons: _r, ...s } = this.summary(r, fb, artistOf)
        return s
      })
      .filter((s) => s.trackCount >= 5)
  }

  mix(key: string, now = this.now()): MixDetail | null {
    this.ensureMixes(now)
    const row = this.q.mixes.all().find((r) => mixKey(r.kind, r.slot) === key)
    if (!row) return null
    const fb = this.feedback()
    const lib = this.library()
    const byId = new Map(lib.tracks.map((t) => [t.id, t]))
    return this.summary(row, fb, (id) => byId.get(id)?.artistIds ?? [])
  }

  /* ───────── radio, autoplay, smart shuffle, similar ───────── */

  radio(seed: RadioSeed, opts: { count: number; exclude: number[] }): RadioResult {
    const { ctx, hist, cache } = this.context()
    const rank = (ids: number[]): number[] =>
      ids
        .filter((id) => ctx.eligible(id))
        .sort((a, b) => (hist.affinity.get(b) ?? 0) - (hist.affinity.get(a) ?? 0) || (hist.playCount.get(b) ?? 0) - (hist.playCount.get(a) ?? 0) || a - b)
    let seeds: number[]
    let start: number[] = []
    if (seed.type === 'tracks') {
      seeds = seed.ids.filter((id) => ctx.model.byId.has(id)).slice(-3)
    } else if (seed.type === 'track') {
      seeds = ctx.model.byId.has(seed.id) ? [seed.id] : []
      start = seeds
    } else if (seed.type === 'artist') {
      seeds = rank(this.q.artistTracks.all(seed.id).map((r) => r.id)).slice(0, 3)
      start = seeds.slice(0, 1)
    } else {
      const tracks = this.q.albumTracks.all(seed.id).map((r) => r.id)
      seeds = rank(tracks).slice(0, 3)
      start = seeds.slice(0, 1)
    }
    if (!seeds.length) return { start: [], picks: [] }
    const exclude = new Set(opts.exclude)
    for (const id of start) exclude.add(id)
    const picks = radio(ctx, seeds, { count: opts.count, exclude, recent: hist.recent, rng: mulberry32((this.now() ^ (seeds[0] * 7919)) >>> 0) }, cache)
    return { start, picks: picks.map(toItem) }
  }

  smartShuffle(input: { trackIds: number[]; exclude: number[]; count: number }): RecItem[] {
    const { ctx, cache } = this.context()
    const picks = recommendForSet(ctx, input.trackIds, { count: input.count, exclude: new Set(input.exclude), rng: mulberry32(this.now() >>> 0) }, cache)
    return picks.map(toItem)
  }

  similar(trackId: number, limit: number): RecItem[] {
    const { ctx, hist, cache } = this.context()
    return cache
      .get(trackId)
      .slice(0, limit)
      .map((n) => ({ id: n.id, reason: trackId, novel: (hist.playCount.get(n.id) ?? 0) === 0 }))
      .filter((r) => ctx.eligible(r.id))
  }
}

function toItem(p: { id: number; reason: number | null; novel: boolean }): RecItem {
  return { id: p.id, reason: p.reason, novel: p.novel }
}
