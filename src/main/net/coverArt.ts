import { coreTitle, similarity, versionTags } from '@shared/core/playlistMatch'
import { normalize } from '@shared/core/normalize'
import type { NetClient } from './netClient'

/**
 * Covers for albums that have none (brief: MusicBrainz + Cover Art Archive, 1 request a second, a proper
 * User-Agent): find the album's release group on MusicBrainz, then fetch its front cover from the archive.
 * Only the album title and album artist are sent. Searches are cached for 90 days by NetClient.
 */

export const MB_API = 'https://musicbrainz.org/ws/2/'
export const CAA_API = 'https://coverartarchive.org/'
const DAY = 86_400_000

export interface ReleaseGroupHit {
  id: string
  title: string
  artist: string
  /** MusicBrainz's own search score, 0–100 */
  score: number
}

/** Lucene phrase: only quotes and backslashes need escaping inside one. */
const phrase = (s: string): string => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`

export function parseReleaseGroups(body: unknown): ReleaseGroupHit[] {
  const groups = (body as { 'release-groups'?: unknown } | null)?.['release-groups']
  if (!Array.isArray(groups)) return []
  const out: ReleaseGroupHit[] = []
  for (const g of groups as { id?: unknown; title?: unknown; score?: unknown; 'artist-credit'?: { name?: string; joinphrase?: string }[] }[]) {
    if (typeof g?.id !== 'string' || typeof g.title !== 'string') continue
    const artist = (g['artist-credit'] ?? []).map((c) => `${c?.name ?? ''}${c?.joinphrase ?? ''}`).join('').trim()
    out.push({ id: g.id, title: g.title, artist, score: Number(g.score) || 0 })
  }
  return out
}

const VARIOUS = new Set(['various artists', 'various', 'va'])

/**
 * The release group that is this album, or null (D169). MusicBrainz must be sure (score ≥ 90) and so must we:
 * the titles are the same once editions in brackets are set aside, both or neither are a live / remix / demo
 * record, and the artists agree ("Various Artists" counts). A wrong cover is worse than none.
 */
export function pickReleaseGroup(hits: ReleaseGroupHit[], artist: string, title: string): ReleaseGroupHit | null {
  const wantTitle = albumKey(title)
  if (!wantTitle) return null
  const wantVersion = versionTags(title).join()
  const wantArtist = normalize(artist)
  let best: { hit: ReleaseGroupHit; s: number } | null = null
  for (const h of hits) {
    if (h.score < 90) continue
    // the same title, not a similar one ("Quiet Room" is not "Quiet Rooms"), and the same kind of record
    // ("(Deluxe Edition)" is the album, "(Live at …)" is another one)
    if (albumKey(h.title) !== wantTitle || versionTags(h.title).join() !== wantVersion) continue
    const gotArtist = normalize(h.artist)
    const a = !wantArtist ? 1 : VARIOUS.has(wantArtist) && VARIOUS.has(gotArtist) ? 1 : similarity(wantArtist, gotArtist)
    if (a < 0.8) continue
    const s = a + h.score / 1000
    if (!best || s > best.s) best = { hit: h, s }
  }
  return best?.hit ?? null
}

/** An album title to compare: no decoration, case, accents or punctuation, and "the" / "and" left out ("&" is dropped too). */
function albumKey(title: string): string {
  return coreTitle(title)
    .split(' ')
    .filter((w) => w && w !== 'the' && w !== 'and')
    .join(' ')
}

export class CoverArtClient {
  constructor(
    private net: NetClient,
    private mbBase = MB_API,
    private caaBase = CAA_API
  ) {}

  async searchReleaseGroups(artist: string, title: string): Promise<ReleaseGroupHit[]> {
    const q = `releasegroup:${phrase(title)}${artist ? ` AND artist:${phrase(artist)}` : ''}`
    const url = `${this.mbBase}release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`
    const r = await this.net.getJson<unknown>(url, { ttl: (s) => (s === 200 ? 90 * DAY : s === 404 ? 30 * DAY : 0) })
    return r.status === 200 ? parseReleaseGroups(r.body) : []
  }

  /** The release group's front cover (500 px), or null when the archive has none. */
  async frontCover(releaseGroupId: string): Promise<Buffer | null> {
    if (!/^[0-9a-f-]{36}$/i.test(releaseGroupId)) return null
    const r = await this.net.getBytes(`${this.caaBase}release-group/${releaseGroupId}/front-500`)
    if (!r.data?.byteLength) return null
    if (r.type && !/^image\//i.test(r.type)) return null
    return r.data
  }
}
