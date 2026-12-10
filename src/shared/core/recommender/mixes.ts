import { fisherYates, type Rng } from '../shuffle'
import { bestKMeans } from './kmeans'
import { NeighborCache, type TasteContext } from './radio'

/**
 * The "Made for you" mixes (ARCHITECTURE §5.7, BRIEF E.3). Pure: the caller loads the listener's data,
 * passes a date-seeded RNG (stable for the day) and stores the result.
 */

export type MixKind = 'daily' | 'onRepeat' | 'repeatRewind' | 'discover' | 'timeCapsule' | 'recentlyAdded'

export interface MixPlan {
  key: string
  kind: MixKind
  slot: number
  trackIds: number[]
  /** songs never played before */
  novel: number[]
  /** song → the favourite it was found from */
  reasons: Map<number, number>
  /** "Because you listened to …" */
  because: number[]
  /** the mix's main artists (subtitle) */
  artistIds: number[]
  /** Time capsule: the decade, e.g. 1990 */
  decade?: number
  /** built from the library alone (fewer than COLD_START_PLAYS counted plays) */
  coldStart: boolean
}

export interface MixInputs extends TasteContext {
  /** every eligible-or-not song id in the library, newest first is not required */
  ids: readonly number[]
  addedAt: ReadonlyMap<number, number>
  /** affinity without decay (all-time taste) */
  allTimeAffinity: ReadonlyMap<number, number>
  /** counted plays in the last 30 days */
  recentCount: ReadonlyMap<number, number>
  lastPlayed: ReadonlyMap<number, number>
  liked: ReadonlySet<number>
  /** counted plays in the whole history */
  countedPlays: number
  now: number
  /** local day number (days since epoch): rotates the time capsule */
  day: number
  rng: Rng
}

export const COLD_START_PLAYS = 20
const DAY = 86_400_000
const DAILY_SIZE = 50
const DAILY_FAMILIAR = 0.6
const NOVEL_SHARE = 0.15
const ARTIST_COOLDOWN = 3

/** Place songs so that no artist repeats within `cooldown` places when it can be avoided. */
export function arrangeWithCooldown(ids: readonly number[], artistsOf: (id: number) => readonly number[], cooldown = ARTIST_COOLDOWN): number[] {
  const rest = [...ids]
  const out: number[] = []
  while (rest.length) {
    const recent = new Set(out.slice(-cooldown).flatMap(artistsOf))
    let idx = rest.findIndex((id) => !artistsOf(id).some((a) => recent.has(a)))
    if (idx < 0) idx = 0
    out.push(rest.splice(idx, 1)[0])
  }
  return out
}

function topArtists(ids: readonly number[], artistsOf: (id: number) => readonly number[], weight: (id: number) => number, n = 3): number[] {
  const score = new Map<number, number>()
  for (const id of ids) {
    const w = Math.max(0.1, weight(id))
    for (const a of artistsOf(id).slice(0, 1)) score.set(a, (score.get(a) ?? 0) + w)
  }
  return [...score].sort((x, y) => y[1] - x[1] || x[0] - y[0]).slice(0, n).map(([a]) => a)
}

