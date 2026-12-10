import { parseFile, type IAudioMetadata, type IPicture } from 'music-metadata'
import { parseArtistCredits, type ArtistCredit } from '@shared/core/artists'
import { parseFilename } from '@shared/core/filenameParser'
import { clean, normalize } from '@shared/core/normalize'
import { localLyrics, type LocalLyrics } from '../services/lyricsLocal'
import type { FileEntry } from './walk'

export interface ParsedTrack extends FileEntry {
  title: string
  titleNorm: string
  artistDisplay: string
  credits: ArtistCredit[]
  artistSort?: string
  album?: string
  albumArtist?: string
  trackNo?: number
  trackTotal?: number
  discNo?: number
  discTotal?: number
  year?: number
  genres: string[]
  durationMs: number
  bitrate?: number
  sampleRate?: number
  codec?: string
  lossless: boolean
  playable: boolean
  rgTrackGain?: number
  rgTrackPeak?: number
  rgAlbumGain?: number
  rgAlbumPeak?: number
  /** International Standard Recording Code (exact matching of imported playlists, D78) */
  isrc?: string
  compilation: boolean
  metaSource: 'tags' | 'filename' | 'mixed'
  picture?: IPicture
  /** lyrics next to or inside the file (indexed for search; shown without another read) */
  lyrics: LocalLyrics | null
  error?: string
}

/** The first well-formed ISRC ("GB-UM7-10-29604" → "GBUM71029604"). */
export function parseIsrc(values: string[] | undefined): string | undefined {
  for (const v of values ?? []) {
    const code = String(v).replace(/[\s-]/g, '').toUpperCase()
    if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code)) return code
  }
  return undefined
}

function parseYear(date?: string): number | undefined {
  const m = date ? /\b(1[89]\d{2}|20\d{2})\b/.exec(date) : null
  return m ? Number(m[1]) : undefined
}

function pickPicture(pictures?: IPicture[]): IPicture | undefined {
  if (!pictures?.length) return undefined
  return pictures.find((p) => /front/i.test(p.type ?? '')) ?? pictures.find((p) => !/back|artist|disc/i.test(p.type ?? '')) ?? pictures[0]
}

function positive(n: number | undefined | null): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
}

function finite(n: number | undefined | null): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

/** Read tags (falling back to the file name) for one file. Never throws. */
export async function readTrack(entry: FileEntry): Promise<ParsedTrack> {
  let meta: IAudioMetadata | null = null
  let error: string | undefined
  let durationSec: number | undefined
  try {
    meta = await parseFile(entry.path, { duration: false, skipCovers: false })
    durationSec = meta.format.duration
    // Ogg/Opus (duration lives in the last page) and CBR MP3s without a Xing/Info header
    // need a second, duration-only pass
    if (!durationSec) {
      const full = await parseFile(entry.path, { duration: true, skipCovers: true })
      durationSec = full.format.duration
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const c = meta?.common
  const f = meta?.format

  const fromName = parseFilename(entry.path)
  const tagTitle = clean(c?.title)
  const tagArtist = clean(c?.artist)
  const hasTagArtist = !!tagArtist || !!c?.artists?.length
  const title = tagTitle ?? fromName.title
  const metaSource: ParsedTrack['metaSource'] = tagTitle && hasTagArtist ? 'tags' : tagTitle || hasTagArtist ? 'mixed' : 'filename'

  const { credits, display } = parseArtistCredits({
    artist: tagArtist ?? (hasTagArtist ? undefined : fromName.artist),
    artists: c?.artists,
    title
  })

  const genres: string[] = []
  const seenGenres = new Set<string>()
  for (const g of c?.genres ?? []) {
    for (const part of g.split(/\s*;\s*/)) {
      const name = clean(part)
      const key = normalize(name)
      if (name && key && !seenGenres.has(key)) {
        seenGenres.add(key)
        genres.push(name)
      }
    }
  }

  const codec = clean(f?.codec)
  const lyrics = await localLyrics(entry.path, meta, entry.hasLrc)
  const album = clean(c?.album) ?? (metaSource === 'filename' ? fromName.album : undefined)

  return {
    ...entry,
    title,
    titleNorm: normalize(title),
    artistDisplay: display,
    credits,
    artistSort: clean(c?.artistSort),
    album,
    albumArtist: clean(c?.albumArtist),
    trackNo: positive(c?.trackNumber) ?? fromName.trackNo,
    trackTotal: positive(c?.trackTotal),
    discNo: positive(c?.discNumber) ?? fromName.discNo,
    discTotal: positive(c?.discTotal),
    year: positive(c?.year) ?? parseYear(c?.date) ?? positive(c?.originalYear),
    genres,
    durationMs: durationSec ? Math.round(durationSec * 1000) : 0,
    bitrate: f?.bitrate ? Math.round(f.bitrate) : undefined,
    sampleRate: positive(f?.sampleRate),
    codec,
    lossless: !!f?.lossless,
    playable: !(codec && /alac/i.test(codec)),
    rgTrackGain: finite(c?.replayGainTrackGain?.dB),
    rgTrackPeak: finite(c?.replayGainTrackPeak?.ratio),
    rgAlbumGain: finite(c?.replayGainAlbumGain?.dB),
    rgAlbumPeak: finite(c?.replayGainAlbumPeak?.ratio),
    isrc: parseIsrc(c?.isrcs),
    compilation: !!c?.compilation,
    metaSource,
    picture: pickPicture(c?.picture),
    lyrics,
    error
  }
}
