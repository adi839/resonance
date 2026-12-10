import { randomBytes } from 'node:crypto'
import { accessSync, constants, copyFileSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseFile, type IAudioMetadata } from 'music-metadata'
import {
  AacFileSettings,
  CorruptFileError,
  File,
  Id3v2FrameClassType,
  Id3v2FrameIdentifiers,
  Id3v2Settings,
  Mpeg4AppleDataBoxFlagType,
  Mpeg4BoxType,
  MpegAudioFileSettings,
  NotImplementedError,
  ReadStyle,
  RiffFile,
  StringType,
  TagTypes,
  WaveFileSettings,
  type ByteVector,
  type Id3v2Tag,
  type Id3v2TextInformationFrame,
  type InfoTag,
  type Mpeg4AppleTag,
  type Tag,
  type XiphComment
} from 'node-taglib-sharp'
import { extOf, tagTempName } from '@shared/core/audioFormats'
import {
  EMPTY_TAGS,
  TAG_TEXT_FIELDS,
  cleanTagText,
  expectedText,
  isTextField,
  valuesToWrite,
  type TagChanges,
  type TagErrorCode,
  type TagNumberField,
  type TagStamp,
  type TagTextField,
  type TagValues
} from '@shared/tags'

/**
 * Reading and writing tags with node-taglib-sharp (D175–D180). Runs in the tags worker, never in the
 * renderer, and only for a write the user confirmed in the Edit tags dialog.
 *
 * A write never touches the original until the end: the file is copied next to itself, the copy is
 * tagged and read back (both libraries: the tags we wrote, everything else unchanged, same audio
 * stream), and only then renamed over the original. Any failure leaves the original as it was.
 */

/** Formats the editor writes: every format the scanner indexes, each covered by tests (D176). */
export const TAG_EDIT_EXTENSIONS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav'])

export class TagFileError extends Error {
  constructor(
    readonly code: TagErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'TagFileError'
  }
}

let configured = false

/** Library-wide settings, once: never add a tag type the file didn't have beyond the one we need (D176). */
function configure(): void {
  if (configured) return
  configured = true
  // MP3/AAC: ID3v2 only (the library would add an ID3v1 tag to every file it saves)
  MpegAudioFileSettings.defaultTagTypes = TagTypes.Id3v2
  AacFileSettings.defaultTagTypes = TagTypes.Id3v2
  // WAV: no tag is created on open — the library would fill a new one from RIFF INFO with its own
  // field mapping (IART as album artist, DIRC as album); writeTagFile adds an empty ID3v2 tag itself
  WaveFileSettings.defaultTagTypes = TagTypes.None
  // genres as text ("Synthwave"), not ID3v1 numbers ("(13)")
  Id3v2Settings.useNumericGenres = false
}

function open(path: string, ext: string): File {
  try {
    return File.createFromPath(path, `taglib/${ext.slice(1)}`, ReadStyle.None)
  } catch (e) {
    if (e instanceof CorruptFileError) throw new TagFileError('unreadable', e.message)
    if (e instanceof NotImplementedError) throw new TagFileError('unsupported', e.message)
    throw asTagError(e)
  }
}

/** Errors from the file system (or anything else) as an editor error code. */
export function asTagError(e: unknown): TagFileError {
  if (e instanceof TagFileError) return e
  const code = (e as NodeJS.ErrnoException)?.code
  const message = e instanceof Error ? e.message : String(e)
  if (code === 'ENOENT') return new TagFileError('missing', message)
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new TagFileError('readOnly', message)
  if (code === 'EBUSY') return new TagFileError('busy', message)
  if (code === 'ENOSPC' || code === 'EDQUOT') return new TagFileError('noSpace', message)
  if (e instanceof CorruptFileError) return new TagFileError('unreadable', message)
  return new TagFileError('failed', message)
}

/* ───────── reading ───────── */

const ID3_FRAMES = {
  title: Id3v2FrameIdentifiers.TIT2,
  artist: Id3v2FrameIdentifiers.TPE1,
  album: Id3v2FrameIdentifiers.TALB,
  albumArtist: Id3v2FrameIdentifiers.TPE2,
  genre: Id3v2FrameIdentifiers.TCON
} as const

const XIPH_KEYS: Record<TagTextField, string[]> = {
  title: ['TITLE'],
  artist: ['ARTIST'],
  album: ['ALBUM'],
  albumArtist: ['ALBUMARTIST', 'ALBUM ARTIST', 'ENSEMBLE'],
  genre: ['GENRE']
}

