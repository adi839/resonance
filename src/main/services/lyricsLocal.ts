import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { parseFile, type IAudioMetadata } from 'music-metadata'
import { fromSylt, hasLrcTimestamps, parseLrc, toLrc } from '@shared/core/lrc'
import type { LyricsSource } from '@shared/types'

/**
 * Lyrics that live with the music: a sidecar `.lrc` next to the file, or the file's own tags.
 * Shared by the lyrics service (main, on demand) and the scanner (worker, while it reads tags anyway: D129).
 * Read-only: nothing here writes to the user's folders.
 */

const MAX_LRC_BYTES = 512 * 1024
/** music-metadata TimestampFormat.milliseconds */
const SYLT_MS = 2

export interface EmbeddedLyrics {
  source: 'sylt' | 'embedded_lrc' | 'uslt' | null
  /** LRC text when synced */
  lrc: string | null
  plain: string | null
}

/** Local lyrics as the `lyrics` table stores them. */
export interface LocalLyrics {
  source: Exclude<LyricsSource, 'lrclib'>
  /** LRC text, when synced */
  synced: string | null
  /** the words without timing: the unsynced view, and search */
  plain: string | null
  hasWordTiming: boolean
}

/** The sidecar path candidates: `Song.lrc` (and `Song.LRC`) next to `Song.flac`. */
export function sidecarPaths(audioPath: string): string[] {
  const base = audioPath.slice(0, audioPath.length - extname(audioPath).length)
  return [`${base}.lrc`, `${base}.LRC`]
}

export async function readSidecar(audioPath: string): Promise<string | null> {
  for (const p of sidecarPaths(audioPath)) {
    try {
      const st = await stat(p)
      if (!st.isFile() || st.size > MAX_LRC_BYTES) continue
      return await readFile(p, 'utf8')
    } catch {
      /* not there */
    }
  }
  return null
}

/** Native tag ids that hold lyrics text (ID3 USLT/ULT, Vorbis, MP4 ©lyr, APE) or ID3 synced lyrics. */
const TEXT_TAG = /^(?:USLT|ULT|LYRICS|UNSYNCEDLYRICS|UNSYNCED LYRICS|SYNCEDLYRICS|©lyr|Lyrics)$/i
const SYNC_TAG = /^(?:SYLT|SLT)$/

type LyricsTagValue = { text?: string; timeStampFormat?: number; syncText?: { text: string; timestamp?: number }[] }

/**
 * Lyrics in already-parsed tags. Reads the *native* tags: music-metadata's common `lyrics` turns LRC text into
 * its own synced form, dropping the [offset:] tag and word timing.
 */
export function embeddedLyricsFrom(meta: IAudioMetadata): EmbeddedLyrics {
  const texts: string[] = []
  const synced: LyricsTagValue[] = []
  for (const tags of Object.values(meta.native)) {
    for (const tag of tags) {
      const v = tag.value as unknown
      if (TEXT_TAG.test(tag.id)) {
        const s = typeof v === 'string' ? v : (v as LyricsTagValue | null)?.text
        if (s?.trim()) texts.push(s)
      } else if (SYNC_TAG.test(tag.id) && v && typeof v === 'object') synced.push(v as LyricsTagValue)
    }
  }
  // LRC stored as text keeps its word timing and offset, so it wins over any parsed copy
  const lrc = texts.find(hasLrcTimestamps)
  if (lrc) return { source: 'embedded_lrc', lrc: lrc.replace(/^﻿/, ''), plain: null }
  for (const t of synced) {
    if (t.timeStampFormat !== SYLT_MS || !t.syncText?.length) continue
    const lines = fromSylt(t.syncText)
    if (lines.length) return { source: 'sylt', lrc: toLrc(lines), plain: null }
  }
  const plain = (texts[0] ?? meta.common.lyrics?.find((l) => l.text?.trim())?.text)?.replace(/\r\n?/g, '\n').trim()
  return plain ? { source: 'uslt', lrc: null, plain } : { source: null, lrc: null, plain: null }
}

/** Lyrics in the file's own tags. Never throws. */
export async function readEmbeddedLyrics(path: string): Promise<EmbeddedLyrics> {
  try {
    return embeddedLyricsFrom(await parseFile(path, { skipCovers: true, duration: false }))
  } catch {
    return { source: null, lrc: null, plain: null }
  }
}

/** LRC text (a sidecar or a tag) as stored: synced when it has timed lines, else its words as plain text. */
function fromLrcText(source: LocalLyrics['source'], text: string, plainSource: LocalLyrics['source']): LocalLyrics | null {
  const p = parseLrc(text)
  if (p.synced) return { source, synced: text, plain: p.plain || null, hasWordTiming: p.hasWordTiming }
  return p.plain ? { source: plainSource, synced: null, plain: p.plain, hasWordTiming: false } : null
}

/**
 * The scanner's view: a sidecar first, then the tags it already parsed. `hasSidecar: false` (from the
 * directory listing) skips the file system check; undefined checks.
 */
export async function localLyrics(path: string, meta: IAudioMetadata | null, hasSidecar?: boolean): Promise<LocalLyrics | null> {
  if (hasSidecar !== false) {
    const side = await readSidecar(path)
    const found = side != null ? fromLrcText('lrc_file', side, 'lrc_file') : null
    if (found) return found
  }
  if (!meta) return null
  const emb = embeddedLyricsFrom(meta)
  if (emb.lrc) return fromLrcText(emb.source!, emb.lrc, 'uslt')
  return emb.plain ? { source: 'uslt', synced: null, plain: emb.plain, hasWordTiming: false } : null
}
