import { describe, expect, it } from 'vitest'
import { emptyQueue, HISTORY_CAP, peekNext, reduce, upcoming, type QueueAction, type QueueContext, type QueueEnv, type QueueState } from './queue'

// track id → artist: ids 1..99, artist = "a" + (id % 5), album = "al" + floor(id / 10)
const env = (unplayable: number[] = []): QueueEnv => ({
  artistOf: (id) => `a${id % 5}`,
  albumOf: (id) => `al${Math.floor(id / 10)}`,
  playable: (id) => !unplayable.includes(id)
})
const E = env()

const album = (ids: number[], id = 'x'): QueueContext => ({ type: 'album', id, name: `Album ${id}`, trackIds: ids })
const run = (s: QueueState, actions: QueueAction[], e: QueueEnv = E): QueueState => actions.reduce((st, a) => reduce(st, a, e), s)
const cur = (s: QueueState): number | undefined => s.current?.trackId
const N = (n: number): QueueAction[] => Array.from({ length: n }, () => ({ type: 'next', auto: true }))

describe('queue: context playback', () => {
  it('plays a context in order from the chosen track', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3, 4]), startIndex: 1 }])
    expect(cur(s)).toBe(2)
    s = run(s, N(2))
    expect(cur(s)).toBe(4)
  })

  it('stops at the end (repeat off) and parks on the first track', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3]) }, ...N(3)])
    expect(s.ended).toBe(true)
    expect(cur(s)).toBe(1)
    expect(s.history.map((h) => h.trackId)).toEqual([1, 2, 3])
  })

  it('skips unplayable tracks everywhere', () => {
    const e = env([2, 3])
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([2, 1, 3, 4]) }], e)
    expect(cur(s)).toBe(1) // first track unplayable → starts on the next playable one
    s = run(s, [{ type: 'next', auto: true }], e)
    expect(cur(s)).toBe(4)
  })

  it('a context with nothing playable ends immediately', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([2, 3]) }], env([2, 3]))
    expect(s.current).toBeNull()
    expect(s.ended).toBe(true)
  })
})

describe('queue: two layers', () => {
  it('priority items play before the context resumes; play next = head, add to queue = tail', () => {
    let s = run(emptyQueue(), [
      { type: 'playContext', context: album([1, 2, 3]) },
      { type: 'addToQueue', trackIds: [50] },
      { type: 'addToQueue', trackIds: [51] },
      { type: 'playNext', trackIds: [52] }
    ])
    expect(upcoming(s).priority.map((x) => x.trackId)).toEqual([52, 50, 51])
    const played: number[] = []
    for (let i = 0; i < 5; i++) {
      s = reduce(s, { type: 'next', auto: true }, E)
      played.push(cur(s)!)
    }
    expect(played).toEqual([52, 50, 51, 2, 3])
  })

  it('jumping to a queued item skips the items queued before it', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2]) }, { type: 'addToQueue', trackIds: [50, 51, 52] }])
    const target = s.priority[2].uid
    s = reduce(s, { type: 'jumpToPriority', uid: target }, E)
    expect(cur(s)).toBe(52)
    expect(s.priority).toEqual([])
    expect(cur(reduce(s, { type: 'next', auto: true }, E))).toBe(2)
  })

  it('reorders, removes and clears the priority queue', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1]) }, { type: 'addToQueue', trackIds: [50, 51, 52] }])
    const [a, b, c] = s.priority.map((x) => x.uid)
    s = reduce(s, { type: 'reorderPriority', uids: [c, a, b] }, E)
    expect(s.priority.map((x) => x.trackId)).toEqual([52, 50, 51])
    s = reduce(s, { type: 'reorderPriority', uids: [c, a] }, E) // invalid → ignored
    expect(s.priority.length).toBe(3)
    s = reduce(s, { type: 'removePriority', uids: [a] }, E)
    expect(s.priority.map((x) => x.trackId)).toEqual([52, 51])
    s = reduce(s, { type: 'clearPriority' }, E)
    expect(s.priority).toEqual([])
  })

  it('removes upcoming context tracks but never already-played ones', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3, 4]) }, ...N(1)]) // on 2 (cursor 1)
    s = reduce(s, { type: 'removeUpcoming', positions: [0, 2] }, E) // 0 is in the past → ignored
    expect(upcoming(s).context.map((x) => x.trackId)).toEqual([4])
  })

  it('jumps to a context position', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3, 4]) }, { type: 'jumpToContext', position: 3 }])
    expect(cur(s)).toBe(4)
    expect(s.history.map((h) => h.trackId)).toEqual([1])
  })
})

