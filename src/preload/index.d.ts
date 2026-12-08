import type { ResonanceApi } from '../shared/ipc/contract'

declare global {
  interface Window {
    resonance: ResonanceApi
  }
}

export {}
