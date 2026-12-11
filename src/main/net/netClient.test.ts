import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { DownloadCancelled, NetClient, NetError, OfflineError, parseRetryAfter, type DownloadOptions, type FetchFn } from './netClient'

interface Reply {
  status?: number
  body?: unknown
  headers?: Record<string, string>
  hang?: boolean
}

function fakeFetch(reply: (url: string) => Reply) {
  const calls: { url: string; headers: Record<string, string>; at: number }[] = []
  const fn: FetchFn = (url, init) => {
    calls.push({ url, headers: init.headers, at: performance.now() })
    const r = reply(url)
    if (r.hang) {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    }
    return Promise.resolve({
      status: r.status ?? 200,
      headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null },
      text: () => Promise.resolve(r.body === undefined ? '' : JSON.stringify(r.body))
    })
  }
  return { fn, calls }
}

function client(reply: (url: string) => Reply, o: { online?: () => boolean; now?: () => number; timeoutMs?: number; interval?: number } = {}) {
  const { db } = makeTestDb()
  const f = fakeFetch(reply)
  const net = new NetClient(db, {
    fetch: f.fn,
    online: o.online ?? (() => true),
    userAgent: () => 'Resonance/0.1.0 (personal desktop music player)',
    timeoutMs: o.timeoutMs,
    intervals: { 'api.test': o.interval ?? 5 },
    now: o.now
  })
  return { net, calls: f.calls, db }
}

const day = 86_400_000
const ttl = (s: number): number => (s === 200 ? 10 * day : s === 404 ? day : 0)

describe('NetClient', () => {
  it('fails fast when offline, without touching the network, but still serves cached answers', async () => {
    let online = true
    const { net, calls } = client(() => ({ body: { ok: 1 } }), { online: () => online })
    await net.getJson('https://api.test/a', { ttl })
    online = false
    await expect(net.getJson('https://api.test/b', { ttl })).rejects.toBeInstanceOf(OfflineError)
    const cached = await net.getJson<{ ok: number }>('https://api.test/a', { ttl })
    expect(cached).toEqual({ status: 200, body: { ok: 1 }, cached: true })
    expect(calls.map((c) => c.url)).toEqual(['https://api.test/a'])
  })

  it('caches by status and TTL, sends the app User-Agent, and refetches when asked or expired', async () => {
    let now = 1_000_000
    const { net, calls } = client((url) => (url.endsWith('missing') ? { status: 404, body: { code: 404 } } : url.endsWith('broken') ? { status: 500 } : { body: [1] }), { now: () => now })
    await net.getJson('https://api.test/x', { ttl })
    await net.getJson('https://api.test/x', { ttl })
    expect(calls).toHaveLength(1)
    expect(calls[0].headers['User-Agent']).toMatch(/^Resonance\/\S+ \(personal desktop music player\)$/)

    const miss = await net.getJson('https://api.test/missing', { ttl })
    expect(miss.status).toBe(404)
    expect((await net.getJson('https://api.test/missing', { ttl })).cached).toBe(true)
    await expect(net.getJson('https://api.test/broken', { ttl })).rejects.toBeInstanceOf(NetError)
    await expect(net.getJson('https://api.test/broken', { ttl })).rejects.toBeInstanceOf(NetError)
    expect(calls.filter((c) => c.url.endsWith('broken'))).toHaveLength(2) // errors are never cached

    await net.getJson('https://api.test/x', { ttl, bypassCache: true })
    expect(calls.filter((c) => c.url.endsWith('/x'))).toHaveLength(2)
    now += 2 * day // the 404 expires after a day, the 200 after ten
    await net.getJson('https://api.test/missing', { ttl })
    await net.getJson('https://api.test/x', { ttl })
    expect(calls.filter((c) => c.url.endsWith('missing'))).toHaveLength(2)
    expect(calls.filter((c) => c.url.endsWith('/x'))).toHaveLength(2)
  })

  it('sends one request at a time per host, spaced by the host interval', async () => {
    const { net, calls } = client(() => ({ body: {} }), { interval: 60 })
    await Promise.all(['1', '2', '3'].map((k) => net.getJson(`https://api.test/${k}`, { ttl: () => 0 })))
    const gaps = calls.slice(1).map((c, i) => c.at - calls[i].at)
    expect(gaps.every((g) => g >= 55)).toBe(true)
  })

  it('shares one fetch between identical requests in flight', async () => {
    const { net, calls } = client(() => ({ body: { n: 1 } }))
    const [a, b] = await Promise.all([net.getJson('https://api.test/same', { ttl: () => 0 }), net.getJson('https://api.test/same', { ttl: () => 0 })])
    expect(a.body).toEqual(b.body)
    expect(calls).toHaveLength(1)
  })

  it('times out', async () => {
    const { net } = client(() => ({ hang: true }), { timeoutMs: 40 })
    const t0 = performance.now()
    await expect(net.getJson('https://api.test/slow', { ttl })).rejects.toThrow('timed out')
    expect(performance.now() - t0).toBeLessThan(1000)
  })

  it('honours Retry-After: the host is blocked and later calls fail fast', async () => {
    const { net, calls } = client(() => ({ status: 429, headers: { 'retry-after': '30' } }))
    const err = await net.getJson('https://api.test/a', { ttl }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NetError)
    expect((err as NetError).retryAfterMs).toBe(30_000)
    await expect(net.getJson('https://api.test/b', { ttl })).rejects.toMatchObject({ status: 429 })
    expect(calls).toHaveLength(1)
    expect(parseRetryAfter(new Date(Date.UTC(2026, 0, 1, 0, 0, 10)).toUTCString(), Date.UTC(2026, 0, 1))).toBe(10_000)
    expect(parseRetryAfter(null, 0)).toBe(30_000)
  })
})

