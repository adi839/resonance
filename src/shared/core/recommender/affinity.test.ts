import { describe, expect, it } from 'vitest'
import { eventWeight, groupAffinity, trackAffinity, type AffinityEvent } from './affinity'

const DAY = 86_400_000
const NOW = 1_800_000_000_000
const play = (trackId: number, daysAgo: number, pct = 1): AffinityEvent => ({ trackId, at: NOW - daysAgo * DAY, counted: true, outcome: pct >= 0.9 ? 'completed' : 'partial', earlySkip: false, pct })
const skip = (trackId: number, daysAgo: number, early = false): AffinityEvent => ({ trackId, at: NOW - daysAgo * DAY, counted: false, outcome: 'skipped', earlySkip: early, pct: 0.05 })

describe('eventWeight', () => {
  it('rewards plays by how much was heard and penalises skips, early ones harder', () => {
    expect(eventWeight(play(1, 0, 1))).toBe(1)
    expect(eventWeight(play(1, 0, 0.5))).toBe(0.75)
    expect(eventWeight(skip(1, 0))).toBe(-0.4)
    expect(eventWeight(skip(1, 0, true))).toBe(-1)
    expect(eventWeight({ counted: false, outcome: 'partial', earlySkip: false, pct: 0.02 })).toBe(0)
  })
})

describe('trackAffinity', () => {
  it('halves an event every 21 days', () => {
    const a = trackAffinity([play(1, 0)], NOW).get(1)!
    const b = trackAffinity([play(1, 21)], NOW).get(1)!
    expect(b / a).toBeCloseTo(0.5, 5)
  })

  it('uses no decay with an infinite half-life', () => {
    expect(trackAffinity([play(1, 400)], NOW, { halfLifeDays: Infinity }).get(1)).toBeCloseTo(1.4, 5)
  })

  it('scales by completion rate', () => {
    // two counted plays at pct 0.5 (partial) vs two completed plays
    const partial = trackAffinity([play(1, 0, 0.5), play(1, 0, 0.5)], NOW).get(1)!
    const full = trackAffinity([play(2, 0), play(2, 0)], NOW).get(2)!
    expect(partial).toBeCloseTo(1.5 * 0.6, 5)
    expect(full).toBeCloseTo(2 * 1.4, 5)
  })

  it('ranks a loved track above a skipped one, and skips can go negative', () => {
    const m = trackAffinity([play(1, 1), play(1, 3), skip(2, 1, true), skip(2, 2), play(2, 30, 0.6)], NOW)
    expect(m.get(1)!).toBeGreaterThan(0)
    expect(m.get(2)!).toBeLessThan(0)
  })

  it('adds likes and excludes hidden tracks', () => {
    const m = trackAffinity([play(1, 0), play(2, 0)], NOW, { liked: new Set([1, 3]), hidden: new Set([2]) })
    expect(m.get(1)!).toBeCloseTo((1 + 3) * 1.4, 5)
    expect(m.get(3)!).toBeCloseTo(1.8, 5) // liked, never played
    expect(m.get(2)).toBe(-Infinity)
  })
})

describe('groupAffinity', () => {
  it('sums square roots so one favourite beats many lukewarm tracks', () => {
    const tracks = new Map([[1, 16], [2, 1], [3, 1], [4, 1], [5, -4], [6, -Infinity]])
    const artistOf: Record<number, number[]> = { 1: [10], 2: [20], 3: [20], 4: [20], 5: [20], 6: [10] }
    const g = groupAffinity(tracks, (id) => artistOf[id])
    expect(g.get(10)).toBe(4)
    expect(g.get(20)).toBe(1) // 1 + 1 + 1 − 2
  })
})
