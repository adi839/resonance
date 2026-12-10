/**
 * LRC lyrics (brief §F, RESEARCH "Synced lyrics"): parse, look up the active line / word, and write back.
 *
 * Handles several timestamps per line (`[00:12.00][01:30.50]Chorus`), the `mm:ss`, `mm:ss.x(x)(x)` and
 * `mm:ss:xx` forms (minutes may exceed 59), the `[offset:±ms]` tag, enhanced word timing (`<mm:ss.xx>` or
 * mid-line `[mm:ss.xx]`), a BOM, CRLF, blank timed lines (instrumental gaps), lines out of order, and plain
 * text with no timestamps (→ unsynced).
 *
 * Times are kept as written; the offset is returned separately. `[offset:+500]` means the lyrics should show
 * 500 ms *sooner*, so a line is active once `position + offsetMs >= line.timeMs` (`lyricTime()` below).
 */

export interface LrcWord {
  timeMs: number
  text: string
}

export interface LrcLine {
  timeMs: number
  text: string
  /** word / syllable timing (enhanced LRC or SYLT), when present; joined, the texts equal `text` */
  words?: LrcWord[]
}

export interface ParsedLyrics {
  /** `[ar:]`, `[ti:]`, `[al:]`, `[by:]`, `[length:]`… keys lower-cased */
  meta: Record<string, string>
  offsetMs: number
  synced: boolean
  /** synced lines sorted by time (empty when unsynced) */
  lines: LrcLine[]
  /** the text without any tags, one lyric line per line (for unsynced display and search) */
  plain: string
  hasWordTiming: boolean
}

const TIME = String.raw`(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?`
const LEADING_TIME = new RegExp(String.raw`^\[${TIME}\]`)
const ANY_TIME_TAG = new RegExp(String.raw`[<[]${TIME}[>\]]`, 'g')
/** Only the known ID tags: "[Intro: Someone]" in plain lyrics is a lyric line, not metadata. */
const META_TAG = /^\[(ar|ti|al|au|by|length|offset|re|ve|tool|la|lang|version|id|hash|#)\s*:(.*)\]\s*$/i
const HAS_TIMESTAMP = new RegExp(String.raw`^\s*\[${TIME}\]`, 'm')

function toMs(min: string, sec: string, frac: string | undefined): number {
  const f = frac ? Math.round(Number(`0.${frac}`) * 1000) : 0
  return Number(min) * 60000 + Number(sec) * 1000 + f
}

/** True when the text has at least one line starting with an LRC timestamp (LRC stored in a plain-lyrics tag). */
export function hasLrcTimestamps(text: string): boolean {
  return HAS_TIMESTAMP.test(text)
}

/** Split the text after the leading timestamps into words when it carries inline time tags. */
function parseWords(body: string, lineTime: number): { text: string; words?: LrcWord[] } {
  ANY_TIME_TAG.lastIndex = 0
  if (!ANY_TIME_TAG.test(body)) return { text: body.trim() }
  ANY_TIME_TAG.lastIndex = 0
  const words: LrcWord[] = []
  let at = lineTime
  let last = 0
  let m: RegExpExecArray | null
  while ((m = ANY_TIME_TAG.exec(body))) {
    const seg = body.slice(last, m.index)
    if (seg) words.push({ timeMs: at, text: seg })
    at = toMs(m[1], m[2], m[3])
    last = m.index + m[0].length
  }
  const tail = body.slice(last)
  if (tail) words.push({ timeMs: at, text: tail })
  // trim the line ends without touching inner spacing
  if (words.length) {
    words[0].text = words[0].text.replace(/^\s+/, '')
    words[words.length - 1].text = words[words.length - 1].text.replace(/\s+$/, '')
  }
  const kept = words.filter((w) => w.text.length > 0)
  const text = kept.map((w) => w.text).join('')
  return kept.length > 1 || (kept.length === 1 && kept[0].timeMs !== lineTime) ? { text, words: kept } : { text }
}

export function parseLrc(input: string): ParsedLyrics {
  const text = input.replace(/^﻿/, '')
  const rows = text.split(/\r\n|\r|\n/)
  const meta: Record<string, string> = {}
  const lines: (LrcLine & { order: number })[] = []
  const plainRows: string[] = []
  let offsetMs = 0
  let order = 0

  for (const raw of rows) {
    const row = raw.trim()
    if (!row) continue
    // leading timestamps (one or several)
    const times: number[] = []
    let rest = row
    let m: RegExpExecArray | null
    while ((m = LEADING_TIME.exec(rest))) {
      times.push(toMs(m[1], m[2], m[3]))
      rest = rest.slice(m[0].length)
      const next = rest.trimStart()
      if (LEADING_TIME.test(next)) rest = next
    }
    if (times.length) {
      const { text: lineText, words } = parseWords(rest, times[0])
      for (const t of times) {
        // a repeated line shifts its word times with it
        const shifted = words && t !== times[0] ? words.map((w) => ({ timeMs: w.timeMs - times[0] + t, text: w.text })) : words
        lines.push({ timeMs: t, text: lineText, ...(shifted ? { words: shifted } : {}), order: order++ })
      }
      if (lineText) plainRows.push(lineText)
      continue
    }
    const tag = META_TAG.exec(row)
    if (tag) {
      const key = tag[1].toLowerCase()
      const value = tag[2].trim()
      if (key === 'offset') {
        const n = Number(value.replace(/^\+/, ''))
        if (Number.isFinite(n)) offsetMs = Math.round(n)
      } else meta[key] = value
      continue
    }
    plainRows.push(row)
  }

  const synced = lines.length > 0
  lines.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order)
  const out: LrcLine[] = lines.map(({ order: _order, ...l }) => l)
  // an unsynced file keeps its stray text; a synced one ignores untimed rows (comments, credits)
  const plain = synced ? out.filter((l) => l.text).map((l) => l.text).join('\n') : plainRows.join('\n')
  return { meta, offsetMs: synced ? offsetMs : 0, synced, lines: synced ? out : [], plain, hasWordTiming: out.some((l) => !!l.words) }
}

/** Index of the line active at `t` (already shifted with `lyricTime`), or -1 before the first line. Binary search. */
export function findActiveLine(lines: readonly { timeMs: number }[], t: number): number {
  let lo = 0
  let hi = lines.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].timeMs <= t) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/** Playback position → lyric clock: file offset and the user's adjustment both use "+ = lyrics sooner". */
