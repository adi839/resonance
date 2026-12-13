import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings } from './settings'

const base = () => structuredClone(DEFAULT_SETTINGS)

describe('mergeSettings', () => {
  it('merges nested patches and keeps other keys', () => {
    const s = mergeSettings(base(), { playback: { volume: 0.3 } })
    expect(s.playback.volume).toBe(0.3)
    expect(s.playback.gapless).toBe(DEFAULT_SETTINGS.playback.gapless)
  })

  it('ignores values of the wrong type and unknown keys', () => {
    const s = mergeSettings(base(), { playback: { volume: 'loud' }, bogus: 1 })
    expect(s.playback.volume).toBe(DEFAULT_SETTINGS.playback.volume)
    expect('bogus' in s).toBe(false)
  })

  it('accepts nullable enum values both ways (right panel)', () => {
    const open = mergeSettings(base(), { ui: { rightPanel: 'queue' } })
    expect(open.ui.rightPanel).toBe('queue')
    expect(mergeSettings(open, { ui: { rightPanel: null } }).ui.rightPanel).toBeNull()
    expect(mergeSettings(open, { ui: { rightPanel: 'sideways' } }).ui.rightPanel).toBe('queue')
  })

  it('only accepts the services Listen online offers (D204)', () => {
    expect(DEFAULT_SETTINGS.online.listenService).toBe('youtube')
    expect(mergeSettings(base(), { online: { listenService: 'spotify' } }).online.listenService).toBe('spotify')
    expect(mergeSettings(base(), { online: { listenService: 'soundcloud' } }).online.listenService).toBe('youtube')
  })

  it('only accepts known themes', () => {
    expect(mergeSettings(base(), { theme: 'light' }).theme).toBe('light')
    expect(mergeSettings(base(), { theme: 'neon' }).theme).toBe(DEFAULT_SETTINGS.theme)
  })
})
