import { describe, expect, it } from 'vitest'
import { cleanBands, dbToGain, EQ_PRESETS, EQ_PRESET_IDS, eqPreampDb, normalizationGainDb, presetOf, type GainInputs } from './audioDsp'

const base: GainInputs = { mode: 'auto', albumFlow: false, rgTrackGain: null, rgTrackPeak: null, rgAlbumGain: null, rgAlbumPeak: null, loudnessDb: null }

describe('equalizer settings', () => {
  it('every preset has 10 bands within ±12 dB and is recognised', () => {
    for (const id of EQ_PRESET_IDS) {
      expect(EQ_PRESETS[id]).toHaveLength(10)
      expect(cleanBands(EQ_PRESETS[id])).toEqual([...EQ_PRESETS[id]])
      expect(presetOf(EQ_PRESETS[id])).toBe(id)
    }
    expect(presetOf([1, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBeNull()
  })

  it('cleans stored bands: length 10, clamped, 0.5 dB steps', () => {
    expect(cleanBands([20, -30, 1.26, Number.NaN])).toEqual([12, -12, 1.5, 0, 0, 0, 0, 0, 0, 0])
    expect(cleanBands(undefined)).toEqual(new Array(10).fill(0))
  })

  it('takes the largest boost off the pre-amp so boosting never clips', () => {
    expect(eqPreampDb(true, EQ_PRESETS.bassBoost, 0)).toBe(-6)
    expect(eqPreampDb(true, EQ_PRESETS.bassReducer, 0)).toBe(0)
    expect(eqPreampDb(true, EQ_PRESETS.flat, 3)).toBe(3)
    expect(eqPreampDb(false, EQ_PRESETS.bassBoost, 5)).toBe(0)
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3)
  })
})

describe('loudness normalisation', () => {
  it('is off when off', () => {
    expect(normalizationGainDb({ ...base, mode: 'off', rgTrackGain: -8 })).toBe(0)
  })

  it('uses track gain, or album gain for an album played in order (auto)', () => {
    const tags = { ...base, rgTrackGain: -9, rgAlbumGain: -7 }
    expect(normalizationGainDb(tags)).toBe(-5) // −9 + 4 dB lift to −14 LUFS
    expect(normalizationGainDb({ ...tags, albumFlow: true })).toBe(-3)
    expect(normalizationGainDb({ ...tags, mode: 'track', albumFlow: true })).toBe(-5)
    expect(normalizationGainDb({ ...tags, mode: 'album' })).toBe(-3)
  })

  it('falls back to the other tag when one is missing', () => {
    expect(normalizationGainDb({ ...base, mode: 'album', rgTrackGain: -6 })).toBe(-2)
    expect(normalizationGainDb({ ...base, rgAlbumGain: -10 })).toBe(-6)
  })

  it('never boosts a tagged song past full scale', () => {
    // a quiet song (+6 dB) whose peak is at 0.7 may only rise ~3.1 dB
    expect(normalizationGainDb({ ...base, rgTrackGain: 2, rgTrackPeak: 0.7 })).toBeCloseTo(3.1, 1)
    expect(normalizationGainDb({ ...base, rgTrackGain: 2, rgTrackPeak: null })).toBe(6)
  })

  it('turns untagged loud songs down from the analysed loudness, never up', () => {
    expect(normalizationGainDb({ ...base, loudnessDb: -8 })).toBe(-5)
    expect(normalizationGainDb({ ...base, loudnessDb: -22 })).toBe(0)
    expect(normalizationGainDb({ ...base, loudnessDb: -120 })).toBe(0)
    expect(normalizationGainDb({ ...base, loudnessDb: 3 })).toBe(-15)
    expect(normalizationGainDb(base)).toBe(0)
  })
})
