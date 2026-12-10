import { describe, expect, it } from 'vitest'
import { VECTOR_LENGTH } from '../audioFeatures'
import { mulberry32 } from '../shuffle'
import { buildCoOccurrence, sessionSequences } from './cooccurrence'
import { bestKMeans, kmeans, silhouette } from './kmeans'
import { arrangeWithCooldown, buildMixes, COLD_START_PLAYS, type MixInputs } from './mixes'
import { radio, recommendForSet, type TasteContext } from './radio'
import { SimilarityModel, type RecTrack } from './similarity'

/* ───────── a synthetic library: 6 genres × 5 artists × 10 songs ───────── */

const GENRES = 6
const ARTISTS_PER_GENRE = 5
const SONGS = 10
const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 10, 12)

function library(): { tracks: RecTrack[]; features: Map<number, Float32Array>; genreOf: (id: number) => number } {
  const rng = mulberry32(3)
  const tracks: RecTrack[] = []
  const features = new Map<number, Float32Array>()
  let id = 1
  for (let g = 0; g < GENRES; g++) {
    for (let a = 0; a < ARTISTS_PER_GENRE; a++) {
      const artist = 100 + g * ARTISTS_PER_GENRE + a
      for (let s = 0; s < SONGS; s++) {
        tracks.push({ id, artistIds: [artist], albumArtistId: artist, albumId: 1000 + artist * 2 + (s < 5 ? 0 : 1), genreIds: [g + 1], year: 1970 + g * 10 + (s % 10) })
        // each genre has its own sound, with a little noise
        const v = new Float32Array(VECTOR_LENGTH)
        for (let i = 0; i < VECTOR_LENGTH; i++) v[i] = Math.sin(g * 1.7 + i * 0.9) * 3 + (rng() - 0.5) * 0.6
        features.set(id, v)
        id++
      }
    }
  }
  return { tracks, features, genreOf: (tid) => Math.floor((tid - 1) / (ARTISTS_PER_GENRE * SONGS)) }
}

describe('co-occurrence', () => {
  it('scores songs played close together, symmetric, NPMI in [0, 1]', () => {
    const sessions = [
      [1, 2, 3, 9],
      [1, 2, 4],
      [2, 1, 5],
      [6, 7, 8]
    ]
    const co = buildCoOccurrence(sessions)
    expect(co.get(1, 2)).toBeGreaterThan(0)
    expect(co.get(1, 2)).toBe(co.get(2, 1))
    expect(co.get(1, 2)).toBeLessThanOrEqual(1)
    // seen together once only → below the minimum co-count
    expect(co.get(1, 3)).toBe(0)
    expect(co.get(6, 7)).toBe(0)
    expect(co.has(6)).toBe(true)
    expect(co.has(42)).toBe(false)
    expect(co.neighbors(1).has(2)).toBe(true)
  })

  it('weights nearer pairs more and ignores pairs farther than 3 apart', () => {
    const near = buildCoOccurrence([[1, 2, 10, 11], [1, 2, 12, 13], [20, 1, 30, 2], [21, 1, 31, 2]], { minCount: 2 })
    expect(near.get(1, 2)).toBeGreaterThan(0)
    const far = buildCoOccurrence([[1, 50, 51, 52, 2], [1, 60, 61, 62, 2]])
    expect(far.get(1, 2)).toBe(0)
  })

  it('splits the play log into sessions and drops skips', () => {
    const seqs = sessionSequences([
      { trackId: 1, sessionId: 1, at: 0, positive: true },
      { trackId: 2, sessionId: 1, at: 60_000, positive: false },
      { trackId: 3, sessionId: 1, at: 120_000, positive: true },
      { trackId: 4, sessionId: 1, at: 120_000 + 31 * 60_000, positive: true },
      { trackId: 5, sessionId: 1, at: 120_000 + 32 * 60_000, positive: true },
      { trackId: 6, sessionId: 2, at: 120_000 + 33 * 60_000, positive: true }
    ])
    expect(seqs).toEqual([
      [1, 3],
      [4, 5]
    ])
  })
})