export function lyricTime(positionMs: number, fileOffsetMs: number, userOffsetMs: number): number {
  return positionMs + fileOffsetMs + userOffsetMs
}

/** The playback position at which a line starts (for click-to-seek). */
export function lineStartPosition(lineTimeMs: number, fileOffsetMs: number, userOffsetMs: number): number {
  return Math.max(0, lineTimeMs - fileOffsetMs - userOffsetMs)
}

/**
 * ID3 SYLT entries (ms timestamps) → lines. Taggers store either one entry per line, or one per word with the
 * line breaks inside the texts ("\nword"); both are handled.
 */
export function fromSylt(items: readonly { text: string; timestamp?: number }[]): LrcLine[] {
  const timed = items.filter((i) => typeof i.timestamp === 'number' && Number.isFinite(i.timestamp))
  if (!timed.length) return []
  const breaks = timed.some((i, k) => k > 0 && /^[\r\n]/.test(i.text)) || timed.some((i) => /[\r\n]$/.test(i.text))
  if (!breaks) return timed.map((i) => ({ timeMs: i.timestamp!, text: i.text.trim() })).sort((a, b) => a.timeMs - b.timeMs)
  const lines: LrcLine[] = []
  let words: LrcWord[] = []
  const flush = (): void => {
    if (!words.length) return
    words[0].text = words[0].text.replace(/^\s+/, '')
    words[words.length - 1].text = words[words.length - 1].text.replace(/\s+$/, '')
    const kept = words.filter((w) => w.text)
    const text = kept.map((w) => w.text).join('')
    lines.push(kept.length > 1 ? { timeMs: kept[0]?.timeMs ?? words[0].timeMs, text, words: kept } : { timeMs: words[0].timeMs, text })
    words = []
  }
  for (const i of timed) {
    const startsLine = /^[\r\n]/.test(i.text)
    if (startsLine) flush()
    words.push({ timeMs: i.timestamp!, text: i.text.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, '') })
    if (/[\r\n]$/.test(i.text)) flush()
  }
  flush()
  return lines.sort((a, b) => a.timeMs - b.timeMs)
}

function stamp(ms: number): string {
  const t = Math.max(0, Math.round(ms / 10))
  const min = Math.floor(t / 6000)
  const sec = Math.floor((t % 6000) / 100)
  const cs = t % 100
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

/** Lines → LRC text (enhanced when words are timed), with optional ID tags first. */
export function toLrc(lines: readonly LrcLine[], meta: Record<string, string | undefined> = {}, offsetMs = 0): string {
  const out: string[] = []
  for (const [k, v] of Object.entries(meta)) if (v) out.push(`[${k}:${v.replace(/[\r\n\]]/g, ' ')}]`)
  if (offsetMs) out.push(`[offset:${offsetMs > 0 ? '+' : ''}${offsetMs}]`)
  for (const l of lines) {
    const body = l.words?.length ? l.words.map((w) => `<${stamp(w.timeMs)}>${w.text}`).join('') : l.text
    out.push(`[${stamp(l.timeMs)}]${body}`)
  }
  return out.join('\n') + '\n'
}
