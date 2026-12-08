import { describe, expect, it } from 'vitest'
import { artistSpread, fisherYates, mulberry32, smartShuffle } from './shuffle'

interface T {
  id: number
  artist: string
  album: string
}

/** Skewed library: one dominant artist, a few mid-size ones, a long tail. */
function skewedLibrary(): T[] {
  const out: T[] = []
  let id = 0
  const add = (artist: string, albums: number, perAlbum: number): void => {
    for (let a = 0; a < albums; a++) for (let i = 0; i < perAlbum; i++) out.push({ id: id++, artist, album: `${artist}-${a}` })
  }
  add('A', 2, 7) // 14
  add('B', 1, 8) // 8
  add('C', 2, 3) // 6
  for (let k = 0; k < 12; k++) add(`T${k}`, 1, 1) // 12 singles
  return out // 40 tracks
}

const adjacentSame = (xs: T[], key: (t: T) => string): number => {
  let n = 0
  for (let i = 1; i < xs.length; i++) if (key(xs[i]) === key(xs[i - 1])) n++
  return n
}

const opts = { artistKey: (t: T) => t.artist, albumKey: (t: T) => t.album }

describe('mulberry32', () => {
  it('is deterministic and in [0, 1)', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    for (let i = 0; i < 1000; i++) {
      const x = a()
      expect(x).toBe(b())
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(1)
    }
  })
})

describe('artistSpread', () => {
  it('always returns a permutation (10 000 random runs)', () => {
    const rng = mulberry32(7)
    for (let run = 0; run < 10_000; run++) {
      const n = 1 + Math.floor(rng() * 40)
      const artists = 1 + Math.floor(rng() * 6)
      const items: T[] = Array.from({ length: n }, (_, id) => ({ id, artist: `a${Math.floor(rng() * artists)}`, album: `al${Math.floor(rng() * 3)}` }))
      const out = artistSpread(items, mulberry32(run), opts)
      expect(out.length).toBe(n)
      expect(new Set(out.map((t) => t.id)).size).toBe(n) // no repeats, nothing lost
    }
  })

  it('is reproducible from the seed', () => {
    const lib = skewedLibrary()
    expect(artistSpread(lib, mulberry32(99), opts).map((t) => t.id)).toEqual(artistSpread(lib, mulberry32(99), opts).map((t) => t.id))
    expect(artistSpread(lib, mulberry32(99), opts).map((t) => t.id)).not.toEqual(artistSpread(lib, mulberry32(100), opts).map((t) => t.id))
  })

  it('puts the same artist next to itself far less often than Fisher–Yates (1 000 runs, skewed library)', () => {
    const lib = skewedLibrary()
    let spread = 0
    let uniform = 0
    for (let run = 0; run < 1000; run++) {
      spread += adjacentSame(artistSpread(lib, mulberry32(run), opts), (t) => t.artist)
      uniform += adjacentSame(fisherYates(lib, mulberry32(run + 50_000)), (t) => t.artist)
    }
    // Fisher–Yates: ~6 same-artist neighbours per shuffle here; the spread should be near the unavoidable minimum
    expect(spread / 1000).toBeLessThan(0.25 * (uniform / 1000))
  })

  it("spreads an artist's albums so one album's songs don't bunch up", () => {
    const lib = skewedLibrary()
    let spread = 0
    let uniform = 0
    for (let run = 0; run < 1000; run++) {
      const s = artistSpread(lib, mulberry32(run), opts).filter((t) => t.artist === 'A')
      const u = fisherYates(lib, mulberry32(run + 9000)).filter((t) => t.artist === 'A')
      spread += adjacentSame(s, (t) => t.album)
      uniform += adjacentSame(u, (t) => t.album)
    }
    expect(spread).toBeLessThan(uniform * 0.5)
  })

  it('handles a single-artist list (nothing to spread, still a permutation)', () => {
    const items: T[] = Array.from({ length: 10 }, (_, id) => ({ id, artist: 'solo', album: id < 5 ? 'x' : 'y' }))
    const out = artistSpread(items, mulberry32(3), opts)
    expect(out.map((t) => t.id).sort((a, b) => a - b)).toEqual(items.map((t) => t.id))
  })
})

describe('smartShuffle (freshness pick)', () => {
  it('keeps recently played tracks out of the first slots more often than a single spread', () => {
    const lib = skewedLibrary()
    const recent = new Set(lib.filter((_, i) => i % 4 === 0).map((t) => t.id)) // 10 of 40
    const countRecentFirst10 = (xs: T[]): number => xs.slice(0, 10).filter((t) => recent.has(t.id)).length
    let fresh = 0
    let plain = 0
    for (let run = 0; run < 500; run++) {
      fresh += countRecentFirst10(smartShuffle(lib, mulberry32(run), { ...opts, isRecent: (t) => recent.has(t.id) }))
      plain += countRecentFirst10(artistSpread(lib, mulberry32(run + 77_000), opts))
    }
    expect(fresh).toBeLessThan(plain * 0.8)
  })
})
