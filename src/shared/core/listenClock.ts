/**
 * Measures how much of a track was actually heard (D35: seeking does not count as listening).
 * Fed with samples of the playback position (periodically and at play / pause / seek / track change).
 * Between two samples only forward progress that the wall clock can account for is added, so:
 *  - a seek forward (position jumps further than time passed) adds nothing;
 *  - a seek backward (position goes down) adds nothing;
 *  - a stall or the machine sleeping (time passes, position doesn't) adds only what really played.
 * Samples need not be regular: a long gap with matching progress (e.g. a throttled timer) is fine.
 */
export class ListenClock {
  ms = 0
  /** wall time of the last sample that found audio playing (0 = never) */
  lastHeardAt = 0
  private lastPos: number | null = null
  private lastAt = 0

  /** Tolerance for timer and clock jitter between position and wall time. */
  static readonly SLACK_MS = 250
  /** At most this much is added for the time since the last sample when the track ends without a final position. */
  static readonly TAIL_MS = 300

  /** `playing` = audio is running right now. */
  sample(posMs: number, nowMs: number, playing: boolean): void {
    if (this.lastPos != null) {
      const dPos = posMs - this.lastPos
      const dWall = nowMs - this.lastAt
      if (dPos > 0 && dWall > 0 && dPos <= dWall + ListenClock.SLACK_MS) {
        this.ms += dPos
        this.lastHeardAt = nowMs
      }
    }
    if (playing && !this.lastHeardAt) this.lastHeardAt = nowMs
    this.lastPos = playing ? posMs : null
    this.lastAt = nowMs
  }

  /** The playhead jumped (seek): start measuring again from `posMs`. Sample just before the jump. */
  rebase(posMs: number, nowMs: number, playing: boolean): void {
    this.lastPos = playing ? posMs : null
    this.lastAt = nowMs
  }

  /** The track is over (possibly already replaced by the next one). Returns the total heard, in ms. */
  finish(nowMs: number): number {
    if (this.lastPos != null) {
      const tail = Math.max(0, Math.min(nowMs - this.lastAt, ListenClock.TAIL_MS))
      if (tail > 0) {
        this.ms += tail
        this.lastHeardAt = nowMs
      }
    }
    this.lastPos = null
    return Math.round(this.ms)
  }
}
