import { open, rm, type FileHandle } from 'node:fs/promises'
import type { DB } from '../db/connection'

/**
 * The one way out to the internet (D46, brief: "every network call is optional, has a timeout, is cached,
 * and is rate-limited; the app must work 100% offline"):
 * - the online master switch: off → `OfflineError` before anything leaves the machine (cached answers
 *   are still served, they are local data);
 * - per-host pacing (host = name and port): one request at a time, starts spaced by the host's interval
 *   (LRCLIB 350 ms, MB/CAA 1 s, Last.fm 500 ms);
 * - an 8 s timeout (AbortController);
 * - 429 / 503 honour `Retry-After`: the host is blocked until then and callers fail fast instead of queueing;
 * - `http_cache` with a TTL chosen per status by the caller; identical requests in flight share one fetch.
 * Only what a lookup needs is sent (artist / title / album / duration), with an app User-Agent (D48).
 */

export class OfflineError extends Error {
  constructor() {
    super('Online features are turned off')
    this.name = 'OfflineError'
  }
}

export class NetError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'NetError'
  }
}

export interface NetResponse<T> {
  status: number
  body: T | null
  cached: boolean
}

export interface BytesResponse {
  status: number
  /** null for a 404 */
  data: Buffer | null
  type: string | null
}

export interface GetOptions {
  /** how long to keep an answer with this status (ms); 0 = don't cache it. Only 2xx and 404 are ever cached. */
  ttl: (status: number) => number
  /** skip the cache (a user-requested "search again"), still storing the fresh answer */
  bypassCache?: boolean
}

/** The subset of `fetch` used here, so tests (and Electron's `net.fetch`) can stand in. */
export type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal }
) => Promise<{
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  arrayBuffer?(): Promise<ArrayBuffer>
  /** the address after redirects */
  url?: string
  /** the body as a stream (downloads to a file) */
  body?: ReadableStream<Uint8Array> | null
}>

/** The user cancelled a download. */
export class DownloadCancelled extends Error {
  constructor() {
    super('Download cancelled')
    this.name = 'DownloadCancelled'
  }
}

export interface DownloadOptions {
  /** the largest file accepted; a bigger one is abandoned (and deleted) */
  maxBytes: number
  /** the user cancels */
  signal?: AbortSignal
  onProgress?: (received: number, total: number | null) => void
  /** the address must stay on these hosts, also after redirects */
  allowHost: (host: string) => boolean
  /** give up when no data arrives for this long (ms) */
  idleTimeoutMs?: number
}

export interface NetClientOptions {
  fetch: FetchFn
  /** the online master switch */
  online: () => boolean
  userAgent: () => string
  timeoutMs?: number
  /** minimum spacing between request starts, per host */
  intervals?: Record<string, number>
  now?: () => number
}

export const DEFAULT_TIMEOUT_MS = 8000
/** the largest download accepted (cover images are ~100 KB) */
export const MAX_BYTES = 10 * 1024 * 1024
export const HOST_INTERVALS: Record<string, number> = {
  'lrclib.net': 350,
  'musicbrainz.org': 1000,
  'coverartarchive.org': 1000,
  'ws.audioscrobbler.com': 500,
  'archive.org': 500,
  'ccmixter.org': 1000
}
const DEFAULT_IDLE_TIMEOUT_MS = 30_000
const DEFAULT_INTERVAL_MS = 1000
/** a queued request gives up rather than wait longer than this for a Retry-After block to lift */
const MAX_WAIT_MS = 2000
const DEFAULT_RETRY_AFTER_MS = 30_000

interface HostState {
  chain: Promise<unknown>
  nextAt: number
  blockedUntil: number
}

