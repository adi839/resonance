import { create } from 'zustand'

/** Transient view state (not persisted): overlays that sit above the routed pages. */
interface UiState {
  nowPlaying: boolean
  shortcuts: boolean
  setNowPlaying(open: boolean): void
  setShortcuts(open: boolean): void
}

export const useUi = create<UiState>((set) => ({
  nowPlaying: false,
  shortcuts: false,
  setNowPlaying: (nowPlaying) => set({ nowPlaying }),
  setShortcuts: (shortcuts) => set({ shortcuts })
}))
