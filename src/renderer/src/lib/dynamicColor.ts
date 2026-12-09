import { useEffect } from 'react'
import { colorsFromPalette, ensureContrast, SURFACES, type ThemeMode } from '@shared/core/color'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { useSettings } from '../stores/settings'
import { useThemeMode } from './theme'

const VARS = ['--np-hero', '--np-hero-2', '--accent', '--accent-fg'] as const

/**
 * Dynamic colour (ARCHITECTURE §7, D54): the playing cover's palette drives `--np-hero` / `--np-hero-2`
 * (player bar tint, Now Playing background) and `--accent`, each adjusted for WCAG AA in the current theme.
 * The variables are @property-registered, so gradients and accents morph over 600 ms (styles.css).
 */
export function useDynamicColor(): void {
  const enabled = useSettings((s) => s.settings?.ui.dynamicColor ?? true)
  const mode = useThemeMode((s) => s.mode)
  const currentId = usePlayer((s) => s.currentId)
  const albumPalette = useLibrary((s) => {
    const track = currentId != null ? s.trackById.get(currentId) : undefined
    return track?.albumId != null ? (s.albumById.get(track.albumId)?.palette ?? null) : null
  })

  useEffect(() => {
    const root = document.documentElement.style
    const colors = enabled ? colorsFromPalette(albumPalette, mode) : null
    if (!colors) {
      for (const v of VARS) root.removeProperty(v)
      return
    }
    root.setProperty('--np-hero', colors.hero)
    root.setProperty('--np-hero-2', colors.hero2)
    if (colors.accent && colors.accentFg) {
      root.setProperty('--accent', colors.accent)
      root.setProperty('--accent-fg', colors.accentFg)
    } else {
      root.removeProperty('--accent')
      root.removeProperty('--accent-fg')
    }
  }, [enabled, mode, albumPalette])
}

/** A page-header tint made safe for the theme's text colour (WCAG AA). */
export function heroForTheme(color: string, mode: ThemeMode): string {
  return ensureContrast(color, SURFACES[mode].fg, 4.5)
}
