import { describe, expect, it } from 'vitest'
import { computePalette, hslToRgb, rgbToHsl, toHex } from './palette'

function image(pixels: [number, number, number][], repeat = 1): Uint8Array {
  const out = new Uint8Array(pixels.length * repeat * 3)
  let o = 0
  for (let r = 0; r < repeat; r++) {
    for (const [a, b, c] of pixels) {
      out[o++] = a
      out[o++] = b
      out[o++] = c
    }
  }
  return out
}

function hue(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255)[0] * 360
}

describe('palette', () => {
  it('round-trips HSL conversion', () => {
    for (const rgb of [
      [255, 0, 0],
      [12, 200, 99],
      [128, 128, 128],
      [10, 20, 240]
    ] as [number, number, number][]) {
      const [h, s, l] = rgbToHsl(...rgb)
      const back = hslToRgb(h, s, l)
      back.forEach((v, i) => expect(Math.abs(v - rgb[i])).toBeLessThanOrEqual(1))
    }
  })

  it('formats hex', () => {
    expect(toHex(255, 16, 0)).toBe('#ff1000')
  })

  it('finds a red vibrant swatch in a red image', () => {
    const p = computePalette(image([[220, 30, 40]], 400))
    expect(p.vibrant).toBeDefined()
    const h = hue(p.vibrant!)
    expect(h < 15 || h > 345).toBe(true)
    expect(p.dominant).toBe('#dc1e28')
  })

  it('reports the majority colour as dominant', () => {
    const px = image([[20, 40, 200]], 300)
    const minority = image([[240, 200, 30]], 100)
    const all = new Uint8Array(px.length + minority.length)
    all.set(px)
    all.set(minority, px.length)
    const p = computePalette(all)
    expect(p.dominant).toBe('#1428c8')
  })

  it('always provides vibrant, darkVibrant and darkMuted for theming', () => {
    const grey = computePalette(image([[128, 128, 128]], 100))
    expect(grey.vibrant).toMatch(/^#[0-9a-f]{6}$/)
    expect(grey.darkVibrant).toMatch(/^#[0-9a-f]{6}$/)
    expect(grey.darkMuted).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('skips transparent pixels in RGBA input', () => {
    const rgba = new Uint8Array(200 * 4)
    for (let i = 0; i < 200; i++) {
      const transparent = i % 2 === 0
      rgba.set(transparent ? [255, 255, 255, 0] : [30, 160, 60, 255], i * 4)
    }
    const p = computePalette(rgba, 4)
    expect(p.dominant).toBe('#1ea03c')
  })

  it('returns an empty palette for an empty image', () => {
    expect(computePalette(new Uint8Array(0))).toEqual({})
  })
})
