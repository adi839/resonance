import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PRESSES, PRESS_WINDOW_MS, PressCounter, pressesMean } from './pressCounter'

describe('PressCounter (one button, several presses)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const make = () => {
    const done = vi.fn()
    return { done, counter: new PressCounter<string>(done) }
  }

  it('one press is reported once the window passes, not before', () => {
    const { done, counter } = make()
    counter.press('pause')
    vi.advanceTimersByTime(PRESS_WINDOW_MS - 1)
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(done).toHaveBeenCalledExactlyOnceWith(1, 'pause')
  })

  it('presses close together are one series; it is reported with the first press', () => {
    const { done, counter } = make()
    counter.press('pause')
    vi.advanceTimersByTime(PRESS_WINDOW_MS - 50)
    counter.press('pause')
    vi.advanceTimersByTime(PRESS_WINDOW_MS - 50) // the window restarted with the second press
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(50)
    expect(done).toHaveBeenCalledExactlyOnceWith(2, 'pause')
  })

  it('the third press ends the series at once: nothing means more than three', () => {
    const { done, counter } = make()
    counter.press('a')
    counter.press('b')
    counter.press('c')
    expect(done).toHaveBeenCalledExactlyOnceWith(MAX_PRESSES, 'a')
    vi.advanceTimersByTime(5000)
    expect(done).toHaveBeenCalledOnce()
  })

  it('presses far apart are separate series', () => {
    const { done, counter } = make()
    counter.press('x')
    vi.advanceTimersByTime(PRESS_WINDOW_MS)
    counter.press('y')
    vi.advanceTimersByTime(PRESS_WINDOW_MS)
    expect(done.mock.calls).toEqual([
      [1, 'x'],
      [1, 'y']
    ])
  })

  it('a fourth press starts a new series after three', () => {
    const { done, counter } = make()
    for (const p of ['a', 'b', 'c', 'd']) counter.press(p)
    vi.advanceTimersByTime(PRESS_WINDOW_MS)
    expect(done.mock.calls).toEqual([
      [3, 'a'],
      [1, 'd']
    ])
  })

  it('cancel drops a waiting series', () => {
    const { done, counter } = make()
    counter.press('x')
    counter.cancel()
    vi.advanceTimersByTime(5000)
    expect(done).not.toHaveBeenCalled()
    counter.press('y')
    vi.advanceTimersByTime(PRESS_WINDOW_MS)
    expect(done).toHaveBeenCalledExactlyOnceWith(1, 'y')
  })
})

describe('pressesMean', () => {
  it('one is the press, two next, three (or more) previous', () => {
    expect([1, 2, 3, 4].map(pressesMean)).toEqual(['press', 'next', 'prev', 'prev'])
    expect(pressesMean(0)).toBe('press')
  })
})
