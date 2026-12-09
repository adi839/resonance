import { create } from 'zustand'
import type { ThemeMode } from '@shared/core/color'

/** The theme actually shown (the "system" setting resolved). Set by App's useTheme. */
export const useThemeMode = create<{ mode: ThemeMode }>(() => ({ mode: 'dark' }))
