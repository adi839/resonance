import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { NetClient, NetError, OfflineError, parseRetryAfter, type FetchFn } from './netClient'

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
