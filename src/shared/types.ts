/** Shared domain types used by main, preload and renderer. Plain data only (structured-clone safe). */

export interface Palette {
  vibrant?: string
  darkVibrant?: string
  lightVibrant?: string
  muted?: string
  darkMuted?: string
  lightMuted?: string
  dominant?: string
}

export interface TrackRow {
  id: number
  title: string
  /** Display credit as tagged, e.g. "Artist feat. Other" */
  artist: string
  /** Primary + featured artist ids, primary first */
  artistIds: number[]
  albumId: number | null
  album: string | null
  albumArtist: string | null
  trackNo: number | null
  discNo: number | null
  year: number | null
  durationMs: number
  genreIds: number[]
  coverHash: string | null
  folderId: number
  path: string
  codec: string | null
  bitrate: number | null
  lossless: boolean
  playable: boolean
  addedAt: number
  /** ReplayGain (dB / linear peak), null when untagged */
  rgTrackGain: number | null
  rgTrackPeak: number | null
  rgAlbumGain: number | null
  rgAlbumPeak: number | null
}

export interface AlbumRow {
  id: number
  title: string
  artist: string | null
  artistId: number | null
  year: number | null
  coverHash: string | null
  palette: Palette | null
  trackCount: number
  durationMs: number
  isCompilation: boolean
  addedAt: number
}

export interface ArtistRow {
  id: number
  name: string
  sortName: string
  trackCount: number
  albumCount: number
  coverHash: string | null
}

export interface GenreRow {
  id: number
  name: string
  trackCount: number
}

export interface Folder {
  id: number
  path: string
  enabled: boolean
  addedAt: number
  lastScanAt: number | null
  trackCount: number
}

export type ScanPhase = 'idle' | 'walking' | 'parsing' | 'finalizing'

export interface ScanProgress {
  running: boolean
  phase: ScanPhase
  done: number
  total: number
  added: number
  updated: number
  removed: number
  startedAt: number | null
  finishedAt: number | null
  error?: string
}

export interface LibraryDelta {
  added: number[]
  updated: number[]
  removed: number[]
}

export interface TracksPage {
  rows: TrackRow[]
  total: number
  next: number | null
}

export type ContextType =
  | 'album'
  | 'artist'
  | 'genre'
  | 'folder'
  | 'playlist'
  | 'liked'
  | 'search'
  | 'library'
  | 'mix'
  | 'radio'
  | 'queue'

export interface PlayContext {
  type: ContextType
  id: string
  name: string
  trackIds: number[]
}

export type PlayerCommand = (
  | { type: 'toggle' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'seek'; ms: number }
  | { type: 'volume'; value: number }
  | { type: 'stop' }
) & {
  /** from a global media key: it goes to whichever player is in use, Listen online's too (D198) */
  key?: boolean
}

/** Saved between restarts (DECISIONS D34). `queue` is the full queue core state (shared/core/queue.ts). */
export interface PersistedPlayerState {
  queue: import('./core/queue').QueueState | null
  trackId: number | null
  positionMs: number
  savedAt: number
}

/** Renderer → main save request. `queue` is only sent when it changed; position goes every 5 s. */
export interface PlayerSave {
  queue?: import('./core/queue').QueueState
  trackId: number | null
  positionMs: number
  /** the last save before quitting */
  final?: boolean
}

/** What the tray, taskbar buttons (and later the mini-player) show. */
export interface PlayerSnapshot {
  trackId: number | null
  title: string | null
  artist: string | null
  isPlaying: boolean
  canPrev: boolean
  canNext: boolean
}

export type SearchKind = 'track' | 'album' | 'artist' | 'genre'

export interface SearchHit {
  kind: SearchKind
  id: number
  /** 0–1 match quality */
  score: number
}

/** A song whose stored lyrics match the query (and whose title, artist and album don't). */
/** Likes and negative signals (M6). */
export type { MixKind } from './core/recommender/mixes'
import type { MixKind } from './core/recommender/mixes'

/** A "Made for you" mix as the Home shelf shows it (titles are localised in the renderer from kind/slot). */
export interface MixSummary {
  /** 'daily-1' … 'daily-6', 'discover', 'on-repeat', 'repeat-rewind', 'time-capsule', 'recently-added' */
  key: string
  kind: MixKind
  slot: number
  trackCount: number
  /** up to four songs from different albums, for the cover collage */
  coverTrackIds: number[]
  /** the mix's main artists, for the subtitle */
  artistIds: number[]
  /** "Because you listened to …" */
  because: number[]
  decade: number | null
  /** built from the library alone: no listening history yet */
  coldStart: boolean
  generatedAt: number
}

export interface MixDetail extends MixSummary {
  trackIds: number[]
  /** never played before */
  novel: number[]
  /** [song, the favourite it was found from] */
  reasons: [number, number][]
}

export type RadioSeed = { type: 'track' | 'artist' | 'album'; id: number } | { type: 'tracks'; ids: number[] }

export interface RecItem {
  id: number
  /** the song this one was found from */
  reason: number | null
  novel: boolean
}

export interface RadioResult {
  /** what the station opens with: the seed song, or the artist's / album's best-loved song */
  start: number[]
  picks: RecItem[]
}

