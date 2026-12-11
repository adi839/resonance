import { normalize } from '@shared/core/normalize'
import { freeLicenseName, parseLength } from '@shared/freeDownloads'
import { NetError, type NetClient } from './netClient'

/**
 * ccMixter, for free downloads (D188): a community where musicians share their own songs, remixes and
 * a cappellas under Creative Commons. Its query API needs no key. One search per artist; every upload must
 * state a Creative Commons licence, and only audio files hosted on ccMixter itself are used.
 */

export const CCMIXTER_BASE = 'https://ccmixter.org'
const HOUR = 3_600_000
const ttl = (status: number): number => (status >= 200 && status < 300 ? 12 * HOUR : status === 404 ? HOUR : 0)
const SAFE_HANDLE = /^[\w.-]{1,80}$/
const PLAYABLE = new Set(['mp3', 'ogg', 'flac'])

export interface CcTrack {
  uploadId: number
  fileId: number
  title: string
  /** the artist's real name, or their handle */
  artist: string
  handle: string
  durationMs: number | null
  ext: string
  sizeBytes: number | null
  url: string
  pageUrl: string
  licenseUrl: string
  license: string
}

interface CcFile {
  file_id?: unknown
  file_name?: unknown
  file_rawsize?: unknown
  file_is_remote?: unknown
  file_order?: unknown
  download_url?: unknown
  file_format_info?: { 'media-type'?: unknown; 'default-ext'?: unknown; ps?: unknown } | null
}

interface CcUpload {
  upload_id?: unknown
  upload_name?: unknown
  user_name?: unknown
  user_real_name?: unknown
  license_url?: unknown
  file_page_url?: unknown
  files?: unknown
}

const str = (v: unknown, max = 300): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** An address on the same site as `base` (ccMixter's own files and pages, never another host). */
function sameSite(url: unknown, base: URL): string | null {
  if (typeof url !== 'string') return null
  try {
    const u = new URL(url)
    if (u.host !== base.host) return null
    // the API sometimes answers with http:// links; use the base's scheme
    u.protocol = base.protocol
    return u.toString()
  } catch {
    return null
  }
}

/**
 * Tracks from a query answer (D188): a free licence is required, files must be audio Resonance plays and
 * hosted on ccMixter. One file per upload: MP3 first (or FLAC first when the user prefers lossless).
 */
export function parseUploads(body: unknown, lossless: boolean, base = CCMIXTER_BASE): CcTrack[] {
  if (!Array.isArray(body)) return []
  const site = new URL(base)
  const out: CcTrack[] = []
  for (const u of body as CcUpload[]) {
    const uploadId = Number(u?.upload_id)
    const title = str(u?.upload_name)
    const handle = str(u?.user_name, 80)
    const licenseUrl = str(u?.license_url)
    const license = freeLicenseName(licenseUrl)
    if (!Number.isInteger(uploadId) || uploadId <= 0 || !title || !handle || !SAFE_HANDLE.test(handle) || !licenseUrl || !license) continue
    const files = Array.isArray(u.files) ? (u.files as CcFile[]) : []
    let best: { f: CcFile; ext: string; url: string; rank: number } | null = null
    for (const [i, f] of files.entries()) {
      const info = f?.file_format_info ?? null
      const ext = String(info?.['default-ext'] ?? '').toLowerCase()
      if (info?.['media-type'] !== 'audio' || !PLAYABLE.has(ext) || Number(f.file_is_remote) === 1) continue
      const url = sameSite(f.download_url, site)
      if (!url) continue
      const rank = (ext === 'flac' ? (lossless ? 0 : 20) : ext === 'mp3' ? 1 : 10) + i / 100
      if (!best || rank < best.rank) best = { f, ext, url, rank }
    }
    if (!best) continue
    const size = Number(best.f.file_rawsize)
    out.push({
      uploadId,
      fileId: Number(best.f.file_id) || 0,
      title,
      artist: str(u.user_real_name, 200) ?? handle,
      handle,
      durationMs: parseLength(best.f.file_format_info?.ps),
      ext: best.ext,
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
      url: best.url,
      pageUrl: sameSite(u.file_page_url, site) ?? `${site.origin}/files/${encodeURIComponent(handle)}/${uploadId}`,
      licenseUrl,
      license
    })
  }
  return out
}

export class CcMixterClient {
  constructor(
    private net: NetClient,
    private base = CCMIXTER_BASE
  ) {}

  get host(): string {
    return new URL(this.base).host
  }

  /** Uploads that mention the artist (by name or handle), best ranked first. */
  async artistUploads(artist: string, lossless: boolean, o: { bypassCache?: boolean } = {}): Promise<CcTrack[]> {
    // "all words" search: words like "and" (from "&") would only narrow it
    const words = normalize(artist)
      .split(' ')
      .filter((w) => w && w !== 'and' && w !== 'the')
      .slice(0, 8)
      .join(' ')
    if (!words) return []
    const params = new URLSearchParams({ f: 'json', search: words, search_type: 'all', limit: '20' })
    const res = await this.net.getJson<unknown>(`${this.base}/api/query?${params}`, { ttl, bypassCache: o.bypassCache })
    if (res.status >= 500) throw new NetError(`HTTP ${res.status}`, res.status)
    return res.status === 200 ? parseUploads(res.body, lossless, this.base) : []
  }
}
