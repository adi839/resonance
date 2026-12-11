import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FreeDownloadsStatus } from '@shared/freeDownloads'
import { makeTestDb } from '../db/testDb'
import { CcMixterClient } from '../net/ccmixter'
import { InternetArchiveClient } from '../net/internetArchive'
import { NetClient, type FetchFn } from '../net/netClient'
import { FreeDownloadService, searchArtist, type Placeholder } from './freeDownloads'

/** An MPEG-1 Layer III stream of silent frames, about two seconds: real audio for the verify step. */
function mp3(frames = 80): Buffer {
  const buf = Buffer.alloc(417 * frames)
  for (let i = 0; i < frames; i++) buf.writeUInt32BE(0xfffb9064, i * 417)
  return buf
}

const SONG = mp3()
const CC_BY = 'http://creativecommons.org/licenses/by/4.0/'

/** The two sources, served locally: a netlabel release by Free Signal and a ccMixter upload by Kara Vale. */
function sources(o: { download?: (file: string) => { status?: number; body?: Buffer; url?: string }; iaDown?: boolean } = {}) {
  const urls: string[] = []
  const fetch: FetchFn = (url, init) => {
    urls.push(url)
    const u = new URL(url)
    const json = (body: unknown, status = 200) =>
      Promise.resolve({ status, url, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(body)) })
    if (u.host === 'ia.test' && u.pathname === '/advancedsearch.php') {
      if (o.iaDown) return json({}, 502)
      const q = u.searchParams.get('q') ?? ''
      const docs = q.includes('creator:(free AND signal)')
        ? [{ identifier: 'fs001', title: 'Netlabel Sampler', creator: 'Free Signal', collection: ['netlabels'], licenseurl: CC_BY }]
        : []
      return json({ response: { numFound: docs.length, docs } })
    }
    if (u.host === 'ia.test' && u.pathname === '/metadata/fs001/files') {
      return json({
        result: [
          { name: 'Open_Road.mp3', source: 'original', format: 'VBR MP3', title: 'Open Road', length: '02:01', size: String(SONG.length) },
          { name: 'Quiet_Harbour.mp3', source: 'original', format: 'VBR MP3', title: 'Quiet Harbour (Live)', length: '180', size: String(SONG.length) },
          { name: 'Fake.mp3', source: 'original', format: 'VBR MP3', title: 'Fake', length: '100', size: '1000' }
        ]
      })
    }
    if (u.host === 'cc.test' && u.pathname === '/api/query') {
      const search = u.searchParams.get('search')
      const uploads =
        search === 'kara vale'
          ? [
              {
                upload_id: 7001,
                upload_name: 'Open Road',
                user_name: 'kara',
                user_real_name: 'Kara Vale',
                license_url: 'http://creativecommons.org/licenses/by-nc/3.0/',
                file_page_url: 'http://cc.test/files/kara/7001',
                files: [{ file_id: 11, file_rawsize: SONG.length, file_is_remote: 0, download_url: 'http://cc.test/content/kara/open_road.mp3', file_format_info: { 'media-type': 'audio', 'default-ext': 'mp3', ps: '2:00' } }]
              }
            ]
          : search === 'free signal'
            ? [
                {
                  upload_id: 7002,
                  upload_name: 'Open Road (a cappella)',
                  user_name: 'freesignal',
                  user_real_name: 'Free Signal',
                  license_url: CC_BY,
                  file_page_url: 'http://cc.test/files/freesignal/7002',
                  files: [{ file_id: 12, file_rawsize: 1000, file_is_remote: 0, download_url: 'http://cc.test/content/fs/acappella.mp3', file_format_info: { 'media-type': 'audio', 'default-ext': 'mp3', ps: '2:01' } }]
                }
              ]
            : []
      return json(uploads)
    }
    // downloads
    const file = decodeURIComponent(u.pathname.split('/').pop() ?? '')
    const r = o.download?.(file) ?? { body: file === 'Fake.mp3' ? Buffer.from('<html>not found</html>') : SONG }
    const body = r.body ?? Buffer.alloc(0)
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        init.signal.addEventListener('abort', () => ctrl.error(new Error('aborted')))
        ctrl.enqueue(new Uint8Array(body))
        ctrl.close()
      }
    })
    return Promise.resolve({
      status: r.status ?? 200,
      url: r.url ?? url,
      headers: { get: (n: string) => (n.toLowerCase() === 'content-length' ? String(body.length) : null) },
      text: () => Promise.resolve(''),
      body: stream
    })
  }
  return { fetch, urls }
}