export interface FeedbackState {
  /** liked tracks, newest first (`at` = when liked) */
  liked: { id: number; at: number }[]
  /** "Hide from recommendations" */
  hidden: number[]
  /** "Don't recommend this artist" */
  blockedArtists: number[]
}

export interface LyricsSearchHit {
  id: number
  score: number
  /** the matching line, as written */
  line: string
}

export interface SearchResults {
  query: string
  top: SearchHit | null
  tracks: SearchHit[]
  albums: SearchHit[]
  artists: SearchHit[]
  genres: SearchHit[]
  /** songs found through their lyrics (M5): only lyrics already stored locally are searched */
  lyrics: LyricsSearchHit[]
  tookMs: number
  /** the typo/substring index was consulted */
  usedTrigram: boolean
}

/* ───────── History & stats (M4) ───────── */

export type EndReason = import('./core/playClassifier').EndReason
export type PlaySource = 'user' | 'autoplay' | 'smart_shuffle' | 'radio' | 'mix'

/** What the renderer reports when a play ends. Main classifies it (shared/core/playClassifier.ts). */
export interface PlayEventInput {
  trackId: number
  /** ms epoch: when audio first played / was last heard */
  startedAt: number
  endedAt: number
  /** time actually heard (shared/core/listenClock.ts) */
  msListened: number
  /** the engine's duration; 0 = unknown (main falls back to the tags) */
  durationMs: number
  endReason: EndReason
  contextType: ContextType | null
  contextId: string | null
  source: PlaySource
}

/** A card in Home's "Recently played": the context something was played from (or the track's album). */
export interface RecentItem {
  kind: 'album' | 'artist' | 'genre' | 'track'
  id: number
  /** the last track played from it */
  trackId: number
  playedAt: number
}

export type StatsRange = '4w' | '6m' | 'all'

/** One row of a top list; `id` is a track, artist, album or genre id. */
export interface TopEntry {
  id: number
  /** counted plays */
  plays: number
  /** time listened, ms */
  ms: number
}

export interface StatsOverview {
  range: StatsRange
  /** window start (null = all time) and end, ms epoch */
  from: number | null
  to: number
  totalMs: number
  plays: number
  skips: number
  tracks: number
  artists: number
  /** ms listened by local weekday (0 = Sunday) × hour, by start time */
  heatmap: number[][]
  /** listening over time: one bucket per local day (4w), week (6m) or month (all); `start` = 'YYYY-MM-DD' */
  series: { start: string; ms: number }[]
  seriesUnit: 'day' | 'week' | 'month'
  /** consecutive local days with a counted play (D37); current = ending today or yesterday */
  streak: { current: number; longest: number; longestEnd: string | null }
  top: { tracks: TopEntry[]; artists: TopEntry[]; albums: TopEntry[]; genres: TopEntry[] }
  mostSkipped: { id: number; skips: number; plays: number }[]
  /** top 10 % all-time affinity, not played for 60+ days (D38) */
  forgotten: { id: number; plays: number; lastPlayedAt: number }[]
  /** all time: first event, and counted plays (cold start below 20, D41) */
  firstPlayedAt: number | null
  totalCountedAllTime: number
  tookMs: number
}

/** A year with listening history, and the months (1–12) of it that have some. */
export interface WrappedPeriod {
  year: number
  months: number[]
}

export interface WrappedData {
  year: number
  /** 1–12, or null for the whole year */
  month: number | null
  from: number
  to: number
  totalMs: number
  plays: number
  tracks: number
  artists: number
  albums: number
  /** heard for the first time ever in this period */
  newTracks: number
  newArtists: number
  topTracks: TopEntry[]
  topArtists: TopEntry[]
  topAlbums: TopEntry[]
  topGenres: TopEntry[]
  /** ms listened by local hour of day */
  hours: number[]
  /** local date 'YYYY-MM-DD' */
  busiestDay: { date: string; ms: number } | null
  longestStreak: number
  /** whole-year Wrapped: the month with the most listening (1–12) */
  topMonth: { month: number; ms: number } | null
  /** the first track played in the period */
  firstTrack: { id: number; at: number } | null
  /** total of the previous period of the same length (null = no history then) */
  previousMs: number | null
  tookMs: number
}

export interface ExportRect {
  x: number
  y: number
  width: number
  height: number
}

/* ───────── Lyrics (M5) ───────── */

export type { LrcLine, LrcWord } from './core/lrc'

/** where the lyrics came from (brief §F order: sidecar → embedded synced → LRCLIB → plain) */
export type LyricsSource = 'lrc_file' | 'sylt' | 'embedded_lrc' | 'uslt' | 'lrclib'
/** why there are no synced lyrics */
export type LyricsMiss = 'not_found' | 'offline' | 'error' | 'unavailable'

export interface LyricsResult {
  trackId: number
  source: LyricsSource | null
  synced: boolean
  /** synced lines, times as written (apply offsetMs + userOffsetMs when looking up) */
  lines: import('./core/lrc').LrcLine[]
  /** unsynced text (also the text of synced lyrics, for search and copy) */
  plain: string | null
  instrumental: boolean
  hasWordTiming: boolean
  /** the lyrics' own [offset:] tag; "+" = show sooner */
  offsetMs: number
  /** the user's per-track adjustment, same direction */
  userOffsetMs: number
  /** set when nothing synced was found: why (offline = online lyrics are off) */
  miss: LyricsMiss | null
}
