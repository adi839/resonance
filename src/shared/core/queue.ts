/**
 * Two-layer play queue (ARCHITECTURE §5.1): a priority queue ("Play next" / "Add to queue") in front of
 * the playing context (album, artist, list…), which keeps its original order plus an `order` permutation
 * for shuffle. Every operation is a pure (state, action, env) → state function, so it is fully unit-tested
 * and the same code can run anywhere.
 */
import type { ContextType } from '../types'
import { mulberry32, smartShuffle } from './shuffle'

export type Origin = 'context' | 'priority' | 'autoplay' | 'smart'
export type RepeatMode = 'off' | 'all' | 'one'

export interface QueueItem {
  uid: number
  trackId: number
  origin: Origin
  /** context items: index into `context.trackIds` */
  index?: number
  /** the context the item came from (context items) or played during (others, set when it enters history) */
  ctx?: string
}

/** A Smart Shuffle pick: plays right after the context track at position `after` in `order`. */
export interface SmartEntry {
  after: number
  item: QueueItem
}

export interface QueueContext {
  type: ContextType
  id: string
  name: string
  trackIds: number[]
}

export interface QueueState {
  context: QueueContext | null
  /** permutation of context indices (identity when shuffle is off) */
  order: number[]
  /** position in `order` of the last context track that played (-1 = none yet) */
  cursor: number
  priority: QueueItem[]
  autoplay: QueueItem[]
  current: QueueItem | null
  /** played items, newest last */
  history: QueueItem[]
  shuffle: boolean
  /** Smart Shuffle: recommended songs between the context's (shuffled) songs, every 3–4 tracks */
  smart: boolean
  smartQ: SmartEntry[]
  repeat: RepeatMode
  /** seed of this context's shuffle; `pass` counts repeat-all reshuffles */
  seed: number
  pass: number
  /** bumps whenever the current track must (re)start from the beginning */
  playId: number
  /** reached the end with nothing left to play (the player stops) */
  ended: boolean
  nextUid: number
}

export interface QueueEnv {
  /** key used to spread artists apart when shuffling */
  artistOf(trackId: number): string
  albumOf(trackId: number): string
  /** false for unknown, missing or undecodable tracks: they are skipped */
  playable(trackId: number): boolean
  isRecent?(trackId: number): boolean
}

export type QueueAction =
  | { type: 'playContext'; context: QueueContext; startIndex?: number; shuffle?: boolean; seed?: number }
  | { type: 'next'; auto: boolean }
  | { type: 'prev'; positionMs: number }
  | { type: 'jumpToContext'; position: number }
  | { type: 'jumpToPriority'; uid: number }
  | { type: 'playNext'; trackIds: number[] }
  | { type: 'addToQueue'; trackIds: number[] }
  | { type: 'reorderPriority'; uids: number[] }
  | { type: 'removePriority'; uids: number[] }
  | { type: 'removeUpcoming'; positions: number[] }
  | { type: 'clearPriority' }
  | { type: 'setShuffle'; on: boolean; seed?: number }
  | { type: 'setSmart'; on: boolean; seed?: number }
  | { type: 'addSmart'; trackIds: number[] }
  | { type: 'removeSmart'; uids: number[] }
  | { type: 'jumpToSmart'; uid: number }
  | { type: 'setRepeat'; mode: RepeatMode }
  | { type: 'appendAutoplay'; trackIds: number[] }

export const HISTORY_CAP = 500
export const RESTART_THRESHOLD_MS = 3000

export function emptyQueue(seed = 1): QueueState {
  return {
    context: null,
    order: [],
    cursor: -1,
    priority: [],
    autoplay: [],
    current: null,
    history: [],
    shuffle: false,
    smart: false,
    smartQ: [],
    repeat: 'off',
    seed: seed >>> 0,
    pass: 0,
    playId: 0,
    ended: false,
    nextUid: 1
  }
}

export const contextKey = (c: Pick<QueueContext, 'type' | 'id'>): string => `${c.type}:${c.id}`

/* ───────── helpers ───────── */