describe('similarity', () => {
  const { tracks, features } = library()

  it('ranks same artist > same genre > unrelated (metadata only)', () => {
    const m = new SimilarityModel({ tracks })
    const sameArtist = m.score(1, 2)!.score
    const sameGenre = m.score(1, 11)!.score
    const unrelated = m.score(1, 251)!.score
    expect(sameArtist).toBeGreaterThan(sameGenre)
    expect(sameGenre).toBeGreaterThan(unrelated)
    expect(m.score(1, 1)).toBeNull()
    expect(m.score(1, 99999)).toBeNull()
  })

  it('adds sound when both songs were analysed and renormalises over what is known', () => {
    const m = new SimilarityModel({ tracks, features })
    const a = m.score(1, 11)!
    expect(a.parts.audio).toBeGreaterThan(0.8)
    expect(a.parts.co).toBeUndefined()
    expect(m.score(1, 251)!.parts.audio).toBeLessThan(0.5)
    const partial = new Map(features)
    partial.delete(11)
    const b = new SimilarityModel({ tracks, features: partial }).score(1, 11)!
    expect(b.parts.audio).toBeUndefined()
    expect(b.score).toBeCloseTo(b.parts.meta, 6)
  })

  it('uses co-listening only when both songs have listening data', () => {
    const co = buildCoOccurrence([[1, 251], [1, 251], [251, 1], [3, 4], [3, 4]])
    const m = new SimilarityModel({ tracks, co })
    const linked = m.score(1, 251)!
    expect(linked.parts.co).toBeGreaterThan(0)
    expect(linked.score).toBeGreaterThan(new SimilarityModel({ tracks }).score(1, 251)!.score)
    expect(m.score(1, 3)!.parts.co).toBe(0) // both listened to, never together
    expect(m.score(1, 2)!.parts.co).toBeUndefined() // 2 never played
  })

  it('counts shared Last.fm tags as online similarity, below Last.fm calling the artists similar', () => {
    // track 1: artist 100; track 251: artist 125; track 2: artist 100
    const artistTags = new Map([
      [100, ['synthpop', 'electronic']],
      [125, ['electronic', 'ambient']]
    ])
    const m = new SimilarityModel({ tracks, artistTags })
    const tagged = m.score(1, 251)!
    expect(tagged.parts.online).toBeCloseTo(0.6 / 3)
    expect(tagged.score).toBeGreaterThan(new SimilarityModel({ tracks }).score(1, 251)!.score)
    expect(m.score(1, 11)!.parts.online).toBeUndefined() // artist 101 has no tags
    const artistSimilar = new Map([
      [100, new Map([[125, 0.9]])],
      [125, new Map([[100, 0.9]])]
    ])
    expect(new SimilarityModel({ tracks, artistTags, artistSimilar }).score(1, 251)!.parts.online).toBeCloseTo(0.9)
  })

  it('returns the top neighbours in order, honouring the filter', () => {
    const m = new SimilarityModel({ tracks, features })
    const n = m.neighbors(1, 12, undefined, (id) => id !== 2)
    expect(n).toHaveLength(12)
    expect(n.map((x) => x.id)).not.toContain(2)
    for (let i = 1; i < n.length; i++) expect(n[i - 1].score).toBeGreaterThanOrEqual(n[i].score)
    expect(n.slice(0, 8).every((x) => x.id <= 10)).toBe(true) // same artist first
  })
})

describe('k-means', () => {
  const rng = mulberry32(11)
  const blob = (cx: number, cy: number, n: number): number[][] => Array.from({ length: n }, () => [cx + (rng() - 0.5), cy + (rng() - 0.5)])
  const points = [...blob(0, 0, 20), ...blob(10, 0, 20), ...blob(0, 10, 20)]

  it('separates well-separated blobs', () => {
    const r = kmeans(points, 3, mulberry32(5))
    for (let b = 0; b < 3; b++) {
      const labels = new Set(Array.from(r.labels.slice(b * 20, b * 20 + 20)))
      expect(labels.size).toBe(1)
    }
    expect(new Set(Array.from(r.labels)).size).toBe(3)
  })

  it('picks k by silhouette and is deterministic for a seed', () => {
    const best = bestKMeans(points, mulberry32(9), 2, 6)
    expect(best.k).toBe(3)
    expect(best.silhouette).toBeGreaterThan(0.8)
    expect(Array.from(bestKMeans(points, mulberry32(9)).labels)).toEqual(Array.from(best.labels))
    expect(silhouette(points, new Int32Array(60), 1)).toBe(0)
  })

  it('copes with duplicates and tiny inputs', () => {
    const same = Array.from({ length: 10 }, () => [1, 1])
    expect(kmeans(same, 3, mulberry32(1)).labels).toHaveLength(10)
    expect(bestKMeans([[0, 0]], mulberry32(1)).k).toBe(1)
    expect(kmeans([], 3, mulberry32(1)).k).toBe(0)
  })
})

/* ───────── listening history: genres 0–2 are the favourites ───────── */

