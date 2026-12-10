/**
 * Playback DSP settings (M7, DECISIONS D157–D158): the 10-band equalizer and loudness normalisation.
 * Pure functions; the audio engine applies the numbers with Web Audio nodes.
 */

/** Centre frequencies of the 10 bands (ISO octave bands). The first is a low shelf, the last a high shelf. */
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const
export const EQ_BAND_COUNT = EQ_FREQUENCIES.length
export const EQ_MAX_DB = 12
/** Q of the peaking bands: about one octave wide, so neighbouring bands blend smoothly. */
export const EQ_Q = 1.41

export type EqPresetId =
  | 'flat'
  | 'bassBoost'
  | 'bassReducer'
  | 'trebleBoost'
  | 'vocal'
  | 'rock'
  | 'pop'
  | 'jazz'
  | 'classical'
  | 'electronic'
  | 'hipHop'
  | 'acoustic'
  | 'lateNight'

export const EQ_PRESETS: Record<EqPresetId, readonly number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bassBoost: [6, 5, 4, 2, 0.5, 0, 0, 0, 0, 0],
  bassReducer: [-6, -5, -4, -2, -0.5, 0, 0, 0, 0, 0],
  trebleBoost: [0, 0, 0, 0, 0, 0.5, 2, 3.5, 5, 6],
  vocal: [-2, -2, -1, 0.5, 2.5, 3.5, 3, 1.5, 0, -1],
  rock: [4.5, 3.5, 2, 0.5, -1, -1, 0.5, 2, 3.5, 4.5],
  pop: [-1, 0, 1.5, 3, 3.5, 2.5, 1, 0, -0.5, -1],
  jazz: [3, 2, 1, 1.5, -1, -1, 0, 1, 2, 3],
  classical: [3.5, 2.5, 1.5, 1, -0.5, -0.5, 0, 1.5, 2.5, 3.5],
  electronic: [5, 4, 1.5, 0, -1.5, 1, 0.5, 1.5, 4, 5],
  hipHop: [5, 4.5, 2, 2.5, -0.5, -0.5, 1, -0.5, 1.5, 2.5],
  acoustic: [3, 2.5, 2, 1, 1.5, 1.5, 2.5, 3, 2.5, 1.5],
  /** quiet listening: lifts the lows and highs the ear loses at low volume, tames the harsh middle */
  lateNight: [4, 3, 1.5, 0, -1, -1.5, -1, 0, 1.5, 3]
}

export const EQ_PRESET_IDS = Object.keys(EQ_PRESETS) as EqPresetId[]

export const isPresetId = (id: string): id is EqPresetId => id in EQ_PRESETS

/** Clamp and round a band list to 10 values in [−12, +12] dB, 0.5 dB steps. */
export function cleanBands(bands: readonly number[] | null | undefined): number[] {
  return Array.from({ length: EQ_BAND_COUNT }, (_, i) => {
    const v = Number(bands?.[i] ?? 0)
    return Number.isFinite(v) ? Math.round(Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, v)) * 2) / 2 : 0
  })
}

/** The preset these bands are exactly (if any), so the picker can show "Custom" otherwise. */
export function presetOf(bands: readonly number[]): EqPresetId | null {
  const b = cleanBands(bands)
  return EQ_PRESET_IDS.find((id) => EQ_PRESETS[id].every((v, i) => v === b[i])) ?? null
}

/**
 * Gain in front of the equalizer: the user's pre-amp minus the largest boost, so boosting a band
 * never pushes a full-scale song into clipping (D157). Off = unity.
 */
export function eqPreampDb(enabled: boolean, bands: readonly number[], preampDb: number): number {
  if (!enabled) return 0
  const boost = Math.max(0, ...cleanBands(bands))
  return Math.max(-24, Math.min(EQ_MAX_DB, preampDb) - boost)
}

export const dbToGain = (db: number): number => 10 ** (db / 20)

/* ───────── loudness normalisation ───────── */

export type NormalizationMode = 'off' | 'auto' | 'track' | 'album'

/** ReplayGain 2 levels songs to −18 LUFS; Resonance plays them at −14 LUFS, like streaming services (D158). */
export const NORMALIZATION_LIFT_DB = 4
/** RMS (dBFS) of a song's analysed middle that counts as "already at the target level" for untagged songs. */
export const LOUDNESS_TARGET_RMS_DB = -13
export const MAX_CUT_DB = -15

export interface GainInputs {
  mode: NormalizationMode
  /** the song is played as part of its album, in order (auto mode then uses the album gain) */
  albumFlow: boolean
  rgTrackGain: number | null
  rgTrackPeak: number | null
  rgAlbumGain: number | null
  rgAlbumPeak: number | null
  /** unweighted RMS of the analysed excerpt, dBFS (background analysis), when there are no tags */
  loudnessDb: number | null
}

/**
 * The gain (dB) for one song. ReplayGain tags win: album gain for an album played in order (auto) or
 * always (album), track gain otherwise, each falling back to the other. A boost never lifts the tagged
 * peak above full scale. Songs without tags are only turned down, from the analysed loudness.
 */
export function normalizationGainDb(g: GainInputs): number {
  if (g.mode === 'off') return 0
  const album = g.mode === 'album' || (g.mode === 'auto' && g.albumFlow)
  const pick = album
    ? g.rgAlbumGain != null ? { gain: g.rgAlbumGain, peak: g.rgAlbumPeak } : g.rgTrackGain != null ? { gain: g.rgTrackGain, peak: g.rgTrackPeak } : null
    : g.rgTrackGain != null ? { gain: g.rgTrackGain, peak: g.rgTrackPeak } : g.rgAlbumGain != null ? { gain: g.rgAlbumGain, peak: g.rgAlbumPeak } : null
  if (pick && Number.isFinite(pick.gain)) {
    let db = pick.gain + NORMALIZATION_LIFT_DB
    if (db > 0 && pick.peak != null && pick.peak > 0) db = Math.min(db, -20 * Math.log10(pick.peak))
    return round1(Math.max(MAX_CUT_DB, Math.min(EQ_MAX_DB, db)))
  }
  if (g.loudnessDb != null && Number.isFinite(g.loudnessDb) && g.loudnessDb > -70) {
    return round1(Math.max(MAX_CUT_DB, Math.min(0, LOUDNESS_TARGET_RMS_DB - g.loudnessDb)))
  }
  return 0
}

const round1 = (x: number): number => Math.round(x * 10) / 10
