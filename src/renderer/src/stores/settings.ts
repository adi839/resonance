import { create } from 'zustand'
import type { DeepPartial, Settings } from '@shared/settings'

interface SettingsState {
  settings: Settings | null
  update(patch: DeepPartial<Settings>): Promise<void>
}

export const useSettings = create<SettingsState>((set) => ({
  settings: null,
  async update(patch) {
    const next = await window.resonance.settings.set(patch)
    set({ settings: next })
  }
}))

export async function initSettingsSync(): Promise<() => void> {
  const s = await window.resonance.settings.get()
  useSettings.setState({ settings: s })
  return window.resonance.settings.onChanged((next) => useSettings.setState({ settings: next }))
}