const APPLE_BOXES: Record<TagTextField, ByteVector> = {
  title: Mpeg4BoxType.NAM,
  artist: Mpeg4BoxType.ART,
  album: Mpeg4BoxType.ALB,
  albumArtist: Mpeg4BoxType.AART,
  genre: Mpeg4BoxType.GEN
}

/**
 * RIFF INFO as every other program reads it (ffmpeg, Windows, the scanner's music-metadata) — not the
 * library's own mapping. INFO has no album artist or disc.
 */
const INFO_IDS: Partial<Record<keyof TagValues, string[]>> = {
  title: ['INAM'],
  artist: ['IART'],
  album: ['IPRD'],
  genre: ['IGNR'],
  year: ['ICRD'],
  trackNo: ['IPRT', 'ITRK']
}

interface Stored {
  values: string[]
  /** the format keeps them as separate values (not one string) */
  multi: boolean
}

const clean = (list: (string | undefined | null)[]): string[] => list.map((s) => cleanTagText(s ?? '')).filter((s) => s.length > 0)

/**
 * One text field as the file stores it, from the tag that carries it: Vorbis comments, then ID3v2, then
 * iTunes atoms, then whatever else the file has (RIFF INFO, APE, ID3v1). Raw strings where the library's
 * convenience getters would split them ("AC/DC" in ID3v2.3, "Song; Part 2" in an M4A title).
 */
function storedText(file: File, field: TagTextField, riff: boolean): Stored {
  const xiph = file.getTag(TagTypes.Xiph, false) as XiphComment | undefined
  if (xiph) {
    for (const key of XIPH_KEYS[field]) {
      const values = clean(xiph.getField(key) ?? [])
      if (values.length) return { values, multi: values.length > 1 }
    }
  }
  const id3 = file.getTag(TagTypes.Id3v2, false) as Id3v2Tag | undefined
  if (id3) {
    const frame = id3.getFramesByIdentifier<Id3v2TextInformationFrame>(Id3v2FrameClassType.TextInformationFrame, ID3_FRAMES[field])[0]
    const text = frame ? frame.text : []
    if (text.length) {
      if (id3.version >= 4 || field === 'genre') {
        const values = clean(text)
        if (values.length) return { values, multi: id3.version >= 4 && values.length > 1 }
      } else {
        // ID3v2.2/2.3 has no multiple values: the library split artists at "/", put them back together
        const value = cleanTagText(text.join('/'))
        if (value) return { values: [value], multi: false }
      }
    }
  }
  const apple = file.getTag(TagTypes.Apple, false) as Mpeg4AppleTag | undefined
  if (apple) {
    const values = clean(apple.getQuickTimeData(APPLE_BOXES[field], Mpeg4AppleDataBoxFlagType.ContainsText).map((d) => d.toString(StringType.UTF8)))
    if (values.length) return { values: [values.join('; ')], multi: false }
    if (field === 'genre' && apple.genres.length) return { values: clean(apple.genres), multi: false }
  }
  if (riff) {
    const info = file.getTag(TagTypes.RiffInfo, false) as InfoTag | undefined
    const ids = INFO_IDS[field] ?? []
    const values = info ? clean(ids.flatMap((id) => info.getValuesAsStrings(id))) : []
    return { values: values.slice(0, 1), multi: false }
  }
  const tag = file.tag as Tag | undefined
  if (!tag) return { values: [], multi: false }
  const any =
    field === 'title' ? [tag.title] : field === 'album' ? [tag.album] : field === 'artist' ? tag.performers : field === 'albumArtist' ? tag.albumArtists : tag.genres
  const values = clean(any ?? [])
  return { values: values.length > 1 ? [values.join('; ')] : values, multi: false }
}

const positive = (n: number | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null)

const isRiff = (file: File): boolean => file instanceof RiffFile

function readOpen(file: File): { values: TagValues; multi: TagTextField[] } {
  const riff = isRiff(file)
  const values: TagValues = { ...EMPTY_TAGS }
  const multi: TagTextField[] = []
  for (const f of TAG_TEXT_FIELDS) {
    const s = storedText(file, f, riff)
    values[f] = s.values.join('; ')
    if (s.multi) multi.push(f)
  }
  // numbers: the first tag that has them (ID3v2 before RIFF INFO in a WAV: the same order the scanner uses)
  const tags = riff
    ? [file.getTag(TagTypes.Id3v2, false) as Tag | undefined]
    : [file.tag as Tag | undefined]
  const first = (get: (t: Tag) => number): number | null => {
    for (const t of tags) {
      const v = t ? positive(get(t)) : null
      if (v != null) return v
    }
    return null
  }
  values.year = first((t) => t.year)
  values.trackNo = first((t) => t.track)
  values.trackTotal = first((t) => t.trackCount)
  values.discNo = first((t) => t.disc)
  values.discTotal = first((t) => t.discCount)
  if (riff) {
    const info = file.getTag(TagTypes.RiffInfo, false) as InfoTag | undefined
    if (info) {
      const year = /\b(\d{4})\b/.exec(info.getValuesAsStrings('ICRD')[0] ?? '')
      values.year ??= year ? positive(Number(year[1])) : null
      const track = /^\s*(\d+)(?:\s*\/\s*(\d+))?/.exec([...info.getValuesAsStrings('IPRT'), ...info.getValuesAsStrings('ITRK')][0] ?? '')
      values.trackNo ??= track ? positive(Number(track[1])) : null
      values.trackTotal ??= track?.[2] ? positive(Number(track[2])) : null
    }
  }
  return { values, multi }
}

