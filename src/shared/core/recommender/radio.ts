import type { Rng } from '../shuffle'
import type { Neighbor, SimilarityModel } from './similarity'

/**
 * What the recommender knows about the listener, shared by radio, smart shuffle and the mixes.
 * `eligible` excludes hidden songs, blocked artists and anything missing or unplayable.
 */
export interface TasteContext {
  model: SimilarityModel
  /** decayed affinity (21-day half-life); absent = 0 */
  affinity: ReadonlyMap<number, number>
  /** counted plays, all time */
  playCount: ReadonlyMap<number, number>
  eligible(id: number): boolean
}

export interface RecPick {
  id: number
  score: number
  /** the song this one was found from ("because you listened to …") */
  reason: number | null
  /** never played before */
  novel: boolean
}

export interface RadioOptions {
  count: number
  /** never pick these (the queue, songs this radio already played) */
  exclude?: ReadonlySet<number>
  /** recently played: picked less often */
  recent?: ReadonlySet<number>
  rng: Rng
  /** share of picks that go to never-played songs when there are any (default 0.15) */
  epsilon?: number
}

const NEIGHBORS = 80

/** Taste factor: songs the listener skips get rarer, favourites a little more frequent. */
export function tasteWeight(affinity: number): number {
  if (!Number.isFinite(affinity)) return 0
  return affinity < 0 ? Math.max(0.2, 1 + affinity / 3) : 1 + 0.1 * Math.min(affinity, 5)
}

function weightedPick<T>(items: readonly T[], weights: readonly number[], rng: Rng): number {
  let total = 0
  for (const w of weights) total += w
  if (!(total > 0)) return items.length ? 0 : -1
  let r = rng() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return i
  }
  return items.length - 1
}

export class NeighborCache {
  private cache = new Map<number, Neighbor[]>()
  constructor(private ctx: TasteContext) {}
  get(id: number): Neighbor[] {
    let n = this.cache.get(id)
    if (!n) {
      n = this.ctx.model.neighbors(id, NEIGHBORS, undefined, this.ctx.eligible)
      this.cache.set(id, n)
    }
    return n
  }
}

/**
 * Radio (ARCHITECTURE §5.7): from the seeds, repeatedly take the neighbours of the last 2 songs and sample
 * with weights score² × freshness × artist cooldown × taste; ε of the picks explore never-played songs.
 * Every candidate is also scored against the seeds (score = 0.4 × link to the last songs + 0.6 × link to
 * the seeds) and only candidates within half of the best score are sampled, so one unlikely pick cannot
 * carry the station off to another genre (D153).
 */