export function buildMixes(inp: MixInputs): MixPlan[] {
  const { model } = inp
  const cold = inp.countedPlays < COLD_START_PLAYS
  const eligible = inp.ids.filter((id) => inp.eligible(id) && model.byId.has(id))
  const artistsOf = (id: number): readonly number[] => model.byId.get(id)?.artistIds ?? []
  const aff = (id: number): number => inp.affinity.get(id) ?? 0
  const plays = (id: number): number => inp.playCount.get(id) ?? 0
  const cache = new NeighborCache(inp)
  const mixes: MixPlan[] = []

  mixes.push(...dailyMixes(inp, eligible, cold, cache, artistsOf, aff, plays))

  // On Repeat: most played in the last 30 days
  const onRepeat = eligible
    .filter((id) => (inp.recentCount.get(id) ?? 0) >= 2)
    .sort((a, b) => (inp.recentCount.get(b) ?? 0) - (inp.recentCount.get(a) ?? 0) || aff(b) - aff(a) || a - b)
    .slice(0, 30)
  if (onRepeat.length >= 5) {
    mixes.push({ key: 'on-repeat', kind: 'onRepeat', slot: 0, trackIds: onRepeat, novel: [], reasons: new Map(), because: [], artistIds: topArtists(onRepeat, artistsOf, (id) => inp.recentCount.get(id) ?? 0), coldStart: false })
  }

  // Repeat Rewind: once loved, not played for more than 60 days
  const rewind = eligible
    .filter((id) => (inp.allTimeAffinity.get(id) ?? 0) > 0 && plays(id) >= 3 && inp.now - (inp.lastPlayed.get(id) ?? inp.now) > 60 * DAY)
    .sort((a, b) => (inp.allTimeAffinity.get(b) ?? 0) - (inp.allTimeAffinity.get(a) ?? 0) || a - b)
    .slice(0, 30)
  if (rewind.length >= 5) {
    mixes.push({ key: 'repeat-rewind', kind: 'repeatRewind', slot: 0, trackIds: arrangeWithCooldown(rewind, artistsOf), novel: [], reasons: new Map(), because: [], artistIds: topArtists(rewind, artistsOf, (id) => inp.allTimeAffinity.get(id) ?? 0), coldStart: false })
  }

  const discover = discoverMix(inp, eligible, cold, cache, artistsOf, aff, plays)
  if (discover) mixes.push(discover)

  const capsule = timeCapsule(inp, eligible, cold, artistsOf, aff, plays)
  if (capsule) mixes.push(capsule)

  // Recently added: the newest songs of the last 60 days, newest first
  const recent = eligible
    .filter((id) => inp.now - (inp.addedAt.get(id) ?? 0) <= 60 * DAY)
    .sort((a, b) => (inp.addedAt.get(b) ?? 0) - (inp.addedAt.get(a) ?? 0) || b - a)
    .slice(0, 50)
  if (recent.length >= 5) {
    mixes.push({ key: 'recently-added', kind: 'recentlyAdded', slot: 0, trackIds: recent, novel: recent.filter((id) => plays(id) === 0), reasons: new Map(), because: [], artistIds: topArtists(recent, artistsOf, () => 1), coldStart: false })
  }
  return mixes
}