function stampOf(path: string): TagStamp {
  const st = statSync(path)
  if (!st.isFile()) throw new TagFileError('missing', 'not a file')
  return { size: st.size, mtimeMs: Math.floor(st.mtimeMs) }
}

function checkFormat(path: string): string {
  const ext = extOf(path)
  if (!TAG_EDIT_EXTENSIONS.has(ext)) throw new TagFileError('unsupported', `${ext || 'files without an extension'} can't be edited`)
  return ext
}

export interface TagRead {
  values: TagValues
  multi: TagTextField[]
  stamp: TagStamp
}

/** What the file holds now, and its size/mtime (the write is refused if either changes). */
export function readTagFile(path: string): TagRead {
  configure()
  const ext = checkFormat(path)
  let stamp: TagStamp
  try {
    stamp = stampOf(path)
  } catch (e) {
    throw asTagError(e)
  }
  const file = open(path, ext)
  try {
    return { ...readOpen(file), stamp }
  } catch (e) {
    throw asTagError(e)
  } finally {
    file.dispose()
  }
}

/* ───────── writing ───────── */

function applyChanges(file: File, changes: TagChanges, multi: readonly TagTextField[]): void {
  if (isRiff(file)) {
    // WAV: every field in ID3v2 (created empty when missing), the fields RIFF INFO has kept in step
    setFields(file.getTag(TagTypes.Id3v2, true), changes, multi)
    const info = file.getTag(TagTypes.RiffInfo, false) as InfoTag | undefined
    if (info) setInfo(info, changes)
    return
  }
  // an M4A without any tags gets its iTunes atoms here; every other format already has its default tag
  const tag = (file.tag as Tag | undefined) ?? file.getTag(TagTypes.Apple, true)
  if (!tag) throw new TagFileError('unsupported', 'this file has no place for tags')
  setFields(tag, changes, multi)
}

function setInfo(info: InfoTag, changes: TagChanges): void {
  for (const [field, ids] of Object.entries(INFO_IDS) as [keyof TagValues, string[]][]) {
    if (!(field in changes)) continue
    const v = changes[field]
    const value = v == null ? '' : typeof v === 'string' ? cleanTagText(v) : String(v)
    ids.forEach((id, i) => {
      // the main item is always written; a second spelling (ITRK) only kept in step if the file has it
      if (i > 0 && !info.getValuesAsStrings(id).length) return
      if (value) info.setValuesFromStrings(id, [value])
      else info.removeValue(id)
    })
  }
}

/** The editor's fields through the library's tag setters (CombinedTag: every tag the file has). */
function setFields(tag: Tag, changes: TagChanges, multi: readonly TagTextField[]): void {
  const text = (f: TagTextField): string[] => valuesToWrite(changes[f] ?? '', multi.includes(f))
  const num = (f: TagNumberField): number => changes[f] ?? 0
  if ('title' in changes) tag.title = text('title')[0]
  if ('artist' in changes) tag.performers = text('artist')
  if ('album' in changes) tag.album = text('album')[0]
  if ('albumArtist' in changes) tag.albumArtists = text('albumArtist')
  if ('genre' in changes) tag.genres = text('genre')
  if ('year' in changes) tag.year = num('year')
  // number before total: each setter keeps the other half of "4/12"
  if ('trackNo' in changes) tag.track = num('trackNo')
  if ('trackTotal' in changes) tag.trackCount = num('trackTotal')
  if ('discNo' in changes) tag.disc = num('discNo')
  if ('discTotal' in changes) tag.discCount = num('discTotal')
}

/** Text compared the way every format can store it: separators (";", "/", NUL) don't count. */
const sameText = (a: string, b: string): boolean => {
  const parts = (s: string): string =>
    s
      .split(/[;/\u0000]/)
      .map((p) => p.trim())
      .filter(Boolean)
      .join('\u0001')
  return parts(a) === parts(b)
}