export function radio(ctx: TasteContext, seeds: readonly number[], opts: RadioOptions, cache = new NeighborCache(ctx)): RecPick[] {
  const used = new Set<number>(opts.exclude ?? [])
  for (const s of seeds) used.add(s)
  const epsilon = opts.epsilon ?? 0.15
  const picks: RecPick[] = []
  let history = seeds.slice(-2)
  const artistsOf = (id: number): readonly number[] => ctx.model.byId.get(id)?.artistIds ?? []

  const seedLink = new Map<number, { score: number; seed: number }>()
  const toSeeds = (id: number): { score: number; seed: number } => {
    let v = seedLink.get(id)
    if (!v) {
      v = { score: 0, seed: seeds[0] }
      for (const s of seeds) {
        const n = ctx.model.score(s, id)
        if (n && n.score > v.score) v = { score: n.score, seed: s }
      }
      seedLink.set(id, v)
    }
    return v
  }

  while (picks.length < opts.count) {
    const local = new Map<number, { score: number; from: number }>()
    for (const h of history) {
      if (seeds.includes(h)) continue
      for (const n of cache.get(h)) {
        if (used.has(n.id)) continue
        const cur = local.get(n.id)
        if (!cur || n.score > cur.score) local.set(n.id, { score: n.score, from: h })
      }
    }
    for (const s of seeds) for (const n of cache.get(s)) if (!used.has(n.id) && !local.has(n.id)) local.set(n.id, { score: 0, from: s })
    if (!local.size) break
    const scored = [...local].map(([id, l]) => {
      const seed = toSeeds(id)
      // with only the seeds as history the station is all anchor
      const score = picks.length ? 0.4 * l.score + 0.6 * seed.score : seed.score
      return [id, { score, reason: l.score * 0.4 >= seed.score * 0.6 ? l.from : seed.seed }] as const
    })
    const best = scored.reduce((m, [, c]) => Math.max(m, c.score), 0)
    if (!(best > 0)) break
    const pool = scored.filter(([, c]) => c.score >= best * 0.5)

    let candidates = pool
    if (opts.rng() < epsilon) {
      const novel = pool.filter(([id]) => (ctx.playCount.get(id) ?? 0) === 0)
      if (novel.length) candidates = novel
    }
    const recentArtists = new Set(picks.slice(-3).flatMap((p) => artistsOf(p.id)))
    if (!picks.length) for (const s of seeds.slice(-1)) for (const a of artistsOf(s)) recentArtists.add(a)
    const weights = candidates.map(([id, c]) => {
      const fresh = opts.recent?.has(id) ? 0.25 : 1
      const cooldown = artistsOf(id).some((a) => recentArtists.has(a)) ? 0.15 : 1
      return c.score * c.score * fresh * cooldown * tasteWeight(ctx.affinity.get(id) ?? 0)
    })
    const i = weightedPick(candidates, weights, opts.rng)
    if (i < 0) break
    const [id, c] = candidates[i]
    picks.push({ id, score: c.score, reason: c.reason, novel: (ctx.playCount.get(id) ?? 0) === 0 })
    used.add(id)
    history = [...history.slice(-1), id]
  }
  return picks
}

/**
 * Songs that fit a set (Smart Shuffle for an album or playlist): neighbours of up to 12 of its songs,
 * scored by the best link plus a little for every further member that links to it; sampled with an artist
 * cooldown so suggestions vary.
 */
export function recommendForSet(
  ctx: TasteContext,
  setIds: readonly number[],
  opts: { count: number; exclude?: ReadonlySet<number>; rng: Rng },
  cache = new NeighborCache(ctx)
): RecPick[] {
  const members = new Set(setIds)
  const seeds = [...setIds]
    .filter((id) => ctx.model.byId.has(id))
    .map((id) => ({ id, w: (ctx.affinity.get(id) ?? 0) + opts.rng() }))
    .sort((a, b) => b.w - a.w)
    .slice(0, 12)
    .map((s) => s.id)
  const pool = new Map<number, { best: number; hits: number; reason: number }>()
  for (const s of seeds) {
    for (const n of cache.get(s)) {
      if (members.has(n.id) || opts.exclude?.has(n.id)) continue
      const cur = pool.get(n.id)
      if (!cur) pool.set(n.id, { best: n.score, hits: 1, reason: s })
      else {
        cur.hits++
        if (n.score > cur.best) {
          cur.best = n.score
          cur.reason = s
        }
      }
    }
  }
  const candidates = [...pool].map(([id, p]) => ({ id, score: p.best + 0.05 * Math.min(p.hits - 1, 4), reason: p.reason }))
  const artistsOf = (id: number): readonly number[] => ctx.model.byId.get(id)?.artistIds ?? []
  const picks: RecPick[] = []
  while (picks.length < opts.count && candidates.length) {
    const lastArtists = new Set(picks.slice(-2).flatMap((p) => artistsOf(p.id)))
    const weights = candidates.map((c) => c.score * c.score * (artistsOf(c.id).some((a) => lastArtists.has(a)) ? 0.2 : 1) * tasteWeight(ctx.affinity.get(c.id) ?? 0))
    const i = weightedPick(candidates, weights, opts.rng)
    if (i < 0) break
    const c = candidates.splice(i, 1)[0]
    picks.push({ id: c.id, score: c.score, reason: c.reason, novel: (ctx.playCount.get(c.id) ?? 0) === 0 })
  }
  return picks
}
