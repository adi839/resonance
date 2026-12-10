/**
 * Edit tags (D175–D182): the fields the editor reads and writes, the limits main enforces, and the
 * pure rules the dialog and the tags worker share (what changed, how several values are split).
 */

export const TAG_TEXT_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'genre'] as const
export const TAG_NUMBER_FIELDS = ['year', 'trackNo', 'trackTotal', 'discNo', 'discTotal'] as const
export type TagTextField = (typeof TAG_TEXT_FIELDS)[number]
export type TagNumberField = (typeof TAG_NUMBER_FIELDS)[number]
export type TagField = TagTextField | TagNumberField

/** Every field, in the order the dialog and the confirmation list show them. */
export const TAG_FIELDS: readonly TagField[] = ['title', 'artist', 'album', 'albumArtist', 'genre', 'year', 'trackNo', 'trackTotal', 'discNo', 'discTotal']

/** The fields an album edit offers: the ones the songs of an album share (D178). */
export const ALBUM_TAG_FIELDS: readonly TagField[] = ['album', 'albumArtist', 'artist', 'genre', 'year']

/** What a file holds: '' or null = the field is not set. */
export interface TagValues {
  title: string
  /** every artist of the song, several values joined with "; " */
  artist: string
  album: string
  albumArtist: string
  genre: string
  year: number | null
  trackNo: number | null
  trackTotal: number | null
  discNo: number | null
  discTotal: number | null
}

export const EMPTY_TAGS: TagValues = {
  title: '',
  artist: '',
  album: '',
  albumArtist: '',
  genre: '',
  year: null,
  trackNo: null,
  trackTotal: null,
  discNo: null,
  discTotal: null
}

/** Only the fields to change; '' or null removes the field from the file. */
export type TagChanges = Partial<TagValues>

/** Size and modification time when the editor read the file: a file changed since then is never written. */
export interface TagStamp {
  size: number
  mtimeMs: number
}

export type TagErrorCode =
  /** the song is no longer in the library or the file is gone */
  | 'missing'
  /** a format the editor doesn't write */
  | 'unsupported'
  /** the file is read-only (or the folder can't be written) */
  | 'readOnly'
  /** the tags can't be read: damaged or not what the extension says */
  | 'unreadable'
  /** the file changed on disk after the editor opened */
  | 'changed'
  /** another program holds the file open */
  | 'busy'
  | 'noSpace'
  /** the rewritten file didn't read back as expected: the original was left alone */
  | 'verify'
  | 'failed'

export interface TagError {
  code: TagErrorCode
  message: string
}

export interface TagFileOk {
  trackId: number
  path: string
  values: TagValues
  /** text fields the file keeps as several values (Vorbis comments, ID3v2.4): ";" splits them on write (D177) */
  multi: TagTextField[]
  stamp: TagStamp
  error: null
}

export interface TagFileFailed {
  trackId: number
  path: string | null
  error: TagError
}

/** One file as the editor read it (`tags:read`). */
export type TagFileInfo = TagFileOk | TagFileFailed

export interface TagWriteItem {
  trackId: number
  changes: TagChanges
  stamp: TagStamp
}

export interface TagWriteResult {
  written: number[]
  failed: { trackId: number; error: TagError }[]
}

/** Limits main enforces on `tags:read` / `tags:write` (and the dialog's inputs). */
export const TAG_TEXT_MAX = 1000
export const TAG_MAX_FILES = 2000
export const TAG_NUMBER_MAX: Record<TagNumberField, number> = { year: 9999, trackNo: 999, trackTotal: 999, discNo: 999, discTotal: 999 }

export function isTextField(f: TagField): f is TagTextField {
  return (TAG_TEXT_FIELDS as readonly string[]).includes(f)
}

/** Text as it goes into a tag: control characters become spaces, ends trimmed (nothing else is touched). */
export function cleanTagText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
}

/** Several values from one text field: "Kito; Mara" → ["Kito", "Mara"]. */
export function splitTagValues(text: string): string[] {
  return text
    .split(';')
    .map(cleanTagText)
    .filter((s) => s.length > 0)
}

/**
 * The values a field is written as: one value exactly as typed, or — when the file already keeps that
 * field as several values — one value per ";"-separated part (D177). Empty → [] (the field is removed).
 */
export function valuesToWrite(text: string, multi: boolean): string[] {
  const clean = cleanTagText(text)
  if (!clean) return []
  return multi ? splitTagValues(clean) : [clean]
}

/** How a written text field reads back: what the editor will show the next time it opens the file. */
export function expectedText(text: string, multi: boolean): string {
  return valuesToWrite(text, multi).join('; ')
}

/** A number field from the form: '' → null; anything else must be a whole number in range. */
export function parseTagNumber(field: TagNumberField, raw: string): { ok: true; value: number | null } | { ok: false } {
  const s = raw.trim()
  if (!s) return { ok: true, value: null }
  if (!/^\d{1,4}$/.test(s)) return { ok: false }
  const n = Number(s)
  return n >= 1 && n <= TAG_NUMBER_MAX[field] ? { ok: true, value: n } : { ok: false }
}

/** The fields where `next` differs from `current` (text compared after cleaning), limited to `fields`. */
export function diffTags(current: TagValues, next: TagValues, fields: readonly TagField[] = TAG_FIELDS): TagChanges {
  const changes: TagChanges = {}
  for (const f of fields) {
    if (isTextField(f)) {
      const v = cleanTagText(next[f])
      if (v !== cleanTagText(current[f])) changes[f] = v
    } else if (next[f] !== current[f]) {
      changes[f] = next[f]
    }
  }
  return changes
}

/** Marker for a field whose value differs between the songs of an album edit. */
export const MIXED = Symbol('mixed')
export type SharedValue = string | number | null | typeof MIXED

/** One value per field across files: the value they all share, or MIXED. */
export function sharedTags(list: readonly TagValues[]): Record<TagField, SharedValue> {
  const out = {} as Record<TagField, SharedValue>
  for (const f of TAG_FIELDS) {
    if (!list.length) {
      out[f] = EMPTY_TAGS[f]
      continue
    }
    const first = list[0][f]
    out[f] = list.every((v) => v[f] === first) ? first : MIXED
  }
  return out
}

/** A line of the confirmation list: "Album: Old → New" ('' = not set). */
export interface TagChangeLine {
  field: TagField
  from: string
  to: string
}

export function changeLines(current: TagValues, changes: TagChanges, multi: readonly TagTextField[] = []): TagChangeLine[] {
  const lines: TagChangeLine[] = []
  for (const f of TAG_FIELDS) {
    if (!(f in changes)) continue
    const next = changes[f]
    if (isTextField(f)) lines.push({ field: f, from: current[f], to: expectedText(String(next ?? ''), multi.includes(f)) })
    else lines.push({ field: f, from: current[f] == null ? '' : String(current[f]), to: next == null ? '' : String(next) })
  }
  return lines
}

/** True when the edit would change nothing in this file. */
export function noChanges(changes: TagChanges): boolean {
  return Object.keys(changes).length === 0
}