interface Shape {
  container?: string
  codec?: string
  sampleRate?: number
  channels?: number
  bits?: number
  lossless?: boolean
  duration?: number
  pictures: string
  common: Record<string, string>
}

/** What music-metadata (the scanner's reader) sees: the audio stream and the tags we don't edit. */
async function shapeOf(path: string): Promise<{ shape: Shape; meta: IAudioMetadata }> {
  const meta = await parseFile(path, { duration: false, skipCovers: false })
  const f = meta.format
  const c = meta.common
  const json = (v: unknown): string => JSON.stringify(v ?? null)
  return {
    meta,
    shape: {
      container: f.container,
      codec: f.codec,
      sampleRate: f.sampleRate,
      channels: f.numberOfChannels,
      bits: f.bitsPerSample,
      lossless: f.lossless,
      duration: f.duration,
      pictures: (c.picture ?? []).map((p) => `${p.format}:${p.data.length}`).join(','),
      common: {
        title: json(c.title),
        album: json(c.album),
        year: json(c.year),
        track: json([c.trackNumber, c.trackTotal]),
        disk: json([c.discNumber, c.discTotal]),
        artists: json(c.artists),
        albumArtist: json(c.albumArtist),
        genres: json(c.genres),
        rgTrack: json(c.replayGainTrackGain?.dB),
        rgAlbum: json(c.replayGainAlbumGain?.dB),
        isrc: json(c.isrcs),
        compilation: json(c.compilation),
        lyrics: json(c.lyrics?.length ?? 0)
      }
    }
  }
}

/** music-metadata keys that hold each editor field (a changed field is allowed to differ). */
const COMMON_KEYS: Record<keyof TagValues, string[]> = {
  title: ['title'],
  artist: ['artists'],
  album: ['album'],
  albumArtist: ['albumArtist'],
  genre: ['genres'],
  year: ['year'],
  trackNo: ['track'],
  trackTotal: ['track'],
  discNo: ['disk'],
  discTotal: ['disk']
}

/**
 * The tagged copy must read back with exactly the new values (node-taglib-sharp), still parse in the
 * scanner's reader with the same audio stream, pictures and untouched tags (music-metadata).
 */
async function verifyCopy(temp: string, ext: string, before: Shape, changes: TagChanges, multi: readonly TagTextField[]): Promise<void> {
  const file = open(temp, ext)
  let after: TagValues
  try {
    after = readOpen(file).values
  } finally {
    file.dispose()
  }
  for (const key of Object.keys(changes) as (keyof TagValues)[]) {
    const want = changes[key]
    const got = after[key]
    const ok = isTextField(key)
      ? sameText(String(got ?? ''), expectedText(String(want ?? ''), multi.includes(key)))
      : (want ?? null) === (got ?? null)
    if (!ok) throw new TagFileError('verify', `${key} reads back as ${JSON.stringify(got)}`)
  }

  let shape: Shape
  let meta: IAudioMetadata
  try {
    ;({ shape, meta } = await shapeOf(temp))
  } catch (e) {
    throw new TagFileError('verify', `the rewritten file no longer parses: ${e instanceof Error ? e.message : String(e)}`)
  }
  const stream: (keyof Shape)[] = ['container', 'codec', 'sampleRate', 'channels', 'bits', 'lossless', 'pictures']
  for (const k of stream) {
    if (shape[k] !== before[k]) throw new TagFileError('verify', `${k} changed (${String(before[k])} → ${String(shape[k])})`)
  }
  if (before.duration && shape.duration && Math.abs(before.duration - shape.duration) > 0.05) {
    throw new TagFileError('verify', `duration changed (${before.duration} → ${shape.duration})`)
  }
  const touched = new Set(Object.keys(changes).flatMap((k) => COMMON_KEYS[k as keyof TagValues]))
  for (const [k, v] of Object.entries(before.common)) {
    if (!touched.has(k) && shape.common[k] !== v) throw new TagFileError('verify', `${k} changed (${v} → ${shape.common[k]})`)
  }
  // the scanner must see the new single-valued fields too
  const c = meta.common
  const expect = (label: string, got: unknown, want: unknown): void => {
    if ((got ?? null) !== (want ?? null)) throw new TagFileError('verify', `${label} reads back as ${JSON.stringify(got)} in the scanner`)
  }
  if ('title' in changes) expect('title', cleanTagText(c.title ?? '') || null, cleanTagText(changes.title ?? '') || null)
  if ('album' in changes) expect('album', cleanTagText(c.album ?? '') || null, cleanTagText(changes.album ?? '') || null)
  if ('year' in changes) expect('year', positive(c.year), changes.year)
  if ('trackNo' in changes) expect('track', positive(c.trackNumber), changes.trackNo)
  if ('trackTotal' in changes) expect('track total', positive(c.trackTotal), changes.trackTotal)
  if ('discNo' in changes) expect('disc', positive(c.discNumber), changes.discNo)
  if ('discTotal' in changes) expect('disc total', positive(c.discTotal), changes.discTotal)
}

