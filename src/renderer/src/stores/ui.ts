import { create } from 'zustand'

export interface WrappedTarget {
  year: number
  /** 1–12, or null for the whole year */
  month: number | null
}

/** Transient view state (not persisted): overlays that sit above the routed pages. */
interface UiState {
  nowPlaying: boolean
  shortcuts: boolean
  wrapped: WrappedTarget | null
  setNowPlaying(open: boolean): void
  setShortcuts(open: boolean): void
  setWrapped(target: WrappedTarget | null): void
}

export const useUi = create<UiState>((set) => ({
  nowPlaying: false,
  shortcuts: false,
  wrapped: null,
  setNowPlaying: (nowPlaying) => set({ nowPlaying }),
  setShortcuts: (shortcuts) => set({ shortcuts }),
  setWrapped: (wrapped) => set({ wrapped })
}))
