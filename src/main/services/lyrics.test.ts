import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFile } from 'music-metadata'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestDb, type TestDb } from '../db/testDb'
import type { LrclibClient, LrclibRecord } from '../net/lrclib'
import { NetError } from '../net/netClient'
import { ERROR_RETRY_MS, LyricsService } from './lyrics'
import { localLyrics, readEmbeddedLyrics, sidecarPaths } from './lyricsLocal'

/* ───────── tiny MP3 builder: ID3v2.4 tag (UTF-8 frames) + a few silent MPEG-1 Layer III frames ───────── */
const syncsafe = (n: number): Buffer => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f])
const frame = (id: string, data: Buffer): Buffer => Buffer.concat([Buffer.from(id, 'latin1'), syncsafe(data.length), Buffer.from([0, 0]), data])
const text = (id: string, s: string): Buffer => frame(id, Buffer.concat([Buffer.from([3]), Buffer.from(s, 'utf8')]))
const uslt = (s: string): Buffer => frame('USLT', Buffer.concat([Buffer.from([3]), Buffer.from('eng', 'latin1'), Buffer.from([0]), Buffer.from(s, 'utf8')]))
function sylt(entries: [string, number][]): Buffer {
  const parts = [Buffer.from([3]), Buffer.from('eng', 'latin1'), Buffer.from([2, 1]), Buffer.from([0])]
  for (const [t, ms] of entries) {
    const ts = Buffer.alloc(4)
    ts.writeUInt32BE(ms)
    parts.push(Buffer.from(t, 'utf8'), Buffer.from([0]), ts)
  }
  return frame('SYLT', Buffer.concat(parts))
}
function mp3(frames: Buffer[]): Buffer {
  const body = Buffer.concat(frames)
  const tag = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0]), syncsafe(body.length), body])
  const audio = Buffer.alloc(417 * 6)
  for (let i = 0; i < 6; i++) audio.writeUInt32BE(0xfffb9064, i * 417)
  return Buffer.concat([tag, audio])
}

const LRC = '[ar:Kito & Mara]\n[offset:+200]\n[00:01.00]First line\n[00:03.50]<00:03.50>Second <00:04.00>line\n'
const rec = (o: Partial<LrclibRecord> = {}): LrclibRecord => ({
  id: 77,
  trackName: 'Night Drive',
  artistName: 'Kito & Mara',
  albumName: 'Neon Coast',
  duration: 180,
  instrumental: false,
  plainLyrics: 'Online one\nOnline two',
  syncedLyrics: '[00:02.00]Online one\n[00:05.00]Online two',
  ...o
})

let dir: string
let t: TestDb
let now: number
let online: boolean
let save: boolean
let texts: [number, string | null][]
let finds: number
let answer: () => Promise<LrclibRecord | null>

function service(): LyricsService {
  const lrclib = {
    find: () => {
      finds++
      return answer()
    }
  } as unknown as LrclibClient
  return new LyricsService(t.db, { onlineLyrics: () => online, saveLrcFiles: () => save, lrclib, onText: (id, s) => texts.push([id, s]), now: () => now })
}

