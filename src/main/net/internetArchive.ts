import { coreTitle } from '@shared/core/playlistMatch'
import { normalize } from '@shared/core/normalize'
import { freeLicenseName, parseLength } from '@shared/freeDownloads'
import { NetError, type NetClient } from './netClient'

/**
 * The Internet Archive, for free downloads (D187): its advanced search finds items, its metadata API lists an
 * item's files, and files download from `/download/<item>/<file>`. No key. Only two curated collections are
 * used: **Netlabels** (Creative Commons or public domain releases, the licence must be stated) and the
 * **Live Music Archive** (`etree`: bands that allow sharing their concerts). Items marked stream-only or
 * access-restricted, and the 78 rpm collections, are never used. Only the artist and the song title are sent.
 */

export const IA_BASE = 'https://archive.org'
const HOUR = 3_600_000
const ttl = (status: number): number => (status >= 200 && status < 300 ? 12 * HOUR : status === 404 ? HOUR : 0)

export type IaCollection = 'netlabels' | 'etree'

export interface IaItem {
  identifier: string
  title: string
  creator: string | null
  collection: IaCollection
  /** the free licence the item states (netlabels: always); null for a Live Music Archive show without one */
  licenseUrl: string | null
  license: string | null
}

export interface IaTrack {
  item: IaItem
  /** the file's name inside the item (may contain folders) */
  file: string
  title: string
  artist: string
  album: string | null
  durationMs: number | null
  ext: string
  sizeBytes: number | null
}

const FIELDS = ['identifier', 'title', 'creator', 'licenseurl', 'collection', 'access-restricted-item']
/** never used, whatever else an item says */
const BLOCKED_COLLECTIONS = new Set(['stream_only', '78rpm', 'georgeblood', 'great78'])
const SAFE_ID = /^[\w.-]{1,120}$/
const STOP_WORDS = new Set(['the', 'and', 'or', 'not', 'to', 'a', 'an'])
/** formats Resonance plays; m4a only when the archive says it's AAC (ALAC isn't playable) */
const PLAYABLE = new Set(['mp3', 'ogg', 'opus', 'flac', 'm4a'])

const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v)
const text = (v: unknown): string | null => {
  const s = first(v)
  return typeof s === 'string' && s.trim() ? s.trim().slice(0, 500) : null
}
const isTrue = (v: unknown): boolean => v === true || v === 'true' || (Array.isArray(v) && v.includes('true'))
const extOf = (name: string): string => {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name)
  return m ? m[1].toLowerCase() : ''
}

