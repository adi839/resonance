import { describe, expect, it } from 'vitest'
import { classify, countThreshold } from './playClassifier'

const c = (msListened: number, durationMs: number, endReason: Parameters<typeof classify>[0]['endReason']) => classify({ msListened, durationMs, endReason })

describe('countThreshold', () => {
  it('is 30 s, or half of a track shorter than a minute', () => {
    expect(countThreshold(240_000)).toBe(30_000)
    expect(countThreshold(40_000)).toBe(20_000)
    expect(countThreshold(0)).toBe(30_000)
  })
})

describe('classify', () => {
  it('counts a play once 30 s were heard', () => {
    expect(c(29_999, 200_000, 'next')).toMatchObject({ counted: false, outcome: 'skipped', earlySkip: false })
    expect(c(30_000, 200_000, 'next')).toMatchObject({ counted: true, outcome: 'partial' })
  })

  it('uses half the duration for short tracks', () => {
    expect(c(10_000, 20_000, 'next').counted).toBe(true)
    expect(c(9_999, 20_000, 'next')).toMatchObject({ counted: false, outcome: 'skipped', earlySkip: true })
  })

  it('marks skips under 10 s as early skips', () => {
    expect(c(4_000, 200_000, 'next')).toMatchObject({ outcome: 'skipped', earlySkip: true })
    expect(c(12_000, 200_000, 'prev')).toMatchObject({ outcome: 'skipped', earlySkip: false })
    expect(c(500, 200_000, 'select')).toMatchObject({ outcome: 'skipped', earlySkip: true })
  })

  it('completes on a natural end or 90 % heard', () => {
    expect(c(200_000, 200_000, 'ended')).toMatchObject({ counted: true, outcome: 'completed', pct: 1 })
    expect(c(181_000, 200_000, 'next').outcome).toBe('completed')
    expect(c(150_000, 200_000, 'next').outcome).toBe('partial')
  })

  it('does not complete a track that was seeked to the end', () => {
    // natural end, but only 3 s were actually heard
    expect(c(3_000, 200_000, 'ended')).toMatchObject({ counted: false, outcome: 'partial', earlySkip: false })
  })

  it('treats stop and quit before the threshold as partial, not skips', () => {
    expect(c(5_000, 200_000, 'stop')).toMatchObject({ outcome: 'partial', earlySkip: false })
    expect(c(5_000, 200_000, 'quit')).toMatchObject({ outcome: 'partial', earlySkip: false })
  })

  it('clamps pct and ignores negative time', () => {
    expect(c(250_000, 200_000, 'ended').pct).toBe(1)
    expect(c(-5, 200_000, 'next')).toMatchObject({ counted: false, pct: 0 })
  })
})