/** a library track whose file is `name` in the temp folder (written when content is given) */
let albumId: number | null = null
function trackAt(name: string, content?: Buffer): number {
  albumId ??= t.album('Neon Coast', 'Kito & Mara')
  const id = t.track('Night Drive', 'Kito & Mara', albumId)
  const path = join(dir, name)
  if (content) writeFileSync(path, content)
  t.db.prepare('UPDATE tracks SET path = ?, updated_at = 1000 WHERE id = ?').run(path, id)
  return id
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'resonance-lyrics-'))
  t = makeTestDb()
  albumId = null
  now = 1_000_000
  online = true
  save = false
  texts = []
  finds = 0
  answer = () => Promise.resolve(rec())
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('readEmbeddedLyrics', () => {
  it('reads LRC stored in USLT, SYLT with ms timestamps, and plain USLT', async () => {
    writeFileSync(join(dir, 'a.mp3'), mp3([text('TIT2', 'A'), uslt(LRC)]))
    writeFileSync(join(dir, 'b.mp3'), mp3([text('TIT2', 'B'), sylt([['Hello', 1000], ['World', 2500]])]))
    writeFileSync(join(dir, 'c.mp3'), mp3([text('TIT2', 'C'), uslt('Just words\r\nno times')]))
    writeFileSync(join(dir, 'd.mp3'), mp3([text('TIT2', 'D')]))
    expect(await readEmbeddedLyrics(join(dir, 'a.mp3'))).toMatchObject({ source: 'embedded_lrc', lrc: LRC })
    const b = await readEmbeddedLyrics(join(dir, 'b.mp3'))
    expect(b.source).toBe('sylt')
    expect(b.lrc).toBe('[00:01.00]Hello\n[00:02.50]World\n')
    expect(await readEmbeddedLyrics(join(dir, 'c.mp3'))).toEqual({ source: 'uslt', lrc: null, plain: 'Just words\nno times' })
    expect(await readEmbeddedLyrics(join(dir, 'd.mp3'))).toEqual({ source: null, lrc: null, plain: null })
    expect(await readEmbeddedLyrics(join(dir, 'nope.mp3'))).toEqual({ source: null, lrc: null, plain: null })
  })
})

describe('localLyrics (what the scanner stores)', () => {
  it('prefers a sidecar, then LRC in tags, then plain tags; trusts the directory listing about sidecars', async () => {
    const path = join(dir, 'song.mp3')
    writeFileSync(path, mp3([uslt('Plain words')]))
    const meta = await parseFile(path)
    expect(await localLyrics(path, meta)).toEqual({ source: 'uslt', synced: null, plain: 'Plain words', hasWordTiming: false })
    writeFileSync(sidecarPaths(path)[0], LRC)
    expect(await localLyrics(path, meta)).toEqual({ source: 'lrc_file', synced: LRC, plain: 'First line\nSecond line', hasWordTiming: true })
    expect((await localLyrics(path, meta, false))?.source).toBe('uslt')
    expect(await localLyrics(path, null, false)).toBeNull()

    const tagged = join(dir, 'tagged.mp3')
    writeFileSync(tagged, mp3([uslt(LRC)]))
    expect(await localLyrics(tagged, await parseFile(tagged), false)).toMatchObject({ source: 'embedded_lrc', plain: 'First line\nSecond line', hasWordTiming: true })
  })
})

