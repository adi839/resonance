import { describe, expect, it } from 'vitest'
import { colorsFromPalette, contrast, ensureContrast, luminance, readableOn, SURFACES } from './color'

describe('contrast', () => {
  it('matches the WCAG reference values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
    expect(luminance('#fff')).toBeCloseTo(1, 5)
  })
})

describe('ensureContrast', () => {
  it('leaves colours that already pass alone', () => {
    expect(ensureContrast('#1a1a40', '#fafafa', 4.5)).toBe('#1a1a40')
  })

  it('darkens against light text and lightens against a dark page, keeping the hue', () => {
    const dark = ensureContrast('#e0a030', '#fafafa', 4.5)
    expect(contrast(dark, '#fafafa')).toBeGreaterThanOrEqual(4.5)
    expect(luminance(dark)).toBeLessThan(luminance('#e0a030'))
    const light = ensureContrast('#402080', '#0f0f12', 4.5)
    expect(contrast(light, '#0f0f12')).toBeGreaterThanOrEqual(4.5)
    expect(luminance(light)).toBeGreaterThan(luminance('#402080'))
  })

  it('moves lightness as little as needed (close to the threshold)', () => {
    const c = ensureContrast('#e0a030', '#fafafa', 4.5)
    expect(contrast(c, '#fafafa')).toBeLessThan(4.7)
  })
})

describe('readableOn', () => {
  it('picks black on light colours and white on dark ones', () => {
    expect(readableOn('#ffe066')).toBe('#000000')
    expect(readableOn('#2a1050')).toBe('#ffffff')
  })
})

describe('colorsFromPalette', () => {
  const palette = { vibrant: '#e8b13a', darkVibrant: '#8a5a10', lightVibrant: '#f5d58a', muted: '#9a8a70', darkMuted: '#4a4030', lightMuted: '#d8ccb8' }

  for (const mode of ['dark', 'light'] as const) {
    it(`keeps WCAG AA in the ${mode} theme`, () => {
      const c = colorsFromPalette(palette, mode)!
      const { fg, bg } = SURFACES[mode]
      expect(contrast(c.hero, fg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.hero2, fg)).toBeGreaterThanOrEqual(7)
      expect(contrast(c.accent!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.accentFg!, c.accent!)).toBeGreaterThanOrEqual(4.5)
    })
  }

  it('derives the light-theme accent from the vivid colour, darkened only as far as AA needs', () => {
    const c = colorsFromPalette({ vibrant: '#3a2cff', darkVibrant: '#08016f' }, 'light')!
    expect(c.accent).toBe('#3a2cff') // already 4.5:1 on white: kept as is, not swapped for the dark variant
  })

  it('keeps the theme accent when the cover is grey', () => {
    const c = colorsFromPalette({ vibrant: '#808080', dominant: '#7a7a7a', darkMuted: '#333333' }, 'dark')!
    expect(c.accent).toBeNull()
    expect(contrast(c.hero, SURFACES.dark.fg)).toBeGreaterThanOrEqual(4.5)
  })

  it('returns null without a palette', () => {
    expect(colorsFromPalette(null, 'dark')).toBeNull()
    expect(colorsFromPalette({}, 'dark')).toBeNull()
  })
})
