/** Playlists, smart playlist rules and playlist import (M7). Shared by main, the worker and the renderer. */

export type PlaylistKind = 'manual' | 'smart'

export interface PlaylistSummary {
  id: number
  name: string
  description: string | null
  kind: PlaylistKind
  /** songs you can play (smart: songs matching the rules) */
  trackCount: number
  /** placeholders: songs in the playlist that aren't in the library (yet) */
  missingCount: number
  durationMs: number
  /** a picture the user chose; otherwise the art is a collage of `coverTrackIds` */
  coverHash: string | null
  coverTrackIds: number[]
  /** where an imported playlist came from */
  source: ImportSource | null
  /** the folder it follows: songs that turn up there join it by themselves (D201) */
  folder: string | null
  createdAt: number
  updatedAt: number
}

/** A playlist made from a folder (D201). */
export interface FolderPlaylistResult {
  playlist: PlaylistSummary
  /** a new playlist; false: the folder already had one */
  created: boolean
  /** songs that joined it now */
  added: number
  /** the folder was new to the library: it became a music folder, and its songs join as the scan finds them */
  scanning: boolean
}

/** One row of a playlist. `trackId` is null for a placeholder; the other fields say what the song is. */
export interface PlaylistEntry {
  id: number
  trackId: number | null
  title: string
  artist: string | null
  album: string | null
  durationMs: number | null
  addedAt: number
}

export interface PlaylistDetail extends PlaylistSummary {
  rules: SmartRules | null
  entries: PlaylistEntry[]
}

export interface PlaylistCreate {
  /** empty: "My playlist #n" */
  name?: string
  description?: string | null
  kind?: PlaylistKind
  rules?: SmartRules
  /** songs to start with (manual playlists) */
  trackIds?: number[]
}

export interface PlaylistPatch {
  name?: string
  description?: string | null
  rules?: SmartRules
}

export interface AddResult {
  added: number
  /** already in the playlist (or not in the library) */
  skipped: number
}

export interface RulesPreview {
  count: number
  durationMs: number
  trackIds: number[]
}

export interface M3uExportResult {
  path: string
  written: number
  /** songs without a file in the library, left out */
  skipped: number
}

/**
 * A song heard in Listen online, kept in a playlist until it is in the library (Get this song, D219): title
 * and artist as the user confirmed them.
 */
export interface MissingSong {
  title: string
  artist: string
  album: string | null
}

export interface AddMissingResult {
  entryId: number
  /** false: the playlist already had this song (same title and artist), so nothing was added */
  added: boolean
  /** the library song in its place, when the library has it */
  trackId: number | null
}

/** Stores the "Find in store" menu searches (D77). Resonance never downloads music itself. */
export const STORES = ['bandcamp', 'qobuz', 'sevendigital', 'apple', 'amazon'] as const
export type StoreId = (typeof STORES)[number]

/* ───────── smart playlist rules ───────── */

export type RuleFieldType = 'text' | 'number' | 'date' | 'bool'

export const RULE_FIELDS = {
  title: 'text',
  artist: 'text',
  album: 'text',
  genre: 'text',
  year: 'number',
  plays: 'number',
  skips: 'number',
  duration: 'number',
  bpm: 'number',
  added: 'date',
  lastPlayed: 'date',
  liked: 'bool'
} as const satisfies Record<string, RuleFieldType>

export type RuleField = keyof typeof RULE_FIELDS

export const RULE_OPERATORS = {
  text: ['contains', 'notContains', 'is', 'isNot', 'startsWith'],
  number: ['gt', 'lt', 'eq', 'between'],
  date: ['inLast', 'notInLast'],
  bool: ['isTrue', 'isFalse']
} as const satisfies Record<RuleFieldType, readonly string[]>

export type RuleOperator = (typeof RULE_OPERATORS)[RuleFieldType][number]

export interface SmartRule {
  field: RuleField
  op: RuleOperator
  /** text, a number, or (dates) a number of days; unused for yes/no fields */
  value: string | number | null
  /** upper bound for "between" */
  value2?: number | null
}

export const SMART_SORTS = ['random', 'title', 'artist', 'album', 'added', 'lastPlayed', 'plays', 'year'] as const
export type SmartSort = (typeof SMART_SORTS)[number]

export interface SmartRules {
  match: 'all' | 'any'
  rules: SmartRule[]
  /** keep only this many songs, chosen by `sort` */
  limit: number | null
  sort: SmartSort
  desc: boolean
}

export const MAX_SMART_RULES = 20
export const MAX_SMART_LIMIT = 10_000

export const DEFAULT_SMART_RULES: SmartRules = {
  match: 'all',
  rules: [{ field: 'plays', op: 'gt', value: 3 }],
  limit: null,
  sort: 'plays',
  desc: true
}

export const isOperatorFor = (field: RuleField, op: string): op is RuleOperator => (RULE_OPERATORS[RULE_FIELDS[field]] as readonly string[]).includes(op)

/** The first operator and a sensible value when a rule switches to another field. */
export function defaultRuleFor(field: RuleField): SmartRule {
  switch (RULE_FIELDS[field]) {
    case 'text':
      return { field, op: field === 'genre' ? 'is' : 'contains', value: '' }
    case 'number':
      return { field, op: 'gt', value: field === 'year' ? 2000 : field === 'duration' ? 300 : field === 'bpm' ? 120 : 5 }
    case 'date':
      return { field, op: 'inLast', value: 30 }
    case 'bool':
      return { field, op: 'isTrue', value: null }
  }
}

/* ───────── import ───────── */

export type ImportSource = 'spotify' | 'csv' | 'm3u' | 'text' | 'youtube'

/** A song as another app or file describes it. Never audio: Resonance only reads song lists (D72). */
export interface ImportItem {
  title: string
  artist: string | null
  album: string | null
  durationMs: number | null
  isrc: string | null
  /** a file path (M3U) */
  path?: string | null
}

export interface ImportedPlaylist {
  name: string
  source: ImportSource
  items: ImportItem[]
}

export type MatchStatus = 'matched' | 'review' | 'missing'

export interface MatchResult {
  status: MatchStatus
  /** the best song in the library (also for review and, when close, missing) */
  trackId: number | null
  score: number
  /** why: ISRC, file path, or title/artist/length */
  by: 'isrc' | 'path' | 'fuzzy' | null
}

export interface ImportPreviewPlaylist extends ImportedPlaylist {
  matches: MatchResult[]
}

export interface ImportPreview {
  playlists: ImportPreviewPlaylist[]
  /** files or links that could not be read, with the reason */
  errors: { name: string; message: string }[]
}

export interface ImportCommitPlaylist {
  name: string
  source: ImportSource
  items: ImportItem[]
  /** per item: the library song to use, or null to keep a placeholder */
  trackIds: (number | null)[]
}

export const MAX_IMPORT_ITEMS = 10_000
export const MAX_IMPORT_PLAYLISTS = 200
