import { create } from 'zustand'
import type { PlayerCommand } from '@shared/types'

/** Where a button press came from: Windows' media controls (headphones, keyboards), a global media key, or the tray and taskbar. */
export type ButtonSource = 'windows' | 'keys' | 'app'

export interface ButtonPress {
  type: PlayerCommand['type']
  via: ButtonSource
  /** how many presses of one button made it (2 = "next", 3 = "previous"); 1 for an ordinary press */
  presses: number
  at: number
}

/** The last button press Resonance got (D232): Settings shows it, so a press on the headphones can be checked. */
export const useButtons = create<{ last: ButtonPress | null }>(() => ({ last: null }))

export function noteButton(c: PlayerCommand, via: ButtonSource, presses = 1): void {
  useButtons.setState({ last: { type: c.type, via, presses, at: Date.now() } })
}
