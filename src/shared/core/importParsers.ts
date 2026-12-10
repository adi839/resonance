import { MAX_IMPORT_ITEMS, MAX_IMPORT_PLAYLISTS, type ImportedPlaylist, type ImportItem } from '../playlists'
import { normalize } from './normalize'

/**
 * Reading playlists exported by other apps (M7, DECISIONS D73). Song lists only, never audio (D72):
 * - Spotify account data (`Playlist1.json`, `YourLibrary.json`) and Web-API-shaped JSON;
 * - CSV with a header row (Exportify, TuneMyMusic, Soundiiz, spreadsheets): `,` `;` or tab, quoted fields;
 * - M3U / M3U8 (`#EXTINF`, `#PLAYLIST`), paths kept for exact matching;
 * - plain text, one "Artist - Title" per line.
 */

export class ImportFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportFormatError'
  }
}

const baseName = (fileName: string): string => fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim() || 'Imported playlist'

const clean = (s: unknown): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')

function item(title: string, artist?: string | null, extra: Partial<ImportItem> = {}): ImportItem | null {
  const t = clean(title)
  if (!t) return null
  return { title: t, artist: clean(artist) || null, album: clean(extra.album) || null, durationMs: extra.durationMs ?? null, isrc: clean(extra.isrc).toUpperCase() || null, path: extra.path ?? null }
}

function finish(name: string, source: ImportedPlaylist['source'], items: (ImportItem | null)[]): ImportedPlaylist {
  return { name: clean(name).slice(0, 200) || 'Imported playlist', source, items: items.filter((x): x is ImportItem => !!x).slice(0, MAX_IMPORT_ITEMS) }
}

/** "3:35", "1:02:03", "215000" (ms) or "215" (s) → ms. */
export function parseDuration(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? (raw > 10_000 ? Math.round(raw) : Math.round(raw * 1000)) : null
  const s = clean(raw)
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) return parseDuration(Number(s))
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.\d+)?$/.exec(s)
  if (!m) return null
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000
}

/* ───────── Spotify JSON ───────── */

/** `spotify:local:Artist:Album:Title:213` (a local file inside a Spotify playlist). */
function spotifyLocal(uri: string): ImportItem | null {
  const parts = uri.split(':')
  if (parts.length < 6 || parts[1] !== 'local') return null
  const dec = (x: string): string => {
    try {
      return decodeURIComponent(x.replace(/\+/g, ' '))
    } catch {
      return x
    }
  }
  return item(dec(parts[4]), dec(parts[2]), { album: dec(parts[3]), durationMs: parseDuration(parts[5]) })
}

type Json = Record<string, unknown>
const obj = (x: unknown): Json | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Json) : null)
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])

function webApiTrack(t: Json): ImportItem | null {
  const artists = arr(t.artists).map((a) => clean(obj(a)?.name)).filter(Boolean).join(', ')
  return item(clean(t.name), artists, { album: clean(obj(t.album)?.name), durationMs: parseDuration(t.duration_ms), isrc: clean(obj(t.external_ids)?.isrc) })
}

export function parseSpotifyJson(text: string, fileName: string): ImportedPlaylist[] {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new ImportFormatError('This JSON file could not be read.')
  }
  const root = obj(data)
  const out: ImportedPlaylist[] = []
  // account data export: { playlists: [{ name, items: [{ track: { trackName, artistName, albumName } }] }] }
  for (const p of arr(root?.playlists)) {
    const pl = obj(p)
    if (!pl) continue
    const items = arr(pl.items).map((raw) => {
      const it = obj(raw)
      const tr = obj(it?.track)
      if (tr?.trackName) return item(clean(tr.trackName), clean(tr.artistName), { album: clean(tr.albumName) })
      if (tr?.name) return webApiTrack(tr) // Web API shape inside an export
      const local = obj(it?.localTrack)
      return typeof local?.uri === 'string' ? spotifyLocal(local.uri) : null
    })
    out.push(finish(clean(pl.name), 'spotify', items))
  }
  // liked songs: YourLibrary.json { tracks: [{ artist, album, track }] }
  if (arr(root?.tracks).length && !out.length) {
    const items = arr(root?.tracks).map((raw) => {
      const tr = obj(raw)
      if (!tr) return null
      if (tr.track && typeof tr.track === 'string') return item(tr.track, clean(tr.artist), { album: clean(tr.album) })
      const inner = obj(tr.track)
      return inner ? webApiTrack(inner) : null
    })
    out.push(finish('Liked Songs from Spotify', 'spotify', items))
  }
  // Web API playlist object or page: { name?, tracks: { items: [{ track }] } } / { items: [{ track }] }
  if (!out.length) {
    const page = obj(root?.tracks) ?? root
    const items = arr(page?.items).map((raw) => {
      const tr = obj(obj(raw)?.track) ?? obj(obj(raw)?.item)
      return tr ? webApiTrack(tr) : null
    })
    if (items.some(Boolean)) out.push(finish(clean(root?.name) || baseName(fileName), 'spotify', items))
  }
  if (!out.length) throw new ImportFormatError('No playlists found in this JSON file.')
  return out.filter((p) => p.items.length > 0).slice(0, MAX_IMPORT_PLAYLISTS)
}

/* ───────── CSV ───────── */