describe('queue: previous', () => {
  it('restarts the track after 3 s, goes back before', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3]) }, ...N(1)])
    const before = s.playId
    s = reduce(s, { type: 'prev', positionMs: 3500 }, E)
    expect(cur(s)).toBe(2)
    expect(s.playId).toBe(before + 1) // restart signal
    s = reduce(s, { type: 'prev', positionMs: 1200 }, E)
    expect(cur(s)).toBe(1)
    expect(cur(reduce(s, { type: 'next', auto: false }, E))).toBe(2) // and forward again
  })

  it('restarts when there is no history', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2]) }, { type: 'prev', positionMs: 0 }])
    expect(cur(s)).toBe(1)
  })

  it('goes to the previous track of the context, not to a song from an earlier context', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3]) }, ...N(1)]) // 1 → 2 in album x
    s = reduce(s, { type: 'playContext', context: album([10, 11, 12], 'y'), startIndex: 1 }, E) // start y at 11
    s = reduce(s, { type: 'prev', positionMs: 500 }, E)
    expect(cur(s)).toBe(10)
    expect(cur(reduce(s, { type: 'next', auto: false }, E))).toBe(11)
    s = reduce(s, { type: 'prev', positionMs: 500 }, E) // first track, nothing before it in y: restart
    expect(cur(s)).toBe(10)
  })

  it('after a shuffled repeat pass, previous returns to the last track of the old pass and next continues', () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 20)
    let s = run(emptyQueue(), [{ type: 'setRepeat', mode: 'all' }, { type: 'playContext', context: album(ids), shuffle: true, seed: 3 }, ...N(9)])
    const last = cur(s)!
    s = reduce(s, { type: 'next', auto: true }, E) // new pass
    const firstOfPass = cur(s)!
    s = reduce(s, { type: 'prev', positionMs: 0 }, E)
    expect(cur(s)).toBe(last)
    expect(cur(reduce(s, { type: 'next', auto: false }, E))).toBe(firstOfPass)
  })

  it('returns to a queued item and keeps the context position', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3]) }, { type: 'addToQueue', trackIds: [50] }, ...N(2)])
    expect(cur(s)).toBe(2) // 1 → 50 → 2
    s = reduce(s, { type: 'prev', positionMs: 0 }, E)
    expect(cur(s)).toBe(50)
    s = reduce(s, { type: 'next', auto: false }, E)
    expect(cur(s)).toBe(2)
    s = reduce(s, { type: 'prev', positionMs: 0 }, E) // back to 50 again
    s = reduce(s, { type: 'prev', positionMs: 0 }, E) // back to 1; 50 returns to the queue
    expect(cur(s)).toBe(1)
    expect(s.priority.map((x) => x.trackId)).toEqual([50])
  })
})

describe('queue: repeat', () => {
  it('repeat one replays on auto-advance but a manual next still advances', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2]) }, { type: 'setRepeat', mode: 'one' }])
    const pid = s.playId
    s = reduce(s, { type: 'next', auto: true }, E)
    expect(cur(s)).toBe(1)
    expect(s.playId).toBe(pid + 1)
    expect(s.history).toEqual([])
    s = reduce(s, { type: 'next', auto: false }, E)
    expect(cur(s)).toBe(2)
  })

  it('repeat all wraps around without ending', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3]) }, { type: 'setRepeat', mode: 'all' }, ...N(4)])
    expect(s.ended).toBe(false)
    expect(cur(s)).toBe(2)
  })

  it('repeat all + shuffle reshuffles each pass and never opens with the last track or its artist', () => {
    const ids = Array.from({ length: 20 }, (_, i) => i + 10)
    let s = run(emptyQueue(), [
      { type: 'setRepeat', mode: 'all' },
      { type: 'playContext', context: album(ids), shuffle: true, seed: 123 }
    ])
    const firstPass = [cur(s)!]
    for (let i = 0; i < 19; i++) {
      s = reduce(s, { type: 'next', auto: true }, E)
      firstPass.push(cur(s)!)
    }
    expect(new Set(firstPass).size).toBe(20) // every track once per pass
    const last = cur(s)!
    s = reduce(s, { type: 'next', auto: true }, E)
    expect(cur(s)).not.toBe(last)
    expect(E.artistOf(cur(s)!)).not.toBe(E.artistOf(last))
    expect(s.pass).toBe(1)
  })
})

