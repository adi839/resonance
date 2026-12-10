import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { LrclibClient, pickBest, simplifyTitle, type LrclibRecord } from './lrclib'
import { NetClient, type FetchFn } from './netClient'

const rec = (o: Partial<LrclibRecord>): LrclibRecord => ({
  id: 1,
  trackName: 'Night Drive',
  artistName: 'Kito & Mara',
  albumName: 'Neon Coast',
  duration: 221,
  instrumental: false,
  plainLyrics: 'la la',
  syncedLyrics: '[00:01.00]la la',
  ...o
})

describe('simplifyTitle', () => {
  it('drops credits and edition noise', () => {
    expect(simplifyTitle('Night Drive (feat. Lumen)')).toBe('night drive')
    expect(simplifyTitle('Night Drive feat. Lumen')).toBe('night drive')
    expect(simplifyTitle('Night Drive - Remastered 2011')).toBe('night drive')
    expect(simplifyTitle('Night Drive [Official Video]')).toBe('night drive')
    expect(simplifyTitle('Café Noir')).toBe('cafe noir')
    expect(simplifyTitle('Live Forever (Live)')).toBe('live forever live')
  })
})

describe('pickBest', () => {
  const q = { title: 'Night Drive (feat. Lumen)', artist: 'Kito & Mara', album: 'Neon Coast', durationMs: 221_400 }
  it('keeps records within ±2 s whose title and artist match, synced first', () => {
    const plainOnly = rec({ id: 2, syncedLyrics: null })
    const synced = rec({ id: 3, duration: 223 })
    const tooLong = rec({ id: 4, duration: 230 })
    const other = rec({ id: 5, trackName: 'Night Drive Home' })
    const wrongArtist = rec({ id: 6, artistName: 'Someone Else' })
    expect(pickBest([tooLong, other, wrongArtist, plainOnly, synced], q)?.id).toBe(3)
    expect(pickBest([plainOnly, tooLong], q)?.id).toBe(2)
    expect(pickBest([tooLong, other, wrongArtist], q)).toBeNull()
  })
  it('matches artists by their main credit', () => {
    expect(pickBest([rec({ id: 7, artistName: 'Kito and Mara, Lumen' })], q)?.id).toBe(7)
    expect(pickBest([rec({ id: 8, artistName: 'Kito & Mara feat. Lumen' })], { ...q, artist: 'Kito & Mara' })?.id).toBe(8)
  })
  it('accepts instrumental markers, skips empty records', () => {
    expect(pickBest([rec({ id: 9, syncedLyrics: null, plainLyrics: null, instrumental: true })], q)?.id).toBe(9)
    expect(pickBest([rec({ id: 10, syncedLyrics: null, plainLyrics: null })], q)).toBeNull()
  })
})

describe('LrclibClient', () => {
  function setup(reply: (url: URL) => { status: number; body?: unknown }) {
    const urls: URL[] = []
    const fetch: FetchFn = (url) => {
      const u = new URL(url)
      urls.push(u)
      const r = reply(u)
      return Promise.resolve({ status: r.status, headers: { get: () => null }, text: () => Promise.resolve(r.body === undefined ? '' : JSON.stringify(r.body)) })
    }
    const net = new NetClient(makeTestDb().db, { fetch, online: () => true, userAgent: () => 'Resonance/test', intervals: { 'lrclib.test': 1 } })
    return { lrclib: new LrclibClient(net, 'https://lrclib.test'), urls }
  }
  const q = { title: 'Night Drive (feat. Lumen)', artist: 'Kito & Mara', album: 'Neon Coast', durationMs: 221_400 }

  it('asks /api/get with title, artist, album and whole-second duration', async () => {
    const { lrclib, urls } = setup(() => ({ status: 200, body: rec({ id: 42 }) }))
    expect((await lrclib.find(q))?.id).toBe(42)
    expect(urls).toHaveLength(1)
    expect(urls[0].pathname).toBe('/api/get')
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ track_name: 'Night Drive (feat. Lumen)', artist_name: 'Kito & Mara', album_name: 'Neon Coast', duration: '221' })
  })

  it('falls back to /api/search without the credit, and caches both answers', async () => {
    const { lrclib, urls } = setup((u) => (u.pathname === '/api/get' ? { status: 404, body: { code: 404, name: 'TrackNotFound' } } : { status: 200, body: [rec({ id: 7, albumName: 'Other' }), rec({ id: 8, duration: 300 })] }))
    expect((await lrclib.find(q))?.id).toBe(7)
    expect(urls[1].pathname).toBe('/api/search')
    expect(Object.fromEntries(urls[1].searchParams)).toEqual({ track_name: 'Night Drive', artist_name: 'Kito & Mara' })
    await lrclib.find(q)
    expect(urls).toHaveLength(2)
    await lrclib.find(q, { bypassCache: true })
    expect(urls).toHaveLength(4)
  })

  it('returns null when nothing fits', async () => {
    const { lrclib } = setup((u) => (u.pathname === '/api/get' ? { status: 404 } : { status: 200, body: [] }))
    expect(await lrclib.find(q)).toBeNull()
  })
})