/* ───────── file downloads (free downloads, D191) ───────── */

interface StreamReply {
  status?: number
  chunks?: Uint8Array[]
  headers?: Record<string, string>
  /** the address after redirects */
  url?: string
  /** stop sending after this many chunks (the stream stays open) */
  stallAfter?: number
}

/** A fetch whose body arrives as a stream, one chunk per tick; aborting the signal errors the stream. */
function streamFetch(reply: (url: string) => StreamReply) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const fn: FetchFn = (url, init) => {
    calls.push({ url, headers: init.headers })
    const r = reply(url)
    const chunks = [...(r.chunks ?? [])]
    let sent = 0
    let fail: ((e: Error) => void) | null = null
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        fail = (e) => ctrl.error(e)
        init.signal.addEventListener('abort', () => fail?.(new Error('aborted')))
      },
      async pull(ctrl) {
        if (r.stallAfter != null && sent >= r.stallAfter) return new Promise<void>(() => undefined)
        await new Promise((res) => setTimeout(res, 1))
        const next = chunks.shift()
        if (next) {
          sent++
          ctrl.enqueue(next)
        } else ctrl.close()
      }
    })
    return Promise.resolve({
      status: r.status ?? 200,
      url: r.url ?? url,
      headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null },
      text: () => Promise.resolve(''),
      body
    })
  }
  return { fn, calls }
}

const bytes = (n: number, fill = 7): Uint8Array => new Uint8Array(n).fill(fill)