describe('queue: shuffle', () => {
  it('turning shuffle on keeps the current track and plays every other track once', () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1)
    let s = run(emptyQueue(), [{ type: 'playContext', context: album(ids) }, ...N(4)]) // on track 5
    s = reduce(s, { type: 'setShuffle', on: true, seed: 9 }, E)
    expect(cur(s)).toBe(5)
    expect(s.order[0]).toBe(4) // index of track 5 pinned first
    const rest = upcoming(s, 100).context.map((x) => x.trackId)
    expect(rest.length).toBe(29)
    expect(new Set(rest).size).toBe(29)
    expect(rest).not.toContain(5)
  })

  it('on → off round trip restores album order and continues after the current track', () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8]
    let s = run(emptyQueue(), [{ type: 'playContext', context: album(ids) }, { type: 'setShuffle', on: true, seed: 4 }, ...N(3)])
    const now = cur(s)!
    s = reduce(s, { type: 'setShuffle', on: false }, E)
    expect(cur(s)).toBe(now)
    expect(s.order).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(upcoming(s).context.map((x) => x.trackId)).toEqual(ids.slice(ids.indexOf(now) + 1))
  })

  it('starting a shuffled context from a chosen track plays that track first', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2, 3, 4, 5, 6]), startIndex: 3, shuffle: true, seed: 1 }])
    expect(cur(s)).toBe(4)
  })

  it('the same seed gives the same order (state can be restored exactly)', () => {
    const ids = Array.from({ length: 25 }, (_, i) => i + 1)
    const a = run(emptyQueue(), [{ type: 'playContext', context: album(ids), shuffle: true, seed: 77 }])
    const b = run(emptyQueue(), [{ type: 'playContext', context: album(ids), shuffle: true, seed: 77 }])
    expect(a.order).toEqual(b.order)
  })
})

describe('queue: history and autoplay', () => {
  it(`caps history at ${HISTORY_CAP}`, () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1)
    let s = run(emptyQueue(), [{ type: 'setRepeat', mode: 'all' }, { type: 'playContext', context: album(ids) }])
    for (let i = 0; i < HISTORY_CAP + 40; i++) s = reduce(s, { type: 'next', auto: true }, E)
    expect(s.history.length).toBe(HISTORY_CAP)
  })

  it('hands off to autoplay items when the context ends, then stops', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2]) }, { type: 'appendAutoplay', trackIds: [70, 71] }])
    s = run(s, N(1))
    expect(cur(s)).toBe(2)
    s = run(s, N(1))
    expect(cur(s)).toBe(70)
    expect(s.current?.origin).toBe('autoplay')
    s = run(s, N(2))
    expect(s.ended).toBe(true)
  })

  it('starting a new context keeps the priority queue and clears autoplay', () => {
    let s = run(emptyQueue(), [
      { type: 'playContext', context: album([1, 2]) },
      { type: 'addToQueue', trackIds: [50] },
      { type: 'appendAutoplay', trackIds: [70] },
      { type: 'playContext', context: album([10, 11], 'y') }
    ])
    expect(cur(s)).toBe(10)
    expect(s.priority.map((x) => x.trackId)).toEqual([50])
    expect(s.autoplay).toEqual([])
    expect(s.history.map((h) => h.trackId)).toEqual([1])
    s = run(s, N(1))
    expect(cur(s)).toBe(50)
  })
})

describe('queue: peekNext', () => {
  it('matches what next(auto) will actually play, and is null when playback would stop', () => {
    const ids = Array.from({ length: 12 }, (_, i) => i + 1)
    let s = run(emptyQueue(), [{ type: 'playContext', context: album(ids), shuffle: true, seed: 5 }, { type: 'addToQueue', trackIds: [60] }])
    for (let i = 0; i < 12; i++) {
      const peek = peekNext(s, E)
      s = reduce(s, { type: 'next', auto: true }, E)
      if (s.ended) expect(peek).toBeNull()
      else expect(peek?.trackId).toBe(cur(s))
    }
  })

  it('repeat one peeks the same track (gapless loop)', () => {
    const s = run(emptyQueue(), [{ type: 'playContext', context: album([1, 2]) }, { type: 'setRepeat', mode: 'one' }])
    expect(peekNext(s, E)?.trackId).toBe(1)
  })
})