function dailyMixes(
  inp: MixInputs,
  eligible: readonly number[],
  cold: boolean,
  cache: NeighborCache,
  artistsOf: (id: number) => readonly number[],
  aff: (id: number) => number,
  plays: (id: number) => number
): MixPlan[] {
  const { model, rng } = inp
  // the songs to cluster: the 300 favourites, or (cold start) liked songs first, then a sample of the library
  let pool: number[]
  if (!cold) {
    pool = eligible.filter((id) => aff(id) > 0).sort((a, b) => aff(b) - aff(a) || a - b).slice(0, 300)
  } else {
    const liked = eligible.filter((id) => inp.liked.has(id))
    const others = fisherYates(eligible.filter((id) => !inp.liked.has(id)), rng)
    pool = [...liked, ...others].slice(0, 300)
  }
  if (pool.length < 8) return []

  // embedding: genres, main artist, sound and decade (each block roughly unit weight)
  const count = <T,>(values: T[]): Map<T, number> => {
    const m = new Map<T, number>()
    for (const v of values) m.set(v, (m.get(v) ?? 0) + 1)
    return m
  }
  const top = <T,>(m: Map<T, number>, n: number): T[] => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([v]) => v)
  const genres = top(count(pool.flatMap((id) => model.byId.get(id)!.genreIds)), 16)
  const artists = top(count(pool.map((id) => artistsOf(id)[0]).filter((a) => a != null)), 24)
  const decades = top(count(pool.map((id) => model.byId.get(id)!.year).filter((y): y is number => y != null).map((y) => Math.floor(y / 10) * 10)), 8)
  const dims = genres.length + artists.length + 22 + decades.length
  const points = pool.map((id) => {
    const t = model.byId.get(id)!
    const v = new Float64Array(dims)
    let o = 0
    const gs = t.genreIds.filter((g) => genres.includes(g))
    for (const g of gs) v[o + genres.indexOf(g)] = 1 / Math.sqrt(gs.length)
    o += genres.length
    const ai = artists.indexOf(artistsOf(id)[0])
    if (ai >= 0) v[o + ai] = 0.9
    o += artists.length
    const z = model.audioVector(id)
    if (z) for (let i = 0; i < 22; i++) v[o + i] = z[i] * 0.8
    o += 22
    if (t.year != null) {
      const di = decades.indexOf(Math.floor(t.year / 10) * 10)
      if (di >= 0) v[o + di] = 0.35
    }
    return v
  })
  const kMax = Math.min(6, Math.floor(pool.length / 8))
  const clusters = kMax >= 2 ? bestKMeans(points, rng, 2, kMax) : { k: 1, labels: new Int32Array(pool.length) }
  const groups: number[][] = Array.from({ length: clusters.k }, () => [])
  pool.forEach((id, i) => groups[clusters.labels[i]].push(id))
  const weightOf = (g: number[]): number => (cold ? g.length : g.reduce((s, id) => s + Math.max(0, aff(id)), 0))
  const ordered = groups.filter((g) => g.length >= 3).sort((a, b) => weightOf(b) - weightOf(a))

  const usedElsewhere = new Set<number>()
  const out: MixPlan[] = []
  ordered.forEach((members, idx) => {
    const ranked = cold ? members : [...members].sort((a, b) => aff(b) - aff(a) || a - b)
    const familiar = ranked.slice(0, Math.round(DAILY_SIZE * DAILY_FAMILIAR))
    const seeds = ranked.slice(0, 5)
    const inMix = new Set(familiar)
    const cand = new Map<number, { score: number; reason: number }>()
    for (const s of seeds) {
      for (const n of cache.get(s)) {
        if (inMix.has(n.id) || usedElsewhere.has(n.id) || members.includes(n.id) || plays(n.id) > 2) continue
        const cur = cand.get(n.id)
        if (!cur || n.score > cur.score) cand.set(n.id, { score: n.score, reason: s })
      }
    }
    const byScore = [...cand].sort((a, b) => b[1].score - a[1].score || a[0] - b[0])
    const room = DAILY_SIZE - familiar.length
    const novelWanted = Math.ceil(DAILY_SIZE * NOVEL_SHARE)
    const fresh: [number, { score: number; reason: number }][] = []
    for (const c of byScore) if (fresh.length < novelWanted && plays(c[0]) === 0) fresh.push(c)
    for (const c of byScore) if (fresh.length < room && !fresh.includes(c)) fresh.push(c)
    const extra = ranked.slice(familiar.length, familiar.length + Math.max(0, room - fresh.length))
    const reasons = new Map<number, number>()
    for (const [id, c] of fresh) reasons.set(id, c.reason)
    const head = familiar.slice(0, 3)
    const body = fisherYates([...familiar.slice(3), ...extra, ...fresh.map(([id]) => id)], rng)
    const trackIds = [...head, ...arrangeWithCooldown(body, artistsOf).filter((id) => !head.includes(id))]
    const unique = [...new Set(trackIds)]
    for (const [id] of fresh) usedElsewhere.add(id)
    out.push({
      key: `daily-${idx + 1}`,
      kind: 'daily',
      slot: idx + 1,
      trackIds: unique,
      novel: unique.filter((id) => plays(id) === 0),
      reasons,
      because: cold ? [] : seeds.slice(0, 2),
      artistIds: topArtists(members, artistsOf, (id) => (cold ? 1 : aff(id))),
      coldStart: cold
    })
  })
  return out
}

