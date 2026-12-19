import type { OutputChoice } from './core/audioOutputs'

export type ThemeMode = 'dark' | 'light' | 'system'
export type NormalizationMode = 'off' | 'auto' | 'track' | 'album'
/** the right column; 'online' is Listen online (D196), never reopened by itself at start */
export type RightPanel = 'queue' | 'lyrics' | 'info' | 'online' | null
/** the service Listen online searches and shows (D204, D223): 'youtube' is YouTube Music, 'videos' YouTube */
export type ListenServiceSetting = 'youtube' | 'videos' | 'spotify'

export interface Settings {
  onboarded: boolean
  theme: ThemeMode
  playback: {
    volume: number
    muted: boolean
    crossfadeSec: number
    gapless: boolean
    normalization: NormalizationMode
    preampDb: number
    eqEnabled: boolean
    eqPreset: string
    eqBands: number[]
    /** the audio devices ticked to play on, all at once when there are several (D228); none: the system default */
    outputs: OutputChoice[]
  }
  autoplay: boolean
  smartShuffle: boolean
  /** analyse songs in the background for the recommender (pauses on battery) */
  audioAnalysis: boolean
  online: {
    enabled: boolean
    lyrics: boolean
    coverArt: boolean
    lastfmApiKey: string
    contactUrl: string
    /** offer free, legal downloads for songs missing from playlists (D186) */
    freeDownloads: boolean
    /** where they are saved; '' = "Resonance Downloads" in the Music folder. Set only through the folder dialog. */
    downloadFolder: string
    /** prefer FLAC when a source has it (much bigger files) */
    losslessDownloads: boolean
    /** Listen online (D196): YouTube Music's own site in the sidebar, to search and play songs you don't have */
    listenOnline: boolean
    /** which service its search box and pages use: the panel's switch (D204) */
    listenService: ListenServiceSetting
    /** new versions from the app's GitHub releases, downloaded in the background, installed on close (D213) */
    autoUpdate: boolean
  }
  history: { paused: boolean }
  lyrics: { saveLrcFiles: boolean }
  ui: {
    sidebarCollapsed: boolean
    rightPanel: RightPanel
    visualizer: boolean
    /** tint the player and accent colour from the playing cover */
    dynamicColor: boolean
    closeToTray: boolean
    globalMediaKeys: boolean
    /** a headset with one button that only sends play/pause: two presses skip, three go back (D232) */
    headsetPresses: boolean
  }
}

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  theme: 'dark',
  playback: {
    volume: 0.8,
    muted: false,
    crossfadeSec: 0,
    gapless: true,
    normalization: 'auto',
    preampDb: 0,
    eqEnabled: false,
    eqPreset: 'flat',
    eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    outputs: []
  },
  autoplay: true,
  smartShuffle: true,
  audioAnalysis: true,
  online: {
    enabled: true,
    lyrics: true,
    coverArt: true,
    lastfmApiKey: '',
    contactUrl: '',
    freeDownloads: true,
    downloadFolder: '',
    losslessDownloads: false,
    listenOnline: true,
    listenService: 'youtube',
    autoUpdate: true
  },
  history: { paused: false },
  lyrics: { saveLrcFiles: false },
  ui: {
    sidebarCollapsed: false,
    rightPanel: null,
    visualizer: true,
    dynamicColor: true,
    closeToTray: false,
    globalMediaKeys: false,
    headsetPresses: false
  }
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends object ? DeepPartial<T[K]> : T[K]
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Merge `patch` into `base`, recursing into plain objects; arrays and primitives replace. Unknown keys are dropped. */
/** Settings whose values are a closed set (some nullable): a patch must name one of them. */
const ENUMS: Record<string, readonly unknown[]> = {
  theme: ['dark', 'light', 'system'],
  rightPanel: ['queue', 'lyrics', 'info', 'online', null],
  normalization: ['off', 'auto', 'track', 'album'],
  listenService: ['youtube', 'videos', 'spotify']
}

export function mergeSettings<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return base
  const out: Record<string, unknown> = { ...base }
  for (const key of Object.keys(base)) {
    if (!(key in patch)) continue
    const b = (base as Record<string, unknown>)[key]
    const p = patch[key]
    if (isPlainObject(b)) out[key] = mergeSettings(b, p)
    else if (key in ENUMS) {
      if (ENUMS[key].includes(p)) out[key] = p
    } else if (p !== undefined && typeof p === typeof b) out[key] = p
  }
  return out as T
}