/** Append the item that just stopped playing; queued/autoplay items are tagged with the context they played in. */
function pushHistory(s: QueueState, item: QueueItem | null = s.current): QueueItem[] {
  const history = s.history
  if (!item) return history
  const out = history.length >= HISTORY_CAP ? history.slice(history.length - HISTORY_CAP + 1) : history.slice()
  out.push(item.origin === 'context' || !s.context ? item : { ...item, ctx: contextKey(s.context) })
  return out
}

function mixSeed(seed: number, pass: number): number {
  return (seed ^ Math.imul(pass + 1, 0x9e3779b1)) >>> 0
}

/** Shuffled (or identity) order of a context. `first` is pinned to the front when given. */
function buildOrder(ctx: QueueContext, shuffle: boolean, seed: number, pass: number, env: QueueEnv, first?: number): number[] {
  const n = ctx.trackIds.length
  if (!shuffle) return Array.from({ length: n }, (_, i) => i)
  const rest: number[] = []
  for (let i = 0; i < n; i++) if (i !== first) rest.push(i)
  const ids = ctx.trackIds
  const spread = smartShuffle(rest, mulberry32(mixSeed(seed, pass)), {
    artistKey: (i) => env.artistOf(ids[i]),
    albumKey: (i) => env.albumOf(ids[i]),
    isRecent: env.isRecent ? (i) => env.isRecent!(ids[i]) : undefined
  })
  return first != null && first >= 0 && first < n ? [first, ...spread] : spread
}

/** A fresh repeat-all pass never opens with the track (or artist) that just finished. */
function avoidRepeatAtStart(order: number[], ctx: QueueContext, lastTrackId: number | undefined, env: QueueEnv): number[] {
  if (lastTrackId == null || order.length < 2) return order
  const lastArtist = env.artistOf(lastTrackId)
  const bad = (i: number): boolean => ctx.trackIds[i] === lastTrackId || env.artistOf(ctx.trackIds[i]) === lastArtist
  if (!bad(order[0])) return order
  const k = order.findIndex((i) => !bad(i))
  if (k <= 0) return order
  const out = order.slice()
  ;[out[0], out[k]] = [out[k], out[0]]
  return out
}

function contextItem(s: QueueState, position: number): QueueItem {
  const index = s.order[position]
  return { uid: s.nextUid, trackId: s.context!.trackIds[index], origin: 'context', index, ctx: contextKey(s.context!) }
}

function newItems(s: QueueState, trackIds: number[], origin: Origin): { items: QueueItem[]; nextUid: number } {
  let uid = s.nextUid
  return { items: trackIds.map((trackId) => ({ uid: uid++, trackId, origin })), nextUid: uid }
}

const isContextItemOf = (item: QueueItem | null, s: QueueState): boolean =>
  !!item && item.origin === 'context' && !!s.context && item.ctx === contextKey(s.context)

/* ───────── transitions ───────── */

function playContext(s: QueueState, a: Extract<QueueAction, { type: 'playContext' }>, env: QueueEnv): QueueState {
  const ctx = a.context
  const shuffle = a.shuffle ?? s.shuffle
  const seed = (a.seed ?? Math.imul(s.seed, 1103515245) + 12345) >>> 0
  const start = a.startIndex != null && a.startIndex >= 0 && a.startIndex < ctx.trackIds.length ? a.startIndex : undefined
  const order = buildOrder(ctx, shuffle, seed, 0, env, shuffle ? start : undefined)
  const base: QueueState = {
    ...s,
    context: ctx,
    order,
    cursor: -1,
    shuffle,
    // Smart Shuffle lives on top of shuffle: a context played in order (a station) ends it
    smart: shuffle && s.smart,
    seed,
    pass: 0,
    autoplay: [],
    smartQ: [],
    ended: false,
    history: pushHistory(s),
    current: null
  }
  // first playable context track from the starting position
  const from = shuffle ? 0 : (start ?? 0)
  for (let p = from; p < order.length; p++) {
    if (env.playable(ctx.trackIds[order[p]])) {
      const item = contextItem({ ...base, cursor: p }, p)
      return { ...base, cursor: p, current: item, nextUid: base.nextUid + 1, playId: s.playId + 1 }
    }
  }
  return { ...base, ended: true }
}