const PLACEHOLDERS: Placeholder[] = [
  { entryId: 1, title: 'Open Road', artist: 'Free Signal', album: 'Netlabel Sampler', durationMs: 121_000, isrc: null },
  { entryId: 2, title: 'Quiet Harbour', artist: 'Free Signal', album: null, durationMs: 180_000, isrc: null },
  { entryId: 3, title: 'Famous Hit', artist: 'Big Label Star', album: null, durationMs: 200_000, isrc: null },
  { entryId: 4, title: 'Untitled', artist: null, album: null, durationMs: null, isrc: null },
  { entryId: 5, title: 'Open Road', artist: 'Kara Vale feat. Someone', album: null, durationMs: 120_000, isrc: null },
  { entryId: 6, title: 'Fake', artist: 'Free Signal', album: null, durationMs: 100_000, isrc: null }
]

describe('free downloads', () => {
  let dir: string
  let folder: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'resonance-free-'))
    folder = join(dir, 'Resonance Downloads')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function service(o: Parameters<typeof sources>[0] & { enabled?: () => boolean; freeBytes?: number | null } = {}) {
    const { db } = makeTestDb()
    const src = sources(o)
    const net = new NetClient(db, { fetch: src.fetch, online: () => true, userAgent: () => 'test', intervals: { 'ia.test': 1, 'cc.test': 1 } })
    const indexed = new Map<string, number>()
    const log = { statuses: [] as FreeDownloadsStatus[], filled: [] as [number, number][], rescanned: [] as string[], ensured: [] as string[] }
    const svc = new FreeDownloadService({
      net,
      archive: new InternetArchiveClient(net, 'http://ia.test'),
      ccmixter: new CcMixterClient(net, 'http://cc.test'),
      enabled: o.enabled ?? (() => true),
      lossless: () => false,
      folder: () => folder,
      placeholders: (ids) => PLACEHOLDERS.filter((p) => ids.includes(p.entryId)),
      ensureFolder: async (d) => {
        log.ensured.push(d)
        mkdirSync(d, { recursive: true })
      },
      rescan: (paths) => log.rescanned.push(...paths),
      trackIdByPath: (p) => indexed.get(p) ?? null,
      fill: (pairs) => log.filled.push(...pairs),
      onStatus: (s) => log.statuses.push(s),
      freeBytes: async () => (o.freeBytes === undefined ? null : o.freeBytes)
    })
    const finished = (): Promise<FreeDownloadsStatus['download']> =>
      vi.waitFor(
        () => {
          const d = svc.status().download
          if (!d || d.running) throw new Error('still downloading')
          return d
        },
        { timeout: 5000, interval: 10 }
      )
    return { svc, urls: src.urls, indexed, log, finished }
  }

  it('finds songs by their artists, scored by the import matcher, with licence and source', async () => {
    const { svc, urls } = service()
    // 4 has no artist; 99 isn't a placeholder (a song whose file went away)
    const res = await svc.search([1, 2, 3, 4, 5, 6, 99, 1])
    expect(res).toMatchObject({ skipped: 2, failed: [], offline: false, cancelled: false })
    const byEntry = new Map(res.matches.map((m) => [m.entryId, m]))
    expect([...byEntry.keys()]).toEqual([1, 2, 3, 5, 6])
    // the studio file is ticked to start with; the a cappella from ccMixter is listed but never ticked
    expect(byEntry.get(1)!.candidates.map((c) => [c.key, c.collection, c.license, c.sure])).toEqual([
      ['ia:fs001/Open_Road.mp3', 'netlabels', 'CC BY 4.0', true],
      ['cc:7002/12', 'ccmixter', 'CC BY 4.0', false]
    ])
    expect(byEntry.get(1)!.candidates[0]).toMatchObject({ title: 'Open Road', artist: 'Free Signal', album: 'Netlabel Sampler', ext: 'mp3', durationMs: 121_000, sizeBytes: SONG.length, live: false })
    // a live version of a studio song: offered to check, not ticked
    expect(byEntry.get(2)!.candidates.map((c) => c.sure)).toEqual([false])
    expect(byEntry.get(3)!.candidates).toEqual([])
    // "feat." guests aren't searched for
    expect(byEntry.get(5)!.candidates.map((c) => [c.key, c.license, c.sure])).toEqual([['cc:7001/11', 'CC BY-NC 3.0', true]])
    // nothing the renderer sees has an address
    expect(JSON.stringify(res)).not.toMatch(/https?:/)
    // one search per artist and source, the release's file list once; no downloads
    expect(urls.filter((u) => u.includes('advancedsearch'))).toHaveLength(3)
    expect(urls.filter((u) => u.includes('/api/query'))).toHaveLength(3)
    expect(urls.filter((u) => u.includes('/metadata/'))).toHaveLength(1)
    expect(urls.some((u) => u.includes('/download/') || u.includes('/content/'))).toBe(false)
  })

  it('sends nothing while online features are off', async () => {
    const { svc, urls } = service({ enabled: () => false })
    expect(await svc.search([1])).toMatchObject({ offline: true, matches: [] })
    expect(urls).toEqual([])
  })

  it('reports a source that is down and still lists the other’s songs', async () => {
    const { svc } = service({ iaDown: true })
    const res = await svc.search([1, 5])
    expect(res.failed).toEqual(['archive'])
    expect(res.matches.find((m) => m.entryId === 5)!.candidates).toHaveLength(1)
  })

  it('downloads what was confirmed into <folder>/<artist>/<album>, checks it is audio, and fills the placeholder', async () => {
    const { svc, urls, indexed, log, finished } = service()
    await svc.search([1, 5, 6])
    svc.start([
      { entryId: 1, key: 'ia:fs001/Open_Road.mp3' },
      { entryId: 5, key: 'cc:7001/11' },
      { entryId: 6, key: 'ia:fs001/Fake.mp3' },
      { entryId: 3, key: 'ia:somewhere/else.mp3' }
    ])
    const done = await finished()
    const byEntry = new Map(done!.outcomes.map((o) => [o.entryId, o]))
    expect(byEntry.get(1)).toMatchObject({ ok: true, fileName: join('Free Signal', 'Netlabel Sampler', 'Open Road.mp3'), error: null })
    expect(byEntry.get(5)).toMatchObject({ ok: true, fileName: join('Kara Vale', 'ccMixter', 'Open Road.mp3') })
    // the "MP3" that was a web page is not kept
    expect(byEntry.get(6)).toMatchObject({ ok: false, error: 'notAudio', fileName: null })
    // only keys from the latest search are downloaded
    expect(byEntry.get(3)).toMatchObject({ ok: false, error: 'expired' })
    expect(done).toMatchObject({ done: 4, total: 4, running: false })
    expect(urls).toContain('http://ia.test/download/fs001/Open_Road.mp3')
    expect(urls).not.toContain('http://ia.test/download/somewhere/else.mp3')

    const saved = join(folder, 'Free Signal', 'Netlabel Sampler', 'Open Road.mp3')
    expect(readFileSync(saved).equals(SONG)).toBe(true)
    // no temp files are left, and nothing of the fake
    expect(readdirSync(join(folder, 'Free Signal', 'Netlabel Sampler'))).toEqual(['Open Road.mp3'])
    expect(readdirSync(join(folder, 'Free Signal'))).toEqual(['Netlabel Sampler'])
    expect(log.ensured).toEqual([folder])
    expect(log.rescanned).toEqual([saved, join(folder, 'Kara Vale', 'ccMixter', 'Open Road.mp3')])

    // once the scanner has the file, the placeholder points at it
    expect(log.filled).toEqual([])
    indexed.set(saved, 42)
    svc.bindPending()
    expect(log.filled).toEqual([[1, 42]])
    svc.bindPending()
    expect(log.filled).toEqual([[1, 42]])
  })

  it('never replaces a file: an earlier download of the same size is used, another file keeps its name', async () => {
    const { svc, log, finished } = service()
    const target = join(folder, 'Free Signal', 'Netlabel Sampler')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'Open Road.mp3'), 'someone else’s file')
    await svc.search([1])
    svc.start([{ entryId: 1, key: 'ia:fs001/Open_Road.mp3' }])
    expect((await finished())!.outcomes[0]).toMatchObject({ ok: true, fileName: join('Free Signal', 'Netlabel Sampler', 'Open Road (2).mp3') })
    expect(readFileSync(join(target, 'Open Road.mp3'), 'utf8')).toBe('someone else’s file')

    // the same song again: the copy already there (same size) is reused, not downloaded twice
    await svc.search([1])
    svc.start([{ entryId: 1, key: 'ia:fs001/Open_Road.mp3' }])
    const again = (await finished())!
    expect(again.outcomes[0]).toMatchObject({ ok: true })
    expect(readdirSync(target).sort()).toEqual(['Open Road (2).mp3', 'Open Road.mp3'])
    expect(log.rescanned.length).toBe(2)
  })

  it('stops for a full disk, a missing file and a redirect elsewhere, and leaves nothing behind', async () => {
    const full = service({ freeBytes: 1000 })
    await full.svc.search([1])
    full.svc.start([{ entryId: 1, key: 'ia:fs001/Open_Road.mp3' }])
    expect((await full.finished())!.outcomes[0]).toMatchObject({ ok: false, error: 'noSpace' })

    const gone = service({ download: () => ({ status: 404 }) })
    await gone.svc.search([1])
    gone.svc.start([{ entryId: 1, key: 'ia:fs001/Open_Road.mp3' }])
    expect((await gone.finished())!.outcomes[0]).toMatchObject({ ok: false, error: 'gone' })

    const moved = service({ download: () => ({ body: SONG, url: 'https://evil.test/x.mp3' }) })
    await moved.svc.search([1])
    moved.svc.start([{ entryId: 1, key: 'ia:fs001/Open_Road.mp3' }])
    expect((await moved.finished())!.outcomes[0]).toMatchObject({ ok: false, error: 'network' })

    const files = existsSync(folder) ? readdirSync(folder, { recursive: true }).map(String) : []
    expect(files.filter((f) => f.endsWith('.mp3') || f.includes('resonance-tmp'))).toEqual([])
  })

  it('cancels the file in progress and the rest of the queue; what is confirmed afterwards downloads', async () => {
    const { svc, finished } = service({ download: () => ({ body: SONG }) })
    await svc.search([1, 5])
    svc.start([
      { entryId: 1, key: 'ia:fs001/Open_Road.mp3' },
      { entryId: 5, key: 'cc:7001/11' }
    ])
    svc.cancel()
    svc.start([{ entryId: 5, key: 'cc:7001/11' }])
    const done = (await finished())!
    expect(done.outcomes.map((o) => [o.entryId, o.ok, o.error])).toEqual([
      [5, false, 'cancelled'],
      [1, false, 'cancelled'],
      [5, true, null]
    ])
    expect(done).toMatchObject({ done: 3, total: 3 })
    expect(existsSync(join(folder, 'Free Signal'))).toBe(false)
  })

  it('opens only the source’s pages and the licence, over https for creativecommons.org', async () => {
    const { svc } = service()
    await svc.search([1, 5])
    expect(svc.pageOf('ia:fs001/Open_Road.mp3', 'source')).toBe('http://ia.test/details/fs001')
    expect(svc.pageOf('ia:fs001/Open_Road.mp3', 'license')).toBe('https://creativecommons.org/licenses/by/4.0/')
    expect(svc.pageOf('cc:7001/11', 'source')).toBe('http://cc.test/files/kara/7001')
    expect(svc.pageOf('unknown', 'source')).toBeNull()
  })

  it('searches for the first credited artist, never for “Various Artists”', () => {
    expect(searchArtist('Kara Vale feat. Someone')).toBe('Kara Vale')
    expect(searchArtist('Kara Vale, Someone')).toBe('Kara Vale')
    expect(searchArtist('Simon & Garfunkel')).toBe('Simon & Garfunkel')
    expect(searchArtist('AC/DC')).toBe('AC/DC')
    expect(searchArtist('Various Artists')).toBeNull()
    expect(searchArtist('')).toBeNull()
    expect(searchArtist(null)).toBeNull()
  })
})