export function parseRetryAfter(value: string | null, now: number): number {
  if (!value) return DEFAULT_RETRY_AFTER_MS
  const secs = Number(value)
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
  const at = Date.parse(value)
  return Number.isFinite(at) ? Math.max(0, at - now) : DEFAULT_RETRY_AFTER_MS
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class NetClient {
  readonly stats = { requests: 0, cacheHits: 0, offline: 0, errors: 0 }
  private hosts = new Map<string, HostState>()
  private inflight = new Map<string, Promise<NetResponse<unknown>>>()
  private readCache
  private writeCache
  private now: () => number

  constructor(
    db: DB,
    private opts: NetClientOptions
  ) {
    this.now = opts.now ?? Date.now
    this.readCache = db.prepare('SELECT status, body FROM http_cache WHERE key = ? AND expires_at > ?')
    this.writeCache = db.prepare('INSERT OR REPLACE INTO http_cache (key, status, body, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    // expired entries are dead weight
    db.prepare('DELETE FROM http_cache WHERE expires_at <= ?').run(this.now())
  }

  async getJson<T>(url: string, o: GetOptions): Promise<NetResponse<T>> {
    if (!o.bypassCache) {
      const hit = this.readCache.get(url, this.now()) as { status: number; body: string | null } | undefined
      if (hit) {
        this.stats.cacheHits++
        return { status: hit.status, body: hit.body ? (JSON.parse(hit.body) as T) : null, cached: true }
      }
    }
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    const running = this.inflight.get(url)
    if (running) return running as Promise<NetResponse<T>>
    const p = this.queue(new URL(url).host, () => this.fetchOnce<T>(url, o)).finally(() => this.inflight.delete(url))
    this.inflight.set(url, p)
    return p
  }

  /**
   * A binary download (cover images), under the same rules as `getJson`: the online switch, per-host pacing,
   * the timeout and Retry-After. Nothing is cached here; the caller keeps what it needs.
   */
  async getBytes(url: string, maxBytes = MAX_BYTES): Promise<BytesResponse> {
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    return this.queue(new URL(url).host, () => this.fetchBytes(url, maxBytes))
  }

  private async fetchBytes(url: string, maxBytes: number): Promise<BytesResponse> {
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.stats.requests++
    let res: Awaited<ReturnType<FetchFn>>
    let data: Buffer | null = null
    try {
      res = await this.opts.fetch(url, { headers: { 'User-Agent': this.opts.userAgent(), Accept: 'image/*' }, signal: ctrl.signal })
      if (res.status >= 200 && res.status < 300) {
        const declared = Number(res.headers.get('content-length'))
        if (Number.isFinite(declared) && declared > maxBytes) throw new NetError('response too large', res.status)
        if (!res.arrayBuffer) throw new NetError('binary responses are not supported', res.status)
        data = Buffer.from(await res.arrayBuffer())
        if (data.byteLength > maxBytes) throw new NetError('response too large', res.status)
      } else {
        // drain, so the connection can be reused
        await res.text().catch(() => '')
      }
    } catch (e) {
      this.stats.errors++
      if (e instanceof NetError) throw e
      throw new NetError(ctrl.signal.aborted ? 'timed out' : `network error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      clearTimeout(timer)
    }
    const { status } = res
    if (status === 429 || status === 503) {
      const ms = parseRetryAfter(res.headers.get('retry-after'), this.now())
      const host = this.hosts.get(new URL(url).host)
      if (host) host.blockedUntil = this.now() + ms
      this.stats.errors++
      throw new NetError(`HTTP ${status}`, status, ms)
    }
    if (status === 404) return { status, data: null, type: null }
    if (!(status >= 200 && status < 300)) {
      this.stats.errors++
      throw new NetError(`HTTP ${status}`, status)
    }
    return { status, data, type: res.headers.get('content-type') }
  }

  /**
   * A file download (free downloads, D191) streamed to `dest`, under the same rules as `getJson`: the online
   * switch, per-host pacing and Retry-After. Instead of the 8 s timeout, it gives up when no data arrives for
   * `idleTimeoutMs`. `dest` must not exist (it is never overwritten); on any failure it is deleted again.
   */
  async download(url: string, dest: string, o: DownloadOptions): Promise<{ bytes: number; type: string | null }> {
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    const host = new URL(url).host
    if (!o.allowHost(host)) throw new NetError(`${host} is not a download source`)
    if (o.signal?.aborted) throw new DownloadCancelled()
    return this.queue(host, () => this.fetchToFile(url, dest, o))
  }

  private async fetchToFile(url: string, dest: string, o: DownloadOptions): Promise<{ bytes: number; type: string | null }> {
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    if (o.signal?.aborted) throw new DownloadCancelled()
    const ctrl = new AbortController()
    let idleFired = false
    const idleMs = o.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
    const cancel = (): void => ctrl.abort()
    o.signal?.addEventListener('abort', cancel, { once: true })
    let idle = setTimeout(() => {
      idleFired = true
      ctrl.abort()
    }, idleMs)
    const bump = (): void => {
      clearTimeout(idle)
      idle = setTimeout(() => {
        idleFired = true
        ctrl.abort()
      }, idleMs)
    }
    this.stats.requests++
    let file: FileHandle | null = null
    let created = false
    /** where a failure happened: the disk's errors (ENOSPC, EACCES…) reach the caller as they are */
    let onDisk = false
    let bytes = 0
    try {
      const res = await this.opts.fetch(url, { headers: { 'User-Agent': this.opts.userAgent(), Accept: '*/*' }, signal: ctrl.signal })
      bump()
      const { status } = res
      const finalHost = new URL(res.url || url).host
      if (!o.allowHost(finalHost)) {
        await res.body?.cancel().catch(() => undefined)
        throw new NetError(`redirected to ${finalHost}`, status)
      }
      if (status === 429 || status === 503) {
        await res.body?.cancel().catch(() => undefined)
        const ms = parseRetryAfter(res.headers.get('retry-after'), this.now())
        const h = this.hosts.get(new URL(url).host)
        if (h) h.blockedUntil = this.now() + ms
        throw new NetError(`HTTP ${status}`, status, ms)
      }
      if (!(status >= 200 && status < 300)) {
        await res.body?.cancel().catch(() => undefined)
        throw new NetError(`HTTP ${status}`, status)
      }
      // with a compressed body Content-Length counts the bytes on the wire, which says nothing about the file
      const encoding = (res.headers.get('content-encoding') ?? 'identity').trim().toLowerCase()
      const declared = encoding === 'identity' ? Number(res.headers.get('content-length')) : Number.NaN
      const total = Number.isFinite(declared) && declared > 0 ? declared : null
      if (total != null && total > o.maxBytes) {
        await res.body?.cancel().catch(() => undefined)
        throw new NetError('response too large', status)
      }
      if (!res.body) throw new NetError('empty response', status)
      onDisk = true
      file = await open(dest, 'wx')
      created = true
      onDisk = false
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > o.maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new NetError('response too large', status)
        }
        onDisk = true
        await file.write(value)
        onDisk = false
        bump()
        o.onProgress?.(bytes, total)
      }
      onDisk = true
      await file.close()
      onDisk = false
      file = null
      if (total != null && bytes !== total) throw new NetError('download incomplete', status)
      if (bytes === 0) throw new NetError('empty response', status)
      return { bytes, type: res.headers.get('content-type') }
    } catch (e) {
      this.stats.errors++
      await file?.close().catch(() => undefined)
      if (created) await rm(dest, { force: true }).catch(() => undefined)
      if (o.signal?.aborted) throw new DownloadCancelled()
      if (e instanceof NetError) throw e
      if (onDisk) throw e
      throw new NetError(idleFired ? 'timed out' : `network error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      clearTimeout(idle)
      o.signal?.removeEventListener('abort', cancel)
    }
  }

  /** One request at a time per host, starts spaced by the host's interval. */
  private queue<T>(host: string, task: () => Promise<T>): Promise<T> {
    let h = this.hosts.get(host)
    if (!h) {
      h = { chain: Promise.resolve(), nextAt: 0, blockedUntil: 0 }
      this.hosts.set(host, h)
    }
    const state = h
    const interval = this.opts.intervals?.[host] ?? HOST_INTERVALS[host] ?? DEFAULT_INTERVAL_MS
    const run = async (): Promise<T> => {
      const now = this.now()
      if (state.blockedUntil - now > MAX_WAIT_MS) throw new NetError(`${host} asked to wait`, 429, state.blockedUntil - now)
      const wait = Math.max(state.nextAt, state.blockedUntil) - now
      if (wait > 0) await sleep(wait)
      state.nextAt = this.now() + interval
      return task()
    }
    const p = state.chain.then(run, run)
    state.chain = p.catch(() => undefined)
    return p
  }

  private async fetchOnce<T>(url: string, o: GetOptions): Promise<NetResponse<T>> {
    if (!this.opts.online()) {
      this.stats.offline++
      throw new OfflineError()
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.stats.requests++
    let res: Awaited<ReturnType<FetchFn>>
    let text: string
    try {
      res = await this.opts.fetch(url, { headers: { 'User-Agent': this.opts.userAgent(), Accept: 'application/json' }, signal: ctrl.signal })
      text = await res.text()
    } catch (e) {
      this.stats.errors++
      throw new NetError(ctrl.signal.aborted ? 'timed out' : `network error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      clearTimeout(timer)
    }
    const { status } = res
    if (status === 429 || status === 503) {
      const ms = parseRetryAfter(res.headers.get('retry-after'), this.now())
      const host = this.hosts.get(new URL(url).host)
      if (host) host.blockedUntil = this.now() + ms
      this.stats.errors++
      throw new NetError(`HTTP ${status}`, status, ms)
    }
    if (!(status >= 200 && status < 300) && status !== 404) {
      this.stats.errors++
      throw new NetError(`HTTP ${status}`, status)
    }
    let body: T | null = null
    if (text) {
      try {
        body = JSON.parse(text) as T
      } catch {
        if (status !== 404) {
          this.stats.errors++
          throw new NetError('invalid JSON', status)
        }
      }
    }
    const ttl = o.ttl(status)
    if (ttl > 0) {
      const now = this.now()
      this.writeCache.run(url, status, body == null ? null : JSON.stringify(body), now, now + ttl)
    }
    return { status, body, cached: false }
  }
}
