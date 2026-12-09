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

export type PlayerCommand =
  | { type: 'toggle' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'seek'; ms: number }
  | { type: 'volume'; value: number }
  | { type: 'stop' }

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

export interface SearchResults {
  query: string
  top: SearchHit | null
  tracks: SearchHit[]
  albums: SearchHit[]
  artists: SearchHit[]
  genres: SearchHit[]
  tookMs: number
  /** the typo/substring index was consulted */
  usedTrigram: boolean
}
