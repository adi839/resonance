import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFile } from 'music-metadata'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TagChanges, TagStamp } from '@shared/tags'
import { asTagError, readTagFile, writeTagFile } from '../tags/tagFile'
import type { TagsReadOutcome } from '../workers/tagsProtocol'
import { TagCallError, TagEditorService, type TagsBackend } from './tagEditor'

/* hand-built MP3 (ID3v2.4 + silent MPEG frames), written into this test's temp folder */
const syncsafe = (v: number): Buffer => Buffer.from([(v >> 21) & 0x7f, (v >> 14) & 0x7f, (v >> 7) & 0x7f, v & 0x7f])
const frame = (id: string, s: string): Buffer => {
  const data = Buffer.concat([Buffer.from([3]), Buffer.from(s, 'utf8')])
  return Buffer.concat([Buffer.from(id, 'latin1'), syncsafe(data.length), Buffer.from([0, 0]), data])
}
function mp3(title: string): Buffer {
  const body = Buffer.concat([frame('TIT2', title), frame('TPE1', 'Kito & Mara'), frame('TALB', 'Neon Coast'), Buffer.alloc(128)])
  const tag = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0]), syncsafe(body.length), body])
  const audio = Buffer.alloc(417 * 8)
  for (let i = 0; i < 8; i++) audio.writeUInt32BE(0xfffb9064, i * 417)
  return Buffer.concat([tag, audio])
}

/** The worker's code, run in-process (the app runs it in src/main/workers/tags.worker.ts). */
const inProcess = (log: string[]): TagsBackend => ({
  read: async (paths) =>
    paths.map((p): TagsReadOutcome => {
      try {
        return { ok: true, ...readTagFile(p) }
      } catch (e) {
        const err = asTagError(e)
        return { ok: false, error: { code: err.code, message: err.message } }
      }
    }),
  write: async (path: string, changes: TagChanges, stamp: TagStamp) => {
    log.push(`start ${path.slice(-6)}`)
    try {
      return await writeTagFile(path, changes, stamp)
    } catch (e) {
      const err = asTagError(e)
      throw new TagCallError({ code: err.code, message: err.message })
    } finally {
      log.push(`end ${path.slice(-6)}`)
    }
  },
  stop: async () => {}
})

let dir: string
let paths: Map<number, string>
let rescans: string[][]
let log: string[]
let service: TagEditorService

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'resonance-tageditor-'))
  paths = new Map()
  for (const [id, name] of [
    [1, 'a1.mp3'],
    [2, 'b2.mp3'],
    [3, 'c3.mp3']
  ] as const) {
    const p = join(dir, name)
    writeFileSync(p, mp3(`Song ${id}`))
    paths.set(id, p)
  }
  rescans = []
  log = []
  service = new TagEditorService(inProcess(log), { pathOf: (id) => paths.get(id) ?? null, rescan: (p) => rescans.push(p) })
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('TagEditorService', () => {
  it('reads songs in the order asked, once each, and reports songs that are gone', async () => {
    const infos = await service.read([2, 9, 1, 2])
    expect(infos.map((i) => i.trackId)).toEqual([2, 9, 1])
    expect(infos[0]).toMatchObject({ error: null, values: { title: 'Song 2', artist: 'Kito & Mara' } })
    expect(infos[1]).toMatchObject({ path: null, error: { code: 'missing' } })
  })

  it('writes confirmed changes, reports the ones that failed, and rescans only what was written', async () => {
    const [one, two] = await service.read([1, 2])
    if (one.error || two.error) throw new Error('read failed')
    const result = await service.write([
      { trackId: 1, changes: { title: 'New One' }, stamp: one.stamp },
      { trackId: 2, changes: { title: 'New Two' }, stamp: { ...two.stamp, mtimeMs: two.stamp.mtimeMs - 10_000 } },
      { trackId: 3, changes: {}, stamp: { size: 0, mtimeMs: 0 } },
      { trackId: 9, changes: { title: 'x' }, stamp: { size: 0, mtimeMs: 0 } }
    ])
    expect(result.written).toEqual([1])
    expect(result.failed).toEqual([
      { trackId: 2, error: expect.objectContaining({ code: 'changed' }) },
      { trackId: 9, error: expect.objectContaining({ code: 'missing' }) }
    ])
    expect(rescans).toEqual([[paths.get(1)]])
    expect((await parseFile(paths.get(1)!)).common.title).toBe('New One')
    expect((await parseFile(paths.get(2)!)).common.title).toBe('Song 2')
  })

  it('writes one file at a time, even when two edits are confirmed at once', async () => {
    const infos = await service.read([1, 2, 3])
    const item = (k: number) => {
      const i = infos[k]
      if (i.error) throw new Error('read failed')
      return { trackId: i.trackId, changes: { album: `Album ${k}` }, stamp: i.stamp }
    }
    const [a, b] = await Promise.all([service.write([item(0), item(1)]), service.write([item(2)])])
    expect(a.written).toEqual([1, 2])
    expect(b.written).toEqual([3])
    expect(log).toEqual(['start a1.mp3', 'end a1.mp3', 'start b2.mp3', 'end b2.mp3', 'start c3.mp3', 'end c3.mp3'])
    expect(rescans).toEqual([[paths.get(1), paths.get(2)], [paths.get(3)]])
  })

  it('deletes an original that could not be deleted when it was moved aside, at the latest when the app quits', async () => {
    const aside = join(dir, 'a1.resonance-tmp-0badf00d.mp3')
    writeFileSync(aside, 'old bytes')
    const backend = inProcess(log)
    const s = new TagEditorService(
      { ...backend, write: async () => ({ leftover: aside }) },
      { pathOf: (id) => paths.get(id) ?? null, rescan: (p) => rescans.push(p) }
    )
    const r = await s.write([{ trackId: 1, changes: { title: 'x' }, stamp: { size: 1, mtimeMs: 1 } }])
    expect(r.written).toEqual([1])
    expect(existsSync(aside)).toBe(true) // tried again a few seconds later…
    await s.stop() // …and when the app quits
    expect(existsSync(aside)).toBe(false)
  })

  it('a backend that fails marks every song of the call', async () => {
    const broken = new TagEditorService(
      {
        read: async () => {
          throw new TagCallError({ code: 'failed', message: 'worker exited' })
        },
        write: async () => {
          throw new Error('boom')
        },
        stop: async () => {}
      },
      { pathOf: (id) => paths.get(id) ?? null, rescan: (p) => rescans.push(p) }
    )
    expect(await broken.read([1, 2])).toEqual([
      { trackId: 1, path: paths.get(1), error: { code: 'failed', message: 'worker exited' } },
      { trackId: 2, path: paths.get(2), error: { code: 'failed', message: 'worker exited' } }
    ])
    const r = await broken.write([{ trackId: 1, changes: { title: 'x' }, stamp: { size: 1, mtimeMs: 1 } }])
    expect(r).toEqual({ written: [], failed: [{ trackId: 1, error: { code: 'failed', message: 'boom' } }] })
    expect(rescans).toEqual([])
  })
})
