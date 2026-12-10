import { create } from 'zustand'

export interface WrappedTarget {
  year: number
  /** 1–12, or null for the whole year */
  month: number | null
}

/** Lyrics beside the cover in Now Playing: when the song has some (auto), or as the user last chose. */
export type NowPlayingLyrics = 'auto' | 'on' | 'off'

/** Transient view state (not persisted): overlays that sit above the routed pages. */
interface UiState {
  nowPlaying: boolean
  shortcuts: boolean
  wrapped: WrappedTarget | null
  npLyrics: NowPlayingLyrics
  setNowPlaying(open: boolean): void
  setShortcuts(open: boolean): void
  setWrapped(target: WrappedTarget | null): void
  setNpLyrics(mode: NowPlayingLyrics): void
}

export const useUi = create<UiState>((set) => ({
  nowPlaying: false,
  shortcuts: false,
  wrapped: null,
  npLyrics: 'auto',
  setNowPlaying: (nowPlaying) => set({ nowPlaying }),
  setNpLyrics: (npLyrics) => set({ npLyrics }),
  setShortcuts: (shortcuts) => set({ shortcuts }),
  setWrapped: (wrapped) => set({ wrapped })
}))