/** RFC 4180 rows: quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function csvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === delimiter) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      if (row.some((x) => x.trim())) rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  row.push(field)
  if (row.some((x) => x.trim())) rows.push(row)
  return rows
}

const COLUMNS = {
  title: ['track name', 'title', 'song', 'song name', 'track', 'name', 'track title', 'song title'],
  artist: ['artist name s', 'artist names', 'artist name', 'artist', 'artists', 'artist s', 'performer', 'artist s name'],
  album: ['album name', 'album', 'album title', 'release'],
  duration: ['track duration ms', 'duration ms', 'track duration', 'duration', 'length', 'time', 'duration s', 'track duration s'],
  isrc: ['isrc'],
  playlist: ['playlist name', 'playlist']
} as const

export function parseCsv(text: string, fileName: string): ImportedPlaylist[] {
  const body = text.replace(/^﻿/, '')
  const first = body.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = ['\t', ';', ','].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows = csvRows(body, delimiter)
  if (rows.length < 2) throw new ImportFormatError('This CSV file has no songs in it.')
  const header = rows[0].map((h) => normalize(h))
  const col = (names: readonly string[]): number => {
    for (const n of names) {
      const i = header.indexOf(n)
      if (i >= 0) return i
    }
    return -1
  }
  const at = { title: col(COLUMNS.title), artist: col(COLUMNS.artist), album: col(COLUMNS.album), duration: col(COLUMNS.duration), isrc: col(COLUMNS.isrc), playlist: col(COLUMNS.playlist) }
  if (at.title < 0) throw new ImportFormatError('Couldn’t find a title column (for example “Track Name” or “Title”) in this CSV file.')
  const durationIsSeconds = header[at.duration]?.endsWith(' s') ?? false
  const groups = new Map<string, (ImportItem | null)[]>()
  const fallbackName = baseName(fileName)
  for (const r of rows.slice(1)) {
    const get = (i: number): string => (i >= 0 ? (r[i] ?? '') : '')
    const rawDuration = get(at.duration)
    const durationMs = durationIsSeconds && /^\d+(\.\d+)?$/.test(rawDuration.trim()) ? Math.round(Number(rawDuration) * 1000) : parseDuration(rawDuration)
    const it = item(get(at.title), get(at.artist), { album: get(at.album), durationMs, isrc: get(at.isrc) })
    const name = clean(get(at.playlist)) || fallbackName
    let list = groups.get(name)
    if (!list) groups.set(name, (list = []))
    list.push(it)
  }
  return [...groups].map(([name, items]) => finish(name, 'csv', items)).filter((p) => p.items.length > 0).slice(0, MAX_IMPORT_PLAYLISTS)
}

/* ───────── M3U ───────── */

/** "Artist - Title" (also –/— dashes); a leading track number is dropped. */
export function splitArtistTitle(s: string): { artist: string | null; title: string } {
  const line = clean(s).replace(/^\d{1,3}[.)]\s+/, '')
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(line)
  return m ? { artist: m[1], title: m[2] } : { artist: null, title: line }
}

export function parseM3u(text: string, fileName: string): ImportedPlaylist[] {
  let name = baseName(fileName)
  const items: (ImportItem | null)[] = []
  let pending: { title: string; artist: string | null; durationMs: number | null } | null = null
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      const inf = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)[^,]*,(.*)$/i.exec(line)
      if (inf) {
        const { artist, title } = splitArtistTitle(inf[2])
        const secs = Number(inf[1])
        pending = { title, artist, durationMs: secs > 0 ? Math.round(secs * 1000) : null }
      } else if (/^#PLAYLIST:/i.test(line)) name = line.slice(10).trim() || name
      continue
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line) && !/^file:/i.test(line)) {
      pending = null // streams and web links: nothing to match
      continue
    }
    let path = line
    if (/^file:/i.test(path)) {
      try {
        path = decodeURIComponent(new URL(path).pathname).replace(/^\/([a-z]:)/i, '$1')
      } catch {
        // keep as written
      }
    }
    const file = path.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '')
    const fromName = splitArtistTitle(file)
    items.push(
      item(pending?.title || fromName.title, pending?.artist ?? fromName.artist, { durationMs: pending?.durationMs ?? null, path })
    )
    pending = null
  }
  const pl = finish(name, 'm3u', items)
  if (!pl.items.length) throw new ImportFormatError('This playlist file has no songs in it.')
  return [pl]
}

/* ───────── plain text ───────── */

export function parseText(text: string, fileName: string): ImportedPlaylist[] {
  const items = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'))
    .map((l) => {
      const { artist, title } = splitArtistTitle(l)
      return item(title, artist)
    })
  const pl = finish(baseName(fileName), 'text', items)
  if (!pl.items.length) throw new ImportFormatError('This text file has no songs in it.')
  return [pl]
}

/** Pick the reader by extension (and content for ambiguous files). */
export function parsePlaylistFile(fileName: string, text: string): ImportedPlaylist[] {
  const ext = /\.([^.\\/]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? ''
  if (ext === 'json') return parseSpotifyJson(text, fileName)
  if (ext === 'csv' || ext === 'tsv') return parseCsv(text, fileName)
  if (ext === 'm3u' || ext === 'm3u8') return parseM3u(text, fileName)
  const head = text.trimStart().slice(0, 200)
  if (head.startsWith('{') || head.startsWith('[')) return parseSpotifyJson(text, fileName)
  if (/^#EXTM3U/i.test(head)) return parseM3u(text, fileName)
  return parseText(text, fileName)
}