describe('LyricsService', () => {
  it('prefers a sidecar .lrc over tags and LRCLIB, and re-reads it every time', async () => {
    const id = trackAt('song.mp3', mp3([uslt('[00:09.00]embedded')]))
    writeFileSync(sidecarPaths(join(dir, 'song.mp3'))[0], LRC)
    const s = service()
    const r = await s.get(id)
    expect(r).toMatchObject({ source: 'lrc_file', synced: true, offsetMs: 200, hasWordTiming: true, miss: null })
    expect(r.lines.map((l) => l.text)).toEqual(['First line', 'Second line'])
    expect(finds).toBe(0)
    expect(texts).toEqual([[id, 'First line\nSecond line']])
    writeFileSync(sidecarPaths(join(dir, 'song.mp3'))[0], '[00:01.00]Edited')
    expect((await s.get(id)).lines[0].text).toBe('Edited')
  })

  it('uses embedded synced lyrics before going online, and caches them per file version', async () => {
    const id = trackAt('song.mp3', mp3([sylt([['Tagged', 1500]])]))
    const s = service()
    expect(await s.get(id)).toMatchObject({ source: 'sylt', synced: true })
    writeFileSync(join(dir, 'song.mp3'), mp3([])) // tags gone, but the file version (updated_at) is unchanged
    expect((await s.get(id)).source).toBe('sylt')
    t.db.prepare('UPDATE tracks SET updated_at = ? WHERE id = ?').run(now + 1, id) // rescanned: re-read
    now += 10
    expect((await s.get(id)).source).toBe('lrclib')
    expect(finds).toBe(1)
  })

  it('fetches from LRCLIB once, then serves the cached row', async () => {
    const id = trackAt('song.mp3', mp3([]))
    const s = service()
    const r = await s.get(id)
    expect(r).toMatchObject({ source: 'lrclib', synced: true, plain: 'Online one\nOnline two', miss: null })
    await s.get(id)
    expect(finds).toBe(1)
    await s.refetch(id)
    expect(finds).toBe(2)
  })

  it('with online lyrics off: no request, miss "offline", plain tags shown; asks LRCLIB once they are on', async () => {
    online = false
    const id = trackAt('song.mp3', mp3([uslt('Plain words')]))
    const s = service()
    expect(await s.get(id)).toMatchObject({ source: 'uslt', synced: false, plain: 'Plain words', miss: 'offline' })
    expect(await s.get(id)).toMatchObject({ miss: 'offline' })
    expect(finds).toBe(0)
    online = true
    expect(await s.get(id)).toMatchObject({ source: 'lrclib', synced: true })
    expect(finds).toBe(1)
  })

  it('keeps embedded plain lyrics when LRCLIB has nothing synced, and retries a miss only after 7 days', async () => {
    answer = () => Promise.resolve(null)
    const id = trackAt('song.mp3', mp3([uslt('Plain words')]))
    const s = service()
    expect(await s.get(id)).toMatchObject({ source: 'uslt', plain: 'Plain words', miss: 'not_found' })
    now += 6 * 86_400_000
    await s.get(id)
    expect(finds).toBe(1)
    now += 2 * 86_400_000
    await s.get(id)
    expect(finds).toBe(2)
  })

  it('reports instrumental tracks and network errors, retrying errors after 10 minutes', async () => {
    const a = trackAt('a.mp3', mp3([]))
    const b = trackAt('b.mp3', mp3([]))
    const s = service()
    answer = () => Promise.resolve(rec({ syncedLyrics: null, plainLyrics: null, instrumental: true }))
    expect(await s.get(a)).toMatchObject({ instrumental: true, miss: null, source: 'lrclib' })
    answer = () => Promise.reject(new NetError('timed out'))
    expect(await s.get(b)).toMatchObject({ source: null, miss: 'error' })
    await s.get(b)
    expect(finds).toBe(2)
    now += ERROR_RETRY_MS + 1
    answer = () => Promise.resolve(rec())
    expect(await s.get(b)).toMatchObject({ source: 'lrclib', miss: null })
  })

  it('keeps the user offset across refetches, even when set before the first lookup', async () => {
    const id = trackAt('song.mp3', mp3([]))
    const s = service()
    s.setOffset(id, -400)
    expect((await s.get(id)).userOffsetMs).toBe(-400)
    s.setOffset(id, 300)
    expect((await s.refetch(id)).userOffsetMs).toBe(300)
  })

  it('saves LRCLIB lyrics as a sidecar only when allowed, and never overwrites a file', async () => {
    const id = trackAt('song.mp3', mp3([]))
    const lrc = sidecarPaths(join(dir, 'song.mp3'))[0]
    await service().get(id)
    await new Promise((r) => setTimeout(r, 30))
    expect(existsSync(lrc)).toBe(false)

    save = true
    const id2 = trackAt('other.mp3', mp3([]))
    await service().get(id2)
    await new Promise((r) => setTimeout(r, 30))
    const written = readFileSync(sidecarPaths(join(dir, 'other.mp3'))[0], 'utf8')
    expect(written).toContain('[ti:Night Drive]')
    expect(written).toContain('[00:02.00]Online one')

    writeFileSync(lrc, 'mine')
    t.db.prepare('DELETE FROM lyrics WHERE track_id = ?').run(id)
    await service().refetch(id)
    expect(readFileSync(lrc, 'utf8')).toBe('mine')
  })

  it('shares one lookup between concurrent requests', async () => {
    const id = trackAt('song.mp3', mp3([]))
    const s = service()
    await Promise.all([s.get(id), s.get(id), s.get(id)])
    expect(finds).toBe(1)
  })
})