function next(s: QueueState, auto: boolean, env: QueueEnv): QueueState {
  if (auto && s.repeat === 'one' && s.current && env.playable(s.current.trackId)) {
    return { ...s, playId: s.playId + 1, ended: false }
  }
  let st: QueueState = { ...s, history: pushHistory(s), ended: false }
  let wraps = 0
  // bounded: every iteration consumes one item or wraps (at most twice)
  for (let guard = st.priority.length + st.autoplay.length + st.smartQ.length + 2 * st.order.length + 4; guard > 0; guard--) {
    if (st.priority.length) {
      const [head, ...rest] = st.priority
      st = { ...st, priority: rest }
      if (env.playable(head.trackId)) return { ...st, current: head, playId: s.playId + 1 }
      continue
    }
    // a Smart Shuffle pick waiting after the context track that played last
    const k = st.context ? st.smartQ.findIndex((e) => e.after === st.cursor) : -1
    if (k >= 0) {
      const e = st.smartQ[k]
      st = { ...st, smartQ: [...st.smartQ.slice(0, k), ...st.smartQ.slice(k + 1)] }
      if (env.playable(e.item.trackId)) return { ...st, current: e.item, playId: s.playId + 1 }
      continue
    }
    if (st.context && st.cursor + 1 < st.order.length) {
      const p = st.cursor + 1
      const item = contextItem(st, p)
      st = { ...st, cursor: p, nextUid: st.nextUid + 1 }
      if (env.playable(item.trackId)) return { ...st, current: item, playId: s.playId + 1 }
      continue
    }
    if (st.repeat !== 'off' && st.context && st.order.length && wraps < 2) {
      wraps++
      const pass = st.pass + 1
      const order = st.shuffle
        ? avoidRepeatAtStart(buildOrder(st.context, true, st.seed, pass, env), st.context, s.current?.trackId, env)
        : st.order
      // picks were placed for the old pass's positions; the next ones come for the new order
      st = { ...st, pass, order, cursor: -1, smartQ: [] }
      continue
    }
    if (st.autoplay.length) {
      const [head, ...rest] = st.autoplay
      st = { ...st, autoplay: rest }
      if (env.playable(head.trackId)) return { ...st, current: head, playId: s.playId + 1 }
      continue
    }
    break
  }
  // End of everything: stop on the first track of the context, ready to play again.
  if (st.context) {
    for (let p = 0; p < st.order.length; p++) {
      if (env.playable(st.context.trackIds[st.order[p]])) {
        const item = contextItem(st, p)
        return { ...st, cursor: p, current: item, nextUid: st.nextUid + 1, playId: s.playId + 1, ended: true }
      }
    }
  }
  return { ...s, ended: true }
}

/**
 * Previous: restart after 3 s. Otherwise step back through what played in *this* context (queued songs
 * included); with no such history, go to the previous track in the context's order; else restart.
 */
function prev(s: QueueState, positionMs: number, env: QueueEnv): QueueState {
  if (!s.current) return s
  const restart: QueueState = { ...s, playId: s.playId + 1, ended: false }
  if (positionMs > RESTART_THRESHOLD_MS) return restart
  const cur = s.current
  const curIsCtx = isContextItemOf(cur, s)
  const key = s.context ? contextKey(s.context) : undefined

  let i = s.history.length - 1
  while (i >= 0 && !env.playable(s.history[i].trackId)) i--
  const h = i >= 0 ? s.history[i] : undefined
  if (h && key && h.ctx === key) {
    let { priority, autoplay, smartQ } = s
    // the track we leave goes back in front of its layer, so "next" returns to it
    if (cur.origin === 'priority') priority = [cur, ...priority]
    else if (cur.origin === 'autoplay') autoplay = [cur, ...autoplay]
    // keep `cursor` on the last context track that has played, so "next" continues from there
    const fallback = curIsCtx ? s.cursor - 1 : s.cursor
    let cursor = fallback
    if (h.origin === 'context' && h.index != null) {
      const p = s.order.indexOf(h.index)
      if (p >= 0 && p <= fallback) cursor = p // (p beyond it = a track from the previous repeat pass)
    }
    if (cur.origin === 'smart') smartQ = [{ after: cursor, item: cur }, ...smartQ]
    // a pick we step back over (the one after the track we return to) is put back where it was
    if (h.origin === 'smart') smartQ = smartQ.filter((e) => e.item.uid !== h.uid)
    return { ...s, history: s.history.slice(0, i), priority, autoplay, smartQ, cursor, current: h, playId: s.playId + 1, ended: false }
  }
  if (curIsCtx) {
    for (let p = s.cursor - 1; p >= 0; p--) {
      if (env.playable(s.context!.trackIds[s.order[p]])) {
        return { ...s, cursor: p, current: contextItem(s, p), nextUid: s.nextUid + 1, playId: s.playId + 1, ended: false }
      }
    }
  }
  return restart
}