describe('NetClient.download', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'resonance-download-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function downloader(reply: (url: string) => StreamReply, online = () => true) {
    const { db } = makeTestDb()
    const f = streamFetch(reply)
    const net = new NetClient(db, { fetch: f.fn, online, userAgent: () => 'Resonance/test', intervals: { 'files.test': 1, 'cdn.files.test': 1 } })
    return { net, calls: f.calls }
  }
  const allow = (host: string): boolean => host === 'files.test' || host.endsWith('.files.test')
  const opts = (o: Partial<DownloadOptions> = {}): DownloadOptions => ({ maxBytes: 1000, allowHost: allow, ...o })
  const leftovers = (): string[] => readdirSync(dir)

  it('streams the file to disk with progress, following redirects on allowed hosts', async () => {
    const { net, calls } = downloader(() => ({ chunks: [bytes(100, 1), bytes(100, 2), bytes(50, 3)], headers: { 'content-length': '250', 'content-type': 'audio/mpeg' }, url: 'https://cdn.files.test/x.mp3' }))
    const progress: [number, number | null][] = []
    const dest = join(dir, 'song.mp3')
    const res = await net.download('https://files.test/x.mp3', dest, opts({ onProgress: (r, t) => progress.push([r, t]) }))
    expect(res).toEqual({ bytes: 250, type: 'audio/mpeg' })
    const data = readFileSync(dest)
    expect(data.length).toBe(250)
    expect([data[0], data[150], data[249]]).toEqual([1, 2, 3])
    expect(progress).toEqual([
      [100, 250],
      [200, 250],
      [250, 250]
    ])
    expect(calls[0].headers['User-Agent']).toBe('Resonance/test')
  })

  it('doesn’t take the length of a compressed body for the file’s', async () => {
    const { net } = downloader(() => ({ chunks: [bytes(100), bytes(100)], headers: { 'content-length': '40', 'content-encoding': 'gzip' } }))
    expect(await net.download('https://files.test/x.mp3', join(dir, 'gz.mp3'), opts())).toMatchObject({ bytes: 200 })
  })

  it('never replaces an existing file', async () => {
    const { net } = downloader(() => ({ chunks: [bytes(10)] }))
    const dest = join(dir, 'taken.mp3')
    writeFileSync(dest, 'mine')
    await expect(net.download('https://files.test/x.mp3', dest, opts())).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(dest, 'utf8')).toBe('mine')
  })

  it('refuses files over the limit, declared or not, and leaves nothing behind', async () => {
    const declared = downloader(() => ({ chunks: [bytes(10)], headers: { 'content-length': '5000' } }))
    await expect(declared.net.download('https://files.test/big', join(dir, 'a.mp3'), opts())).rejects.toThrow('response too large')
    const streamed = downloader(() => ({ chunks: [bytes(600), bytes(600)] }))
    await expect(streamed.net.download('https://files.test/big', join(dir, 'b.mp3'), opts())).rejects.toThrow('response too large')
    expect(leftovers()).toEqual([])
  })

  it('refuses other hosts, before and after redirects', async () => {
    const { net, calls } = downloader(() => ({ chunks: [bytes(10)], url: 'https://evil.test/x.mp3' }))
    await expect(net.download('https://evil.test/x.mp3', join(dir, 'a.mp3'), opts())).rejects.toThrow('not a download source')
    expect(calls).toHaveLength(0)
    await expect(net.download('https://files.test/x.mp3', join(dir, 'b.mp3'), opts())).rejects.toThrow('redirected to evil.test')
    expect(leftovers()).toEqual([])
  })

  it('reports HTTP errors with their status, an incomplete or empty file, and being offline', async () => {
    const gone = downloader(() => ({ status: 404 }))
    await expect(gone.net.download('https://files.test/x', join(dir, 'a.mp3'), opts())).rejects.toMatchObject({ status: 404 })
    const short = downloader(() => ({ chunks: [bytes(10)], headers: { 'content-length': '20' } }))
    await expect(short.net.download('https://files.test/x', join(dir, 'b.mp3'), opts())).rejects.toThrow('download incomplete')
    const empty = downloader(() => ({ chunks: [] }))
    await expect(empty.net.download('https://files.test/x', join(dir, 'c.mp3'), opts())).rejects.toThrow('empty response')
    const offline = downloader(() => ({ chunks: [bytes(10)] }), () => false)
    await expect(offline.net.download('https://files.test/x', join(dir, 'd.mp3'), opts())).rejects.toBeInstanceOf(OfflineError)
    expect(offline.calls).toHaveLength(0)
    expect(leftovers()).toEqual([])
  })

  it('stops when cancelled or when the data stops coming, and deletes the partial file', async () => {
    const stalled = downloader(() => ({ chunks: [bytes(10), bytes(10)], stallAfter: 1 }))
    const ctrl = new AbortController()
    const p = stalled.net.download('https://files.test/x', join(dir, 'a.mp3'), opts({ signal: ctrl.signal, onProgress: () => ctrl.abort() }))
    await expect(p).rejects.toBeInstanceOf(DownloadCancelled)
    const idle = downloader(() => ({ chunks: [bytes(10), bytes(10)], stallAfter: 1 }))
    await expect(idle.net.download('https://files.test/x', join(dir, 'b.mp3'), opts({ idleTimeoutMs: 40 }))).rejects.toThrow('timed out')
    expect(existsSync(join(dir, 'a.mp3')) || existsSync(join(dir, 'b.mp3'))).toBe(false)
    const already = new AbortController()
    already.abort()
    await expect(idle.net.download('https://files.test/x', join(dir, 'c.mp3'), opts({ signal: already.signal }))).rejects.toBeInstanceOf(DownloadCancelled)
  })

  it('waits out a Retry-After and reports it', async () => {
    const { net } = downloader(() => ({ status: 429, headers: { 'retry-after': '2' } }))
    const err = await net.download('https://files.test/x', join(dir, 'a.mp3'), opts()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NetError)
    expect((err as NetError).retryAfterMs).toBe(2000)
  })
})
