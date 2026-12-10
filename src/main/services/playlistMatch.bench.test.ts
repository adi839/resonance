import { describe, expect, it } from 'vitest'
import type { ImportItem } from '@shared/playlists'
import { MatchIndex, type MatchTrack } from '@shared/core/playlistMatch'

/** Matching at library scale: 20,000 songs, a 5,000-song import. Run with BENCH=1. */
describe.skipIf(!process.env.BENCH)('playlist matching at 20k tracks', () => {
  it('builds the index and matches thousands of songs quickly', () => {
    const syl = ['ka', 'lo', 'mi', 'ra', 'ne', 'so', 'tu', 'vi', 'ba', 'de', 'fo', 'gu', 'ri', 'sha', 'mon', 'tel', 'dar', 'quin']
    let seed = 11
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const word = (): string => Array.from({ length: 2 + Math.floor(rnd() * 2) }, () => syl[Math.floor(rnd() * syl.length)]).join('')
    const phrase = (n: number): string => Array.from({ length: n }, word).join(' ')
    const artists = Array.from({ length: 1500 }, () => phrase(1 + Math.floor(rnd() * 2)))
    const tracks: MatchTrack[] = Array.from({ length: 20_000 }, (_, i) => ({
      id: i + 1,
      title: phrase(1 + Math.floor(rnd() * 4)),
      artists: [artists[Math.floor(rnd() * artists.length)]],
      album: phrase(2),
      durationMs: 120_000 + Math.floor(rnd() * 240_000),
      isrc: null,
      path: null
    }))
    let t0 = performance.now()
    const index = new MatchIndex(tracks)
    const buildMs = performance.now() - t0
    const items: ImportItem[] = Array.from({ length: 5000 }, (_, i) => {
      if (i % 2) return { title: phrase(2), artist: artists[Math.floor(rnd() * artists.length)], album: null, durationMs: 200_000, isrc: null }
      const t = tracks[Math.floor(rnd() * tracks.length)]
      return { title: t.title, artist: t.artists[0], album: null, durationMs: t.durationMs + 1000, isrc: null }
    })
    t0 = performance.now()
    let matched = 0
    for (const it of items) if (index.match(it).status === 'matched') matched++
    const matchMs = performance.now() - t0
    console.log(`index ${buildMs.toFixed(0)} ms, 5000 matches ${matchMs.toFixed(0)} ms (${((matchMs / 5000) * 1000).toFixed(0)} µs each), matched ${matched}`)
    expect(matched).toBeGreaterThanOrEqual(2500)
    expect(buildMs).toBeLessThan(1500)
    expect(matchMs).toBeLessThan(10_000)
  })
})