function discoverMix(
  inp: MixInputs,
  eligible: readonly number[],
  cold: boolean,
  cache: NeighborCache,
  artistsOf: (id: number) => readonly number[],
  aff: (id: number) => number,
  plays: (id: number) => number
): MixPlan | null {
  const { model } = inp
  const favourites = cold
    ? eligible.filter((id) => inp.liked.has(id)).slice(0, 25)
    : eligible.filter((id) => aff(id) > 0).sort((a, b) => aff(b) - aff(a) || a - b).slice(0, 25)
  if (favourites.length < 3) return null
  const favSet = new Set(favourites)
  // relevance: mean of the three best links to the favourites
  const links = new Map<number, { scores: number[]; reason: number; best: number }>()
  for (const f of favourites) {
    for (const n of cache.get(f)) {
      if (favSet.has(n.id) || plays(n.id) > 1 || inp.liked.has(n.id)) continue
      let l = links.get(n.id)
      if (!l) links.set(n.id, (l = { scores: [], reason: f, best: 0 }))
      l.scores.push(n.score)
      if (n.score > l.best) {
        l.best = n.score
        l.reason = f
      }
    }
  }
  const rel = [...links].map(([id, l]) => {
    const s = [...l.scores].sort((a, b) => b - a).slice(0, 3)
    return { id, rel: (s[0] + (s[1] ?? 0) + (s[2] ?? 0)) / 3, reason: l.reason }
  })
  rel.sort((a, b) => b.rel - a.rel || a.id - b.id)
  const pool = rel.slice(0, 150)
  if (pool.length < 5) return null
  // maximal marginal relevance, λ = 0.7: relevant but not all alike
  const picked: typeof pool = []
  const maxSim = new Map<number, number>()
  while (picked.length < 30 && pool.length) {
    let bestI = 0
    let bestV = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const v = 0.7 * pool[i].rel - 0.3 * (maxSim.get(pool[i].id) ?? 0)
      if (v > bestV) {
        bestV = v
        bestI = i
      }
    }
    const p = pool.splice(bestI, 1)[0]
    picked.push(p)
    for (const c of pool) maxSim.set(c.id, Math.max(maxSim.get(c.id) ?? 0, model.score(c.id, p.id)?.score ?? 0))
  }
  const reasons = new Map(picked.map((p) => [p.id, p.reason]))
  const reasonCount = new Map<number, number>()
  for (const p of picked) reasonCount.set(p.reason, (reasonCount.get(p.reason) ?? 0) + 1)
  const because = [...reasonCount].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 2).map(([id]) => id)
  const ids = arrangeWithCooldown(picked.map((p) => p.id), artistsOf)
  return { key: 'discover', kind: 'discover', slot: 0, trackIds: ids, novel: ids.filter((id) => plays(id) === 0), reasons, because, artistIds: topArtists(ids, artistsOf, () => 1), coldStart: cold }
}

function timeCapsule(
  inp: MixInputs,
  eligible: readonly number[],
  cold: boolean,
  artistsOf: (id: number) => readonly number[],
  aff: (id: number) => number,
  plays: (id: number) => number
): MixPlan | null {
  const { model, rng } = inp
  const byDecade = new Map<number, number[]>()
  for (const id of eligible) {
    const y = model.byId.get(id)!.year
    if (y == null || y < 1900) continue
    const d = Math.floor(y / 10) * 10
    let list = byDecade.get(d)
    if (!list) byDecade.set(d, (list = []))
    list.push(id)
  }
  const weight = (ids: number[]): number => (cold ? ids.length : ids.reduce((s, id) => s + Math.sign(aff(id)) * Math.sqrt(Math.abs(aff(id))), 0))
  const decades = [...byDecade].filter(([, ids]) => ids.length >= 8 && (cold || weight(ids) > 0)).sort((a, b) => weight(b[1]) - weight(a[1]) || a[0] - b[0])
  if (!decades.length) return null
  const [decade, ids] = decades[((inp.day % decades.length) + decades.length) % decades.length]
  const loved = ids.filter((id) => aff(id) > 0).sort((a, b) => aff(b) - aff(a) || a - b).slice(0, 24)
  const rest = fisherYates(ids.filter((id) => !loved.includes(id)), rng).slice(0, 40 - loved.length)
  const trackIds = arrangeWithCooldown(fisherYates([...loved, ...rest], rng), artistsOf)
  return { key: 'time-capsule', kind: 'timeCapsule', slot: 0, trackIds, novel: trackIds.filter((id) => plays(id) === 0), reasons: new Map(), because: [], artistIds: topArtists(trackIds, artistsOf, (id) => Math.max(0, aff(id)) + 0.1), decade, coldStart: cold }
}
