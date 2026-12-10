import { describe, expect, it } from 'vitest'
import { findActiveLine, fromSylt, hasLrcTimestamps, lineStartPosition, lyricTime, parseLrc, toLrc } from './lrc'

describe('parseLrc', () => {
  it('reads timestamps in every common form, including minutes past 59', () => {
    const p = parseLrc('[00:01]a\n[00:02.5]b\n[00:03.25]c\n[00:04.125]d\n[00:05:50]e\n[75:00.00]f')
    expect(p.synced).toBe(true)
    expect(p.lines.map((l) => [l.timeMs, l.text])).toEqual([
      [1000, 'a'],
      [2500, 'b'],
      [3250, 'c'],
      [4125, 'd'],
      [5500, 'e'],
      [4_500_000, 'f']
    ])
  })

  it('repeats a line for each of its timestamps and sorts lines out of order', () => {
    const p = parseLrc('[00:30.00]Verse\n[00:12.00][01:05.50]Chorus\n[00:20.00] [00:50.00]Bridge')
    expect(p.lines.map((l) => `${l.timeMs}:${l.text}`)).toEqual(['12000:Chorus', '20000:Bridge', '30000:Verse', '50000:Bridge', '65500:Chorus'])
  })

  it('reads ID tags and the offset, and leaves plain-lyric section headers alone', () => {
    const p = parseLrc('[ar: Kito & Mara]\n[ti:Night Drive]\n[length: 03:41]\n[offset:+500]\n[00:01.00]Go')
    expect(p.meta).toEqual({ ar: 'Kito & Mara', ti: 'Night Drive', length: '03:41' })
    expect(p.offsetMs).toBe(500)
    expect(parseLrc('[offset:-250]\n[00:01.00]x').offsetMs).toBe(-250)
    const plain = parseLrc('[Intro: Lumen]\nHello\n\n[Chorus]\nAgain')
    expect(plain.synced).toBe(false)
    expect(plain.plain).toBe('[Intro: Lumen]\nHello\n[Chorus]\nAgain')
  })

  it('applies the offset in the "+ = sooner" direction', () => {
    const p = parseLrc('[offset:+500]\n[00:10.00]one\n[00:20.00]two')
    // at 9.6 s the first line (10.0 s) is already showing because of the +0.5 s offset
    expect(findActiveLine(p.lines, lyricTime(9600, p.offsetMs, 0))).toBe(0)
    expect(findActiveLine(p.lines, lyricTime(9400, p.offsetMs, 0))).toBe(-1)
    // a user adjustment of −1 s delays it again
    expect(findActiveLine(p.lines, lyricTime(9600, p.offsetMs, -1000))).toBe(-1)
    expect(lineStartPosition(20000, p.offsetMs, -1000)).toBe(20500)
  })

  it('reads enhanced word timing with angle-bracket and mid-line tags', () => {
    const p = parseLrc('[00:12.00]<00:12.00>Hello <00:12.50>bright <00:13.10>world\n[00:15.00]Soft [00:15.40]voice\n[00:18.00]No words here')
    expect(p.hasWordTiming).toBe(true)
    expect(p.lines[0].text).toBe('Hello bright world')
    expect(p.lines[0].words).toEqual([
      { timeMs: 12000, text: 'Hello ' },
      { timeMs: 12500, text: 'bright ' },
      { timeMs: 13100, text: 'world' }
    ])
    expect(p.lines[1].words).toEqual([
      { timeMs: 15000, text: 'Soft ' },
      { timeMs: 15400, text: 'voice' }
    ])
    expect(p.lines[2].words).toBeUndefined()
  })

  it('shifts word times with a repeated line', () => {
    const p = parseLrc('[00:10.00][00:40.00]<00:10.00>la <00:10.50>la')
    expect(p.lines[1].words?.map((w) => w.timeMs)).toEqual([40000, 40500])
  })

  it('handles a BOM, CRLF, blank timed lines and untimed rows in a synced file', () => {
    const p = parseLrc('﻿[00:01.00]First\r\n[00:05.00]\r\nby somebody\r\n[00:09.00]Back')
    expect(p.lines.map((l) => l.text)).toEqual(['First', '', 'Back'])
    expect(p.plain).toBe('First\nBack')
  })

  it('treats text without timestamps as unsynced lyrics', () => {
    const p = parseLrc('Just words\nand more words\n')
    expect(p.synced).toBe(false)
    expect(p.lines).toEqual([])
    expect(p.plain).toBe('Just words\nand more words')
    expect(hasLrcTimestamps('a\n[00:01.00]b')).toBe(true)
    expect(hasLrcTimestamps('Just [words]')).toBe(false)
  })
})

describe('findActiveLine', () => {
  const lines = [{ timeMs: 1000 }, { timeMs: 2000 }, { timeMs: 2000 }, { timeMs: 5000 }]
  it('finds the last line at or before t by binary search', () => {
    expect(findActiveLine(lines, 0)).toBe(-1)
    expect(findActiveLine(lines, 1000)).toBe(0)
    expect(findActiveLine(lines, 1999)).toBe(0)
    expect(findActiveLine(lines, 2000)).toBe(2)
    expect(findActiveLine(lines, 99999)).toBe(3)
    expect(findActiveLine([], 5)).toBe(-1)
  })
})

describe('fromSylt', () => {
  it('keeps one entry per line as lines', () => {
    expect(fromSylt([{ text: 'Two', timestamp: 2000 }, { text: 'One', timestamp: 1000 }, { text: 'untimed' }])).toEqual([
      { timeMs: 1000, text: 'One' },
      { timeMs: 2000, text: 'Two' }
    ])
  })

  it('groups word entries into lines at the line breaks', () => {
    const lines = fromSylt([
      { text: 'Hello ', timestamp: 1000 },
      { text: 'world', timestamp: 1400 },
      { text: '\nSecond ', timestamp: 3000 },
      { text: 'line', timestamp: 3500 }
    ])
    expect(lines.map((l) => l.text)).toEqual(['Hello world', 'Second line'])
    expect(lines[1]).toEqual({ timeMs: 3000, text: 'Second line', words: [{ timeMs: 3000, text: 'Second ' }, { timeMs: 3500, text: 'line' }] })
  })
})

describe('toLrc', () => {
  it('round-trips lines, words, tags and offset', () => {
    const src = '[ar:Lumen]\n[offset:+120]\n[00:01.50]Plain line\n[00:04.00]<00:04.00>Word <00:04.25>timed\n[00:07.00]'
    const p = parseLrc(src)
    const again = parseLrc(toLrc(p.lines, p.meta, p.offsetMs))
    expect(again.lines).toEqual(p.lines)
    expect(again.meta).toEqual(p.meta)
    expect(again.offsetMs).toBe(120)
  })
})
