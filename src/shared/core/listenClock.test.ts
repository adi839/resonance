import { describe, expect, it } from 'vitest'
import { ListenClock } from './listenClock'

/** Drive the clock with samples every `step` ms of wall time. */
function run(clock: ListenClock, from: { pos: number; at: number }, ms: number, step = 250, playing = true): { pos: number; at: number } {
  let { pos, at } = from
  for (let t = 0; t < ms; t += step) {
    at += step
    if (playing) pos += step
    clock.sample(pos, at, playing)
  }
  return { pos, at }
}

describe('ListenClock', () => {
  it('adds normal playback', () => {
    const c = new ListenClock()
    c.sample(0, 1000, true)
    run(c, { pos: 0, at: 1000 }, 10_000)
    expect(c.ms).toBe(10_000)
    expect(c.lastHeardAt).toBe(11_000)
  })

  it('ignores seeks forward and backward', () => {
    const c = new ListenClock()
    c.sample(0, 0, true)
    let s = run(c, { pos: 0, at: 0 }, 5_000)
    c.sample(120_000, s.at + 250, true) // jumped ahead 115 s
    s = run(c, { pos: 120_000, at: s.at + 250 }, 5_000)
    c.sample(10_000, s.at + 250, true) // jumped back
    run(c, { pos: 10_000, at: s.at + 250 }, 2_000)
    expect(c.ms).toBe(12_000)
  })

  it('loses nothing on a seek when sampled just before it and rebased after', () => {
    const c = new ListenClock()
    c.sample(0, 0, true)
    c.sample(900, 900, true) // last periodic sample
    c.sample(1400, 1400, true) // just before the seek
    c.rebase(60_000, 1400, true)
    c.sample(60_500, 1900, true)
    expect(c.ms).toBe(1900)
  })

  it('adds nothing while paused, and only real progress across a sleep', () => {
    const c = new ListenClock()
    c.sample(0, 0, true)
    let s = run(c, { pos: 0, at: 0 }, 3_000)
    s = run(c, s, 60_000, 250, false)
    c.sample(s.pos, s.at, true)
    s = run(c, s, 1_000)
    // the machine slept for 2 h "while playing"; audio stopped, so the position moved only 400 ms
    c.sample(s.pos + 400, s.at + 2 * 3_600_000, true)
    expect(c.ms).toBe(4_400)
  })

  it('accepts a long gap when the progress matches (throttled timer)', () => {
    const c = new ListenClock()
    c.sample(0, 0, true)
    c.sample(60_000, 60_100, true)
    expect(c.ms).toBe(60_000)
  })

  it('adds a short tail on finish, capped, and nothing if paused', () => {
    const c = new ListenClock()
    c.sample(0, 0, true)
    c.sample(250, 250, true)
    expect(c.finish(400)).toBe(400)
    const d = new ListenClock()
    d.sample(0, 0, true)
    expect(d.finish(5_000)).toBe(300)
    const e = new ListenClock()
    e.sample(0, 0, false)
    expect(e.finish(5_000)).toBe(0)
    expect(e.lastHeardAt).toBe(0)
  })
})