/** Lucene phrase: only quotes and backslashes need escaping inside one. */
export const phrase = (s: string): string => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`

/** An artist as search words joined by AND ("The Grateful Dead" → grateful AND dead); null when nothing is left. */
export function artistWords(artist: string): string | null {
  const words = normalize(artist)
    .split(' ')
    .filter((w) => w && !STOP_WORDS.has(w))
    .slice(0, 8)
  return words.length ? `(${words.join(' AND ')})` : null
}

/** The search for an artist's items, optionally narrowed to a song in the title or the set list. */
export function searchQuery(artist: string, title?: string): string | null {
  const who = artistWords(artist)
  if (!who) return null
  let q = `collection:(netlabels OR etree) AND mediatype:audio AND creator:${who}`
  if (title !== undefined) {
    const song = coreTitle(title)
    if (!song) return null
    q += ` AND (title:(${phrase(song)}) OR description:(${phrase(song)}))`
  }
  return q
}

/** Items that may be used (D187), from an advanced-search answer. */
export function parseItems(body: unknown): IaItem[] {
  const docs = (body as { response?: { docs?: unknown } } | null)?.response?.docs
  if (!Array.isArray(docs)) return []
  const out: IaItem[] = []
  for (const d of docs as Record<string, unknown>[]) {
    const id = d?.identifier
    if (typeof id !== 'string' || !SAFE_ID.test(id)) continue
    const collections = (Array.isArray(d.collection) ? d.collection : [d.collection]).filter((c): c is string => typeof c === 'string')
    if (collections.some((c) => BLOCKED_COLLECTIONS.has(c)) || isTrue(d['access-restricted-item'])) continue
    const collection: IaCollection | null = collections.includes('etree') ? 'etree' : collections.includes('netlabels') ? 'netlabels' : null
    if (!collection) continue
    const licenseUrl = text(d.licenseurl)
    const license = freeLicenseName(licenseUrl)
    // a netlabel release must state a free licence; a show may state none (the band allows sharing), but not
    // a licence that isn't free
    if (collection === 'netlabels' ? !license : licenseUrl && !license) continue
    out.push({ identifier: id, title: text(d.title) ?? id, creator: text(d.creator), collection, licenseUrl: license ? licenseUrl : null, license })
  }
  return out
}

interface IaFile {
  name: string
  source?: unknown
  format?: unknown
  title?: unknown
  creator?: unknown
  album?: unknown
  length?: unknown
  size?: unknown
  original?: unknown
  private?: unknown
}

/** A file name from the archive that is safe to put in a URL path: no backslashes, no "." or ".." parts. */
const safeFile = (name: string): boolean =>
  name.length > 0 && name.length <= 300 && !name.includes('\\') && !name.startsWith('/') && name.split('/').every((p) => p && p !== '.' && p !== '..')

/**
 * The file to download for each track of an item (D189). A track is an original audio file and the copies the
 * archive derived from it. Preferred: the original when it is a lossy format Resonance plays, then the
 * archive's VBR MP3, other MP3s and Ogg Vorbis; FLAC only when nothing lossy exists, or first when the user
 * prefers lossless. Private files, ALAC, Shorten, WAV and AIFF are never picked.
 */
export function pickTracks(item: IaItem, body: unknown, lossless: boolean): IaTrack[] {
  const result = (body as { result?: unknown } | null)?.result
  if (!Array.isArray(result)) return []
  const files = (result as IaFile[]).filter((f) => typeof f?.name === 'string' && safeFile(f.name) && !isTrue(f.private))
  const byName = new Map(files.map((f) => [f.name, f]))
  const groups = new Map<string, IaFile[]>()
  for (const f of files) {
    const fmt = String(f.format ?? '').toLowerCase()
    const audio = PLAYABLE.has(extOf(f.name)) || /mp3|flac|ogg|vorbis|opus|aac|shorten|wave|aiff|alac/.test(fmt)
    if (!audio) continue
    const root = f.source === 'derivative' && typeof f.original === 'string' && byName.has(f.original) ? f.original : f.name
    const list = groups.get(root) ?? []
    list.push(f)
    groups.set(root, list)
  }
  // the same song can be there twice as originals (a FLAC and an MP3 upload): one entry, the better format
  const songs = new Map<string, { track: IaTrack; rank: number }>()
  for (const [root, members] of groups) {
    const original = byName.get(root)
    const all = original && !members.includes(original) ? [original, ...members] : members
    const choice = choose(all, lossless)
    if (!choice) continue
    // the chosen file's own tags first, then its siblings' (the archive often titles only some of them)
    const tag = (field: 'title' | 'creator' | 'album'): string | null => text(choice[field]) ?? all.map((f) => text(f[field])).find(Boolean) ?? null
    const title = tag('title') ?? titleFromName(root)
    if (!title) continue
    const track: IaTrack = {
      item,
      file: choice.name,
      title,
      artist: tag('creator') ?? item.creator ?? '',
      album: tag('album') ?? item.title,
      durationMs: parseLength(choice.length) ?? all.map((f) => parseLength(f.length)).find((n) => n != null) ?? null,
      ext: extOf(choice.name),
      sizeBytes: Number.isFinite(Number(choice.size)) && Number(choice.size) > 0 ? Number(choice.size) : null
    }
    const key = `${normalize(title)}|${track.durationMs == null ? root : Math.round(track.durationMs / 3000)}`
    const r = rank(choice, lossless)
    const seen = songs.get(key)
    if (!seen || r < seen.rank) songs.set(key, { track, rank: r })
  }
  return [...songs.values()].map((s) => s.track)
}

function rank(f: IaFile, lossless: boolean): number {
  const ext = extOf(f.name)
  const fmt = String(f.format ?? '').toLowerCase()
  const original = f.source !== 'derivative'
  if (!PLAYABLE.has(ext)) return Infinity
  if (ext === 'm4a' && !/aac/.test(fmt)) return Infinity
  if (ext === 'flac') return lossless ? 0 : 7
  if (original) return 1
  if (ext === 'mp3') return fmt.includes('vbr') ? 2 : /320|256/.test(fmt) ? 3 : /192|160/.test(fmt) ? 4 : 5
  return 6
}

function choose(files: IaFile[], lossless: boolean): IaFile | null {
  let best: IaFile | null = null
  let bestRank = Infinity
  for (const f of files) {
    const r = rank(f, lossless)
    if (r < bestRank) {
      best = f
      bestRank = r
    }
  }
  return best
}

/** "ProleteR_-_01_-_April_Showers.mp3" → "ProleteR - 01 - April Showers" (only when a file has no title). */
function titleFromName(name: string): string {
  const base = name.split('/').pop() ?? name
  return base
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

export class InternetArchiveClient {
  constructor(
    private net: NetClient,
    private base = IA_BASE
  ) {}

  /** The host downloads start on; the archive redirects to its own data servers (subdomains). */
  get host(): string {
    return new URL(this.base).host
  }

  /** An artist's items in the collections used, most downloaded first. */
  async artistItems(artist: string, o: { bypassCache?: boolean } = {}): Promise<IaItem[]> {
    const q = searchQuery(artist)
    return q ? this.search(q, 24, o) : []
  }

  /** Items of an artist that have this song in their title or set list. */
  async songItems(artist: string, title: string, o: { bypassCache?: boolean } = {}): Promise<IaItem[]> {
    const q = searchQuery(artist, title)
    return q ? this.search(q, 6, o) : []
  }

  async tracks(item: IaItem, lossless: boolean, o: { bypassCache?: boolean } = {}): Promise<IaTrack[]> {
    const res = await this.net.getJson<unknown>(`${this.base}/metadata/${encodeURIComponent(item.identifier)}/files`, { ttl, bypassCache: o.bypassCache })
    if (res.status >= 500) throw new NetError(`HTTP ${res.status}`, res.status)
    return res.status === 200 ? pickTracks(item, res.body, lossless) : []
  }

  fileUrl(t: IaTrack): string {
    return `${this.base}/download/${encodeURIComponent(t.item.identifier)}/${t.file.split('/').map(encodeURIComponent).join('/')}`
  }

  pageUrl(item: IaItem): string {
    return `${this.base}/details/${encodeURIComponent(item.identifier)}`
  }

  private async search(q: string, rows: number, o: { bypassCache?: boolean }): Promise<IaItem[]> {
    const params = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' })
    for (const f of FIELDS) params.append('fl[]', f)
    params.append('sort[]', 'downloads desc')
    const res = await this.net.getJson<unknown>(`${this.base}/advancedsearch.php?${params}`, { ttl, bypassCache: o.bypassCache })
    // the archive is down: this source sits out the search (no results would look like "not shared")
    if (res.status >= 500) throw new NetError(`HTTP ${res.status}`, res.status)
    return res.status === 200 ? parseItems(res.body) : []
  }
}