function setShuffle(s: QueueState, on: boolean, seed: number | undefined, env: QueueEnv): QueueState {
  if (on === s.shuffle) return on ? s : { ...s, smart: false, smartQ: [] }
  if (!s.context) return { ...s, shuffle: on, ...(on ? {} : { smart: false, smartQ: [] }) }
  // the context track that is "now" (current, or the last one played before a queued item)
  const nowIndex: number | undefined = isContextItemOf(s.current, s)
    ? s.current!.index
    : s.cursor >= 0
      ? s.order[s.cursor]
      : undefined
  if (on) {
    const newSeed = (seed ?? Math.imul(s.seed ^ 0x5bd1e995, 2654435761)) >>> 0
    const order = buildOrder(s.context, true, newSeed, 0, env, nowIndex)
    return { ...s, shuffle: true, seed: newSeed, pass: 0, order, cursor: nowIndex != null ? 0 : -1, smartQ: [] }
  }
  const order = Array.from({ length: s.context.trackIds.length }, (_, i) => i)
  return { ...s, shuffle: false, smart: false, smartQ: [], order, cursor: nowIndex ?? -1 }
}

/** 3 or 4 context songs between two Smart Shuffle picks, decided by the shuffle seed. */
function smartGap(seed: number, n: number): number {
  return 3 + (Math.imul((seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0, 2654435761) >>> 31)
}

function addSmart(s: QueueState, trackIds: number[]): QueueState {
  if (!s.context || !s.shuffle || !s.smart) return s
  const taken = new Set([...s.context.trackIds, ...s.smartQ.map((e) => e.item.trackId)])
  let after = s.smartQ.reduce((m, e) => Math.max(m, e.after), s.cursor)
  let uid = s.nextUid
  const added: SmartEntry[] = []
  for (const trackId of trackIds) {
    if (taken.has(trackId)) continue
    const next = after + smartGap(s.seed, uid)
    if (next > s.order.length - 1) break
    after = next
    taken.add(trackId)
    added.push({ after, item: { uid: uid++, trackId, origin: 'smart' } })
  }
  return added.length ? { ...s, smartQ: [...s.smartQ, ...added], nextUid: uid } : s
}

export function reduce(s: QueueState, a: QueueAction, env: QueueEnv): QueueState {
  switch (a.type) {
    case 'playContext':
      return playContext(s, a, env)
    case 'next':
      return next(s, a.auto, env)
    case 'prev':
      return prev(s, a.positionMs, env)
    case 'jumpToContext': {
      if (!s.context || a.position < 0 || a.position >= s.order.length) return s
      const item = contextItem(s, a.position)
      if (!env.playable(item.trackId)) return s
      return {
        ...s,
        history: pushHistory(s),
        // picks before the chosen song are skipped with it
        smartQ: s.smartQ.filter((e) => e.after >= a.position),
        cursor: a.position,
        current: item,
        nextUid: s.nextUid + 1,
        playId: s.playId + 1,
        ended: false
      }
    }
    case 'jumpToPriority': {
      const i = s.priority.findIndex((x) => x.uid === a.uid)
      if (i < 0 || !env.playable(s.priority[i].trackId)) return s
      // like Spotify: items queued before the chosen one are skipped
      return {
        ...s,
        history: pushHistory(s),
        current: s.priority[i],
        priority: s.priority.slice(i + 1),
        playId: s.playId + 1,
        ended: false
      }
    }
    case 'playNext': {
      const { items, nextUid } = newItems(s, a.trackIds, 'priority')
      return { ...s, priority: [...items, ...s.priority], nextUid }
    }
    case 'addToQueue': {
      const { items, nextUid } = newItems(s, a.trackIds, 'priority')
      return { ...s, priority: [...s.priority, ...items], nextUid }
    }
    case 'reorderPriority': {
      const byUid = new Map(s.priority.map((x) => [x.uid, x]))
      if (a.uids.length !== s.priority.length || !a.uids.every((u) => byUid.has(u))) return s
      return { ...s, priority: a.uids.map((u) => byUid.get(u)!) }
    }
    case 'removePriority': {
      const drop = new Set(a.uids)
      return { ...s, priority: s.priority.filter((x) => !drop.has(x.uid)) }
    }
    case 'removeUpcoming': {
      const drop = new Set(a.positions.filter((p) => p > s.cursor))
      if (!drop.size) return s
      const dropped = [...drop]
      // picks keep their place relative to the songs that stay
      const smartQ = s.smartQ.map((e) => ({ ...e, after: e.after - dropped.filter((d) => d <= e.after).length }))
      return { ...s, order: s.order.filter((_, p) => !drop.has(p)), smartQ }
    }
    case 'clearPriority':
      return { ...s, priority: [] }
    case 'setShuffle':
      return setShuffle(s, a.on, a.seed, env)
    case 'setSmart': {
      if (!a.on) return s.smart || s.smartQ.length ? { ...s, smart: false, smartQ: [] } : s
      const shuffled = s.shuffle ? s : setShuffle(s, true, a.seed, env)
      return shuffled.smart ? shuffled : { ...shuffled, smart: true }
    }
    case 'addSmart':
      return addSmart(s, a.trackIds)
    case 'removeSmart': {
      const drop = new Set(a.uids)
      const smartQ = s.smartQ.filter((e) => !drop.has(e.item.uid))
      return smartQ.length === s.smartQ.length ? s : { ...s, smartQ }
    }
    case 'jumpToSmart': {
      const e = s.smartQ.find((x) => x.item.uid === a.uid)
      if (!e || !env.playable(e.item.trackId)) return s
      // the context songs up to the pick's place count as skipped over
      return {
        ...s,
        history: pushHistory(s),
        smartQ: s.smartQ.filter((x) => x.after > e.after || (x.after === e.after && x.item.uid !== e.item.uid && s.smartQ.indexOf(x) > s.smartQ.indexOf(e))),
        cursor: Math.max(s.cursor, e.after),
        current: e.item,
        playId: s.playId + 1,
        ended: false
      }
    }
    case 'setRepeat':
      return { ...s, repeat: a.mode }
    case 'appendAutoplay': {
      const { items, nextUid } = newItems(s, a.trackIds, 'autoplay')
      return { ...s, autoplay: [...s.autoplay, ...items], nextUid }
    }
  }
}

/* ───────── selectors ───────── */

/** What plays after the current track if it ends on its own (null = playback stops). Used to pre-arm gapless playback. */
export function peekNext(s: QueueState, env: QueueEnv): QueueItem | null {
  if (!s.current) return null
  const n = next(s, true, env)
  return n.ended ? null : n.current
}

export interface Upcoming {
  priority: QueueItem[]
  /** next context tracks (position in `order`, track id), with Smart Shuffle picks in their places (`smartUid`) */
  context: { position: number; trackId: number; smartUid?: number }[]
  contextRemaining: number
  autoplay: QueueItem[]
}

export function upcoming(s: QueueState, limit = 200): Upcoming {
  const context: Upcoming['context'] = []
  if (s.context) {
    const picks = new Map<number, SmartEntry[]>()
    for (const e of s.smartQ) {
      const list = picks.get(e.after)
      if (list) list.push(e)
      else picks.set(e.after, [e])
    }
    for (let p = s.cursor; p < s.order.length && context.length < limit; p++) {
      if (p > s.cursor) context.push({ position: p, trackId: s.context.trackIds[s.order[p]] })
      for (const e of picks.get(p) ?? []) context.push({ position: p, trackId: e.item.trackId, smartUid: e.item.uid })
    }
  }
  return {
    priority: s.priority,
    context,
    contextRemaining: s.context ? Math.max(0, s.order.length - s.cursor - 1) : 0,
    autoplay: s.autoplay
  }
}
