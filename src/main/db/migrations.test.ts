import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './migrations'
import { makeTestDb } from './testDb'

describe('migrations', () => {
  it('are numbered 1…n in order', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1))
  })

  it('drop a song’s audio analysis when its file changes, keep it when only tags or the path change', () => {
    const t = makeTestDb()
    const id = t.track('Song', 'Artist', null)
    const analysed = (): boolean => !!t.db.prepare('SELECT 1 FROM audio_features WHERE track_id = ?').get(id)
    const analyse = (): void => {
      t.db.prepare("INSERT OR REPLACE INTO audio_features (track_id, extractor, version, analyzed_at) VALUES (?, 'resonance-dsp', 1, 0)").run(id)
    }
    analyse()
    t.db.prepare("UPDATE tracks SET title = 'Renamed', path = 'C:/m/moved.mp3' WHERE id = ?").run(id)
    expect(analysed()).toBe(true)
    t.db.prepare('UPDATE tracks SET size = size, mtime_ms = mtime_ms WHERE id = ?').run(id)
    expect(analysed()).toBe(true)
    t.db.prepare('UPDATE tracks SET mtime_ms = mtime_ms + 1000 WHERE id = ?').run(id)
    expect(analysed()).toBe(false)
    analyse()
    t.db.prepare('UPDATE tracks SET size = size + 1 WHERE id = ?').run(id)
    expect(analysed()).toBe(false)
  })
})
