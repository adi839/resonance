/**
 * Headsets with one button (D232): many send only "play/pause" for every press. Counting the presses that come
 * close together lets one button do three things: one press is the press itself, two skip to the next song,
 * three go back. Pure and timer-injected, so it is tested without waiting.
 */

/** How long after a press the next one still counts as part of the same series. */
export const PRESS_WINDOW_MS = 350

/** Three presses are the most that mean something, so the third one doesn't wait. */
export const MAX_PRESSES = 3

export interface PressTimers {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const realTimers: PressTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

export class PressCounter<T> {
  private count = 0
  private first: T | null = null
  private handle: unknown = null

  /** `done(presses, first)`: the series ended; `first` is what the first press was. */
  constructor(
    private readonly done: (presses: number, first: T) => void,
    private readonly windowMs = PRESS_WINDOW_MS,
    private readonly timers: PressTimers = realTimers
  ) {}

  press(what: T): void {
    if (this.count === 0) this.first = what
    this.count++
    this.stopTimer()
    if (this.count >= MAX_PRESSES) this.flush()
    else this.handle = this.timers.set(() => this.flush(), this.windowMs)
  }

  /** Drop a series that is waiting (the setting was turned off). */
  cancel(): void {
    this.stopTimer()
    this.count = 0
    this.first = null
  }

  private stopTimer(): void {
    if (this.handle != null) this.timers.clear(this.handle)
    this.handle = null
  }

  private flush(): void {
    this.stopTimer()
    const n = this.count
    const first = this.first
    this.count = 0
    this.first = null
    if (first !== null && n > 0) this.done(n, first)
  }
}

/** What a series of presses does: one is the press itself, two the next song, three the previous one. */
export function pressesMean(presses: number): 'press' | 'next' | 'prev' {
  return presses <= 1 ? 'press' : presses === 2 ? 'next' : 'prev'
}
