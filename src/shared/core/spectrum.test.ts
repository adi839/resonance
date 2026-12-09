import { describe, expect, it } from 'vitest'
import { bandLevels, logBands, smoothLevels } from './spectrum'

describe('logBands', () => {
  const bands = logBands(1024, 48000, 48)

  it('covers the range in increasing, non-overlapping steps with at least one bin each', () => {
    expect(bands).toHaveLength(48)
    for (let i = 0; i < bands.length; i++) {
      expect(bands[i][1]).toBeGreaterThan(bands[i][0])
      if (i) expect(bands[i][0]).toBe(bands[i - 1][1])
    }
    expect(bands[0][0]).toBe(1) // 40 Hz at 23.4 Hz per bin
    expect(bands.at(-1)![1]).toBe(Math.round(16000 / (24000 / 1024)))
  })

  it('gives the highs many more bins than the lows (log spacing)', () => {
    const width = (b: [number, number]) => b[1] - b[0]
    expect(width(bands.at(-1)!)).toBeGreaterThan(width(bands[5]) * 5)
  })

  it('stays inside the FFT when fMax is above Nyquist', () => {
    const b = logBands(512, 22050, 32, 40, 20000)
    expect(b.at(-1)![1]).toBeLessThanOrEqual(512)
  })
})

describe('bandLevels', () => {
  it('reads the peak bin of each band, scaled to 0–1', () => {
    const freq = new Uint8Array(16)
    freq[3] = 255
    freq[9] = 128
    const out = bandLevels(freq, [[1, 5], [5, 12]], new Float32Array(2))
    expect(out[0]).toBeCloseTo(0.85, 2)
    expect(out[1]).toBeCloseTo((128 / 255) * 1.15, 2)
  })
})

describe('smoothLevels', () => {
  it('rises fast and falls slowly', () => {
    const up = new Float32Array([0])
    smoothLevels(up, new Float32Array([1]), 1 / 60)
    const down = new Float32Array([1])
    smoothLevels(down, new Float32Array([0]), 1 / 60)
    expect(up[0]).toBeGreaterThan(0.3)
    expect(1 - down[0]).toBeLessThan(0.1)
  })
})