describe('queue: Smart Shuffle', () => {
  const ctx = album(Array.from({ length: 20 }, (_, i) => i + 1))
  const smartOn = (): QueueState =>
    run(emptyQueue(7), [
      { type: 'playContext', context: ctx, startIndex: 0, shuffle: true, seed: 42 },
      { type: 'setSmart', on: true },
      { type: 'addSmart', trackIds: [90, 91, 92, 93, 94, 95, 96, 97, 98, 99] }
    ])

  it('needs shuffle: turning it on shuffles, turning shuffle off ends it', () => {
    let s = run(emptyQueue(), [{ type: 'playContext', context: ctx }, { type: 'setSmart', on: true }])
    expect(s.shuffle && s.smart).toBe(true)
    s = run(s, [{ type: 'addSmart', trackIds: [90] }, { type: 'setShuffle', on: false }])
    expect(s.smart).toBe(false)
    expect(s.smartQ).toEqual([])
    // picks are refused while smart is off
    expect(run(s, [{ type: 'addSmart', trackIds: [91] }]).smartQ).toEqual([])
  })

  it('stays on for the next shuffled context, ends when a context plays in order (a station)', () => {
    const next = album([50, 51, 52, 53, 54, 55])
    const kept = run(smartOn(), [{ type: 'playContext', context: next }])
    expect(kept.shuffle && kept.smart).toBe(true)
    expect(kept.smartQ).toEqual([])
    const station = run(smartOn(), [{ type: 'playContext', context: next, shuffle: false }])
    expect(station.shuffle || station.smart).toBe(false)
  })

  it('plays a pick after every 3–4 context songs, each once, then the context goes on', () => {
    let s = smartOn()
    const played: { id: number; origin: string }[] = [{ id: cur(s)!, origin: s.current!.origin }]
    for (let i = 0; i < 40 && !s.ended; i++) {
      s = reduce(s, { type: 'next', auto: true }, E)
      if (!s.ended) played.push({ id: cur(s)!, origin: s.current!.origin })
    }
    const ctxPlayed = played.filter((p) => p.origin === 'context').map((p) => p.id)
    expect([...ctxPlayed].sort((a, b) => a - b)).toEqual(ctx.trackIds)
    const smartIdx = played.map((p, i) => (p.origin === 'smart' ? i : -1)).filter((i) => i >= 0)
    expect(smartIdx.length).toBeGreaterThanOrEqual(4)
    const picks = smartIdx.map((i) => played[i].id)
    expect(new Set(picks).size).toBe(picks.length)
    // gaps of 3 or 4 context songs between picks
    let prev = -1
    for (const i of smartIdx) {
      const between = played.slice(prev + 1, i).filter((p) => p.origin === 'context').length
      expect(between === 3 || between === 4).toBe(true)
      prev = i
    }
  })

  it('shows picks in their places in the upcoming list, and peekNext agrees', () => {
    const s = smartOn()
    const up = upcoming(s)
    const firstPick = up.context.findIndex((c) => c.smartUid != null)
    expect(firstPick === 3 || firstPick === 4).toBe(true) // the current song + 3 or 4 context songs before it... minus the current
    let st = s
    for (let i = 0; i < up.context.length; i++) {
      const peek = peekNext(st, E)
      st = reduce(st, { type: 'next', auto: true }, E)
      expect(peek?.trackId).toBe(up.context[i].trackId)
      expect(cur(st)).toBe(up.context[i].trackId)
    }
  })

  it('prev from a pick returns to the song before it, and next plays the pick again', () => {
    let s = smartOn()
    while (s.current!.origin !== 'smart') s = reduce(s, { type: 'next', auto: true }, E)
    const pick = cur(s)
    const before = s.history[s.history.length - 1].trackId
    s = reduce(s, { type: 'prev', positionMs: 0 }, E)
    expect(cur(s)).toBe(before)
    s = reduce(s, { type: 'next', auto: true }, E)
    expect(cur(s)).toBe(pick)
  })

  it('removing upcoming songs keeps picks in place; jumping skips earlier picks; picks can be removed or played', () => {
    let s = smartOn()
    const up = upcoming(s).context
    const firstPick = up.find((c) => c.smartUid != null)!
    const ctxBefore = up.filter((c) => c.smartUid == null && c.position < firstPick.position + 1).map((c) => c.position)
    s = reduce(s, { type: 'removeUpcoming', positions: [ctxBefore[0]] }, E)
    const up2 = upcoming(s).context
    const idx2 = up2.findIndex((c) => c.smartUid === firstPick.smartUid)
    expect(idx2).toBe(up.findIndex((c) => c.smartUid === firstPick.smartUid) - 1)

    const jumpTo = up2.filter((c) => c.smartUid == null)[5].position
    const j = reduce(s, { type: 'jumpToContext', position: jumpTo }, E)
    expect(j.smartQ.every((e) => e.after >= jumpTo)).toBe(true)

    const removed = reduce(s, { type: 'removeSmart', uids: [firstPick.smartUid!] }, E)
    expect(upcoming(removed).context.some((c) => c.smartUid === firstPick.smartUid)).toBe(false)

    const second = up2.filter((c) => c.smartUid != null)[1]
    const played = reduce(s, { type: 'jumpToSmart', uid: second.smartUid! }, E)
    expect(cur(played)).toBe(second.trackId)
    expect(played.current!.origin).toBe('smart')
    expect(played.smartQ.some((e) => e.item.uid === firstPick.smartUid)).toBe(false)
  })

  it('never adds songs from the context or twice; repeat-all drops old picks', () => {
    let s = smartOn()
    const before = s.smartQ.length
    s = reduce(s, { type: 'addSmart', trackIds: [1, 2, 90] }, E)
    expect(s.smartQ.length).toBe(before)
    s = run(s, [{ type: 'setRepeat', mode: 'all' }, ...N(40)])
    expect(s.smartQ.length).toBeLessThan(before)
  })
})