function taste(opts: { history?: boolean; hidden?: Set<number>; blockedArtists?: Set<number> } = {}): MixInputs {
  const { tracks, features } = library()
  const rng = mulberry32(21)
  const affinity = new Map<number, number>()
  const allTime = new Map<number, number>()
  const playCount = new Map<number, number>()
  const recentCount = new Map<number, number>()
  const lastPlayed = new Map<number, number>()
  const sessions: number[][] = []
  let counted = 0
  if (opts.history !== false) {
    for (let s = 0; s < 60; s++) {
      const g = s % 3
      const seq: number[] = []
      for (let i = 0; i < 8; i++) {
        // favourites: the first 6 songs of every artist in genres 0–2
        const artist = Math.floor(rng() * ARTISTS_PER_GENRE)
        const id = 1 + g * 50 + artist * 10 + Math.floor(rng() * 6)
        seq.push(id)
        playCount.set(id, (playCount.get(id) ?? 0) + 1)
        recentCount.set(id, (recentCount.get(id) ?? 0) + (s >= 40 ? 1 : 0))
        lastPlayed.set(id, NOW - (60 - s) * DAY)
        affinity.set(id, (affinity.get(id) ?? 0) + 0.5)
        allTime.set(id, (allTime.get(id) ?? 0) + 0.5)
        counted++
      }
      sessions.push(seq)
    }
    // old favourites from genre 5, not played for 90+ days
    for (let id = 251; id <= 258; id++) {
      playCount.set(id, 6)
      allTime.set(id, 4)
      lastPlayed.set(id, NOW - 95 * DAY)
    }
  }
  const co = buildCoOccurrence(sessions)
  const model = new SimilarityModel({ tracks, features, co })
  const hidden = opts.hidden ?? new Set<number>()
  const blocked = opts.blockedArtists ?? new Set<number>()
  return {
    model,
    affinity,
    playCount,
    eligible: (id) => !hidden.has(id) && !(model.byId.get(id)?.artistIds ?? []).some((a) => blocked.has(a)),
    ids: tracks.map((t) => t.id),
    addedAt: new Map(tracks.map((t) => [t.id, t.id > 290 ? NOW - 3 * DAY : NOW - 400 * DAY])),
    allTimeAffinity: allTime,
    recentCount,
    lastPlayed,
    liked: new Set([1, 51]),
    countedPlays: counted,
    now: NOW,
    day: 20_000,
    rng: mulberry32(77)
  }
}

describe('radio', () => {
  it('never repeats, never picks excluded, hidden or seed songs, and fills the count', () => {
    const hidden = new Set([3, 4])
    const ctx = taste({ hidden })
    const exclude = new Set([5, 6, 7])
    const picks = radio(ctx, [1], { count: 40, exclude, rng: mulberry32(1) })
    const ids = picks.map((p) => p.id)
    expect(ids).toHaveLength(40)
    expect(new Set(ids).size).toBe(40)
    for (const id of ids) {
      expect(exclude.has(id) || hidden.has(id) || id === 1).toBe(false)
    }
    expect(picks.every((p) => p.reason != null && p.score > 0)).toBe(true)
  })

  it('stays close to the seed: most picks share its genre', () => {
    const ctx = taste()
    const ids = radio(ctx, [101], { count: 30, rng: mulberry32(2) }).map((p) => p.id)
    const sameGenre = ids.filter((id) => id >= 101 && id <= 150).length
    expect(sameGenre / ids.length).toBeGreaterThan(0.7)
  })

  it('spreads artists: back-to-back picks by one artist are rare', () => {
    const ctx = taste()
    let repeats = 0
    let total = 0
    for (let run = 0; run < 10; run++) {
      const ids = radio(ctx, [1], { count: 30, rng: mulberry32(100 + run) }).map((p) => p.id)
      for (let i = 1; i < ids.length; i++) {
        total++
        if (ctx.model.byId.get(ids[i])!.artistIds[0] === ctx.model.byId.get(ids[i - 1])!.artistIds[0]) repeats++
      }
    }
    expect(repeats / total).toBeLessThan(0.2)
  })

  it('explores never-played songs about ε of the time and respects blocked artists', () => {
    const ctx = taste({ blockedArtists: new Set([101]) })
    const picks = radio(ctx, [1], { count: 40, rng: mulberry32(9), epsilon: 0.5 })
    expect(picks.some((p) => p.novel)).toBe(true)
    expect(picks.every((p) => ctx.model.byId.get(p.id)!.artistIds[0] !== 101)).toBe(true)
  })

  it('smart shuffle suggestions fit the set but are never in it', () => {
    const ctx = taste()
    const album = Array.from({ length: 10 }, (_, i) => 151 + i) // an artist of genre 3
    const picks = recommendForSet(ctx, album, { count: 8, rng: mulberry32(4), exclude: new Set([161]) })
    expect(picks).toHaveLength(8)
    expect(picks.every((p) => !album.includes(p.id) && p.id !== 161)).toBe(true)
    expect(picks.filter((p) => p.id >= 151 && p.id <= 200).length).toBeGreaterThanOrEqual(6)
  })
})

