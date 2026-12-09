import type { Palette } from '../types'
import { hslToRgb, rgbToHsl, toHex } from './palette'

/**
 * Colour maths for dynamic theming (ARCHITECTURE §7, D54): every colour taken from a cover is nudged in
 * lightness until it keeps WCAG AA contrast with the text drawn on or next to it.
 */

export type ThemeMode = 'dark' | 'light'

/** Theme surfaces the colours are checked against (keep in step with styles.css). */
export const SURFACES: Record<ThemeMode, { fg: string; bg: string }> = {
  dark: { fg: '#fafafa', bg: '#0f0f12' },
  light: { fg: '#111114', bg: '#ffffff' }
}

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

/** WCAG relative luminance, 0 (black) – 1 (white). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex)
  if (!rgb) return 0
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * The colour closest to `hex` (same hue and saturation, lightness moved as little as possible)
 * whose contrast with `against` is at least `ratio`. Moves away from `against`: darker against light, lighter against dark.
 */
export function ensureContrast(hex: string, against: string, ratio: number): string {
  const rgb = parseHex(hex)
  if (!rgb) return hex
  const norm = toHex(...rgb)
  if (contrast(norm, against) >= ratio) return norm
  const [h, s, l] = rgbToHsl(...rgb)
  const lighten = luminance(against) < 0.18
  // binary search on lightness between the current value and the extreme in the chosen direction
  let lo = l
  let hi = lighten ? 1 : 0
  const at = (x: number): string => toHex(...hslToRgb(h, s, x))
  if (contrast(at(hi), against) < ratio) return at(hi)
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (contrast(at(mid), against) >= ratio) hi = mid
    else lo = mid
  }
  return at(hi)
}

/** Black or white text, whichever reads better on `bg`. */
export function readableOn(bg: string): string {
  return contrast(bg, '#000000') >= contrast(bg, '#ffffff') ? '#000000' : '#ffffff'
}

export function saturation(hex: string): number {
  const rgb = parseHex(hex)
  return rgb ? rgbToHsl(...rgb)[1] : 0
}

export interface DynamicColors {
  /** main tint behind Now Playing / player bar; text on it (theme fg) has ≥ 4.5:1 */
  hero: string
  /** deeper second stop for gradients; theme fg has ≥ 7:1 */
  hero2: string
  /** accent for controls and highlights; ≥ 4.5:1 against the page background. null = keep the theme accent */
  accent: string | null
  accentFg: string | null
}

const first = (...c: (string | undefined)[]): string | undefined => c.find((x) => x && parseHex(x))

/** Below this HSL saturation a cover colour is too grey to make a good accent. */
const MIN_ACCENT_SAT = 0.28

/** Theme colours for a cover palette; null when the cover has no usable colour. */
export function colorsFromPalette(p: Palette | null | undefined, mode: ThemeMode): DynamicColors | null {
  if (!p) return null
  const { fg, bg } = SURFACES[mode]
  const heroSrc = mode === 'dark' ? first(p.darkVibrant, p.vibrant, p.darkMuted, p.dominant, p.muted) : first(p.lightVibrant, p.lightMuted, p.vibrant, p.dominant, p.muted)
  if (!heroSrc) return null
  const hero = ensureContrast(heroSrc, fg, 4.5)
  const hero2Src = mode === 'dark' ? first(p.darkMuted, p.muted, p.dominant) : first(p.lightMuted, p.muted, p.dominant)
  const hero2 = ensureContrast(hero2Src ?? heroSrc, fg, 7)
  // start from the most vivid colour and let ensureContrast darken/lighten it only as much as needed
  const accentSrc = (mode === 'dark' ? [p.vibrant, p.lightVibrant, p.dominant, p.muted] : [p.vibrant, p.darkVibrant, p.dominant, p.darkMuted]).find(
    (c) => c && parseHex(c) && saturation(c) >= MIN_ACCENT_SAT
  )
  const accent = accentSrc ? ensureContrast(accentSrc, bg, 4.5) : null
  return { hero, hero2, accent, accentFg: accent ? readableOn(accent) : null }
}