const isBusy = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

/** Delete a file, trying again for a moment while it is busy. False if it is still there. */
async function removeSoon(path: string, attempts = 5): Promise<boolean> {
  for (let i = 1; ; i++) {
    try {
      unlinkSync(path)
      return true
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return true
      if (!isBusy(e) || i >= attempts) return false
      await sleep(100)
    }
  }
}

function putBack(aside: string, target: string): void {
  try {
    renameSync(aside, target)
  } catch (e) {
    throw new TagFileError('failed', `the new file couldn't take the original's place, which is kept as ${basename(aside)}: ${(e as Error).message}`)
  }
}

/**
 * Put the verified copy in place of the original (D179). A rename replaces it — except that Windows
 * refuses to replace a file that is open, such as the song playing (the media protocol is reading it). It
 * does let an open file be renamed, so then the original moves aside under a temp name, the copy takes its
 * place, and the original is deleted: whoever was reading it keeps the old bytes until they let go.
 * A program that holds the file without sharing it blocks both: try again for a moment, then 'busy'.
 * Returns the original if it could not be deleted yet (the caller tries again later), else null.
 */
async function replaceFile(temp: string, target: string, attempts: number): Promise<string | null> {
  for (let i = 1; ; i++) {
    let busy: unknown
    try {
      renameSync(temp, target)
      return null
    } catch (e) {
      if (!isBusy(e)) throw e
      busy = e
    }
    const aside = join(dirname(target), tagTempName(basename(target), randomBytes(4).toString('hex')))
    try {
      renameSync(target, aside)
      try {
        renameSync(temp, target)
      } catch (e) {
        putBack(aside, target)
        throw e
      }
      return (await removeSoon(aside)) ? null : aside
    } catch (e) {
      if (!isBusy(e)) throw e
      busy = e
    }
    if (i >= attempts) throw new TagFileError('busy', (busy as Error).message)
    await sleep(150)
  }
}

export interface WriteOptions {
  /** attempts while another program holds the file (default 8, about a second) */
  renameAttempts?: number
}

export interface WriteOutcome {
  /** the original file, moved aside and not deleted yet because something still holds it (D179) */
  leftover: string | null
}

/**
 * Write `changes` into the file the user confirmed. Refused if the file changed since `stamp`.
 * Resolves when the new file is in place; throws TagFileError otherwise (the original untouched).
 */
export async function writeTagFile(path: string, changes: TagChanges, stamp: TagStamp, opts: WriteOptions = {}): Promise<WriteOutcome> {
  configure()
  const ext = checkFormat(path)
  let target: string
  try {
    target = realpathSync(path)
    const now = stampOf(target)
    if (now.size !== stamp.size || now.mtimeMs !== stamp.mtimeMs) throw new TagFileError('changed', 'the file changed after the editor read it')
    accessSync(target, constants.W_OK)
  } catch (e) {
    throw asTagError(e)
  }

  let before: Shape
  try {
    before = (await shapeOf(target)).shape
  } catch (e) {
    throw new TagFileError('unreadable', e instanceof Error ? e.message : String(e))
  }

  const temp = join(dirname(target), tagTempName(basename(target), randomBytes(4).toString('hex')))
  try {
    copyFileSync(target, temp, constants.COPYFILE_EXCL)
    const file = open(temp, ext)
    let multi: TagTextField[]
    try {
      if (file.isPossiblyCorrupt) throw new TagFileError('unreadable', file.corruptionReasons.join('; ') || 'the file looks damaged')
      multi = readOpen(file).multi
      applyChanges(file, changes, multi)
      file.save()
    } finally {
      file.dispose()
    }
    await verifyCopy(temp, ext, before, changes, multi)
    // last look: nobody changed the original while we worked on the copy
    const now = stampOf(target)
    if (now.size !== stamp.size || now.mtimeMs !== stamp.mtimeMs) throw new TagFileError('changed', 'the file changed while the tags were written')
    return { leftover: await replaceFile(temp, target, opts.renameAttempts ?? 8) }
  } catch (e) {
    throw asTagError(e)
  } finally {
    try {
      unlinkSync(temp)
    } catch {
      // renamed into place (or never created)
    }
  }
}