describe('mixes', () => {
  it('builds Daily Mixes from clusters of favourites: distinct, ~50 songs, no duplicates', () => {
    const inp = taste()
    const mixes = buildMixes(inp)
    const daily = mixes.filter((m) => m.kind === 'daily')
    expect(daily.length).toBeGreaterThanOrEqual(2)
    expect(daily.length).toBeLessThanOrEqual(6)
    for (const m of daily) {
      expect(new Set(m.trackIds).size).toBe(m.trackIds.length)
      expect(m.trackIds.length).toBeGreaterThanOrEqual(20)
      expect(m.trackIds.length).toBeLessThanOrEqual(50)
      expect(m.coldStart).toBe(false)
      expect(m.because.length).toBeGreaterThan(0)
      // the first songs are favourites
      expect(m.trackIds.slice(0, 3).every((id) => (inp.affinity.get(id) ?? 0) > 0)).toBe(true)
      // the familiar share is around 60 %
      const familiar = m.trackIds.filter((id) => (inp.affinity.get(id) ?? 0) > 0).length
      expect(familiar / m.trackIds.length).toBeGreaterThan(0.3)
      expect(familiar / m.trackIds.length).toBeLessThan(0.95)
    }
    // the favourite genres each lead a mix of their own
    const leadGenre = daily.map((m) => Math.floor((m.trackIds[0] - 1) / 50))
    expect(new Set(leadGenre.slice(0, 3)).size).toBeGreaterThanOrEqual(2)
  })

  it('On Repeat, Repeat Rewind, Discover, Time capsule and Recently added follow their rules', () => {
    const inp = taste()
    const mixes = new Map(buildMixes(inp).map((m) => [m.key, m]))
    const onRepeat = mixes.get('on-repeat')!
    expect(onRepeat.trackIds.every((id) => (inp.recentCount.get(id) ?? 0) >= 2)).toBe(true)
    for (let i = 1; i < onRepeat.trackIds.length; i++) {
      expect(inp.recentCount.get(onRepeat.trackIds[i - 1])!).toBeGreaterThanOrEqual(inp.recentCount.get(onRepeat.trackIds[i])!)
    }
    const rewind = mixes.get('repeat-rewind')!
    expect(new Set(rewind.trackIds)).toEqual(new Set([251, 252, 253, 254, 255, 256, 257, 258]))
    const discover = mixes.get('discover')!
    expect(discover.trackIds.length).toBeGreaterThanOrEqual(10)
    expect(discover.trackIds.every((id) => (inp.playCount.get(id) ?? 0) <= 1 && !inp.liked.has(id))).toBe(true)
    expect(discover.because.length).toBeGreaterThan(0)
    const capsule = mixes.get('time-capsule')!
    expect(capsule.decade).toBeDefined()
    expect(capsule.trackIds.every((id) => Math.floor(inp.model.byId.get(id)!.year! / 10) * 10 === capsule.decade)).toBe(true)
    const recent = mixes.get('recently-added')!
    expect(recent.trackIds.every((id) => id > 290)).toBe(true)
    expect(recent.trackIds[0]).toBe(300)
  })

  it('rotates the time capsule by day and keeps hidden songs out of every mix', () => {
    const hidden = new Set([1, 2, 3, 11, 12, 13])
    const a = buildMixes({ ...taste({ hidden }), day: 1 })
    const b = buildMixes({ ...taste({ hidden }), day: 2 })
    const decade = (ms: ReturnType<typeof buildMixes>): number | undefined => ms.find((m) => m.kind === 'timeCapsule')?.decade
    expect(decade(a)).not.toBe(decade(b))
    for (const m of [...a, ...b]) for (const id of m.trackIds) expect(hidden.has(id)).toBe(false)
  })

  it('is stable for a seed', () => {
    const one = buildMixes(taste()).map((m) => m.trackIds.join())
    const two = buildMixes(taste()).map((m) => m.trackIds.join())
    expect(one).toEqual(two)
  })

  it('cold start: mixes from the library alone, flagged', () => {
    const inp = taste({ history: false })
    expect(inp.countedPlays).toBeLessThan(COLD_START_PLAYS)
    const mixes = buildMixes(inp)
    const daily = mixes.filter((m) => m.kind === 'daily')
    expect(daily.length).toBeGreaterThanOrEqual(2)
    expect(daily.every((m) => m.coldStart && m.because.length === 0)).toBe(true)
    expect(mixes.some((m) => m.kind === 'onRepeat' || m.kind === 'repeatRewind')).toBe(false)
  })

  it('arranges with an artist cooldown when it can', () => {
    const artistOf = (id: number): number[] => [Math.floor(id / 10)]
    const ids = [10, 11, 12, 20, 21, 22, 30, 31, 32]
    const out = arrangeWithCooldown(ids, artistOf, 2)
    for (let i = 1; i < out.length; i++) expect(artistOf(out[i])[0]).not.toBe(artistOf(out[i - 1])[0])
    expect([...out].sort()).toEqual([...ids].sort())
  })
})

// keep the TasteContext type in use for readers of this file
export type { TasteContext }
