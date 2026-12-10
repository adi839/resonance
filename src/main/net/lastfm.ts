import { NetError, type NetClient } from './netClient'

/**
 * Last.fm (brief: online enrichment; ARCHITECTURE §5.7 "online"): similar artists and top tags for the
 * artists in the library, with the key the user pasted in Settings. Only artist names are sent. Answers are
 * cached for 30 days by NetClient; the requests are paced at 2 a second (HOST_INTERVALS).
 */

export const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/'
const DAY = 86_400_000

/** Last.fm turned the key down (invalid, suspended, …): stop asking until the user changes it. */
export class LastfmKeyError extends Error {
  constructor() {
    super('Last.fm did not accept the API key')
    this.name = 'LastfmKeyError'
  }
}

/** error codes that are about the key, not the artist: 10 invalid key, 26 suspended key */
const KEY_ERRORS = new Set([10, 26])

export interface SimilarArtist {
  name: string
  /** 0–1 */
  match: number
}

export interface ArtistTag {
  name: string
  /** 0–100, relative to the artist's top tag */
  count: number
}

/** A Last.fm key: 32 hexadecimal characters. */
export const isLastfmKey = (key: string): boolean => /^[0-9a-f]{32}$/i.test(key.trim())

/** Last.fm's JSON turns a one-element list into a bare object. */
function list<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return []
  return Array.isArray(v) ? v : [v]
}

export function parseSimilarArtists(body: unknown): SimilarArtist[] {
  const root = (body as { similarartists?: { artist?: unknown } } | null)?.similarartists
  const out: SimilarArtist[] = []
  for (const a of list(root?.artist as { name?: unknown; match?: unknown }[] | undefined)) {
    const name = typeof a?.name === 'string' ? a.name.trim() : ''
    const match = Number(a?.match)
    if (name && Number.isFinite(match)) out.push({ name, match: Math.max(0, Math.min(1, match)) })
  }
  return out
}

export function parseTopTags(body: unknown): ArtistTag[] {
  const root = (body as { toptags?: { tag?: unknown } } | null)?.toptags
  const out: ArtistTag[] = []
  for (const t of list(root?.tag as { name?: unknown; count?: unknown }[] | undefined)) {
    const name = typeof t?.name === 'string' ? t.name.trim().toLowerCase() : ''
    const count = Number(t?.count)
    if (name && Number.isFinite(count)) out.push({ name, count })
  }
  return out
}

export class LastfmClient {
  constructor(
    private net: NetClient,
    private key: () => string,
    private base = LASTFM_API
  ) {}

  private async call(method: string, params: Record<string, string>): Promise<unknown> {
    const key = this.key().trim()
    if (!isLastfmKey(key)) throw new LastfmKeyError()
    const u = new URL(this.base)
    u.searchParams.set('method', method)
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    u.searchParams.set('api_key', key)
    u.searchParams.set('format', 'json')
    try {
      const r = await this.net.getJson<{ error?: number }>(u.toString(), { ttl: (s) => (s === 200 ? 30 * DAY : s === 404 ? 7 * DAY : 0) })
      const err = Number(r.body?.error)
      if (err) {
        if (KEY_ERRORS.has(err)) throw new LastfmKeyError()
        return null
      }
      return r.status === 200 ? r.body : null
    } catch (e) {
      // 403: the key; 400: a bad parameter such as an unknown artist
      if (e instanceof NetError && e.status === 403) throw new LastfmKeyError()
      if (e instanceof NetError && e.status === 400) return null
      throw e
    }
  }

  async similarArtists(artist: string): Promise<SimilarArtist[]> {
    return parseSimilarArtists(await this.call('artist.getsimilar', { artist, autocorrect: '1', limit: '100' }))
  }

  async topTags(artist: string): Promise<ArtistTag[]> {
    return parseTopTags(await this.call('artist.gettoptags', { artist, autocorrect: '1' }))
  }
}
