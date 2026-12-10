import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { LastfmClient, LastfmKeyError, isLastfmKey, parseSimilarArtists, parseTopTags } from './lastfm'
import { NetClient, type FetchFn } from './netClient'

const KEY = '0123456789abcdef0123456789abcdef'

function setup(reply: (url: URL) => { status?: number; body?: unknown }, key = KEY) {
  const { db } = makeTestDb()
  const calls: URL[] = []
  const fetch: FetchFn = (url) => {
    const u = new URL(url)
    calls.push(u)
    const r = reply(u)
    return Promise.resolve({ status: r.status ?? 200, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify(r.body ?? {})) })
  }
  const net = new NetClient(db, { fetch, online: () => true, userAgent: () => 'Resonance/1.0.0', intervals: { 'lastfm.test': 1 } })
  return { client: new LastfmClient(net, () => key, 'https://lastfm.test/2.0/'), calls }
}

describe('Last.fm', () => {
  it('reads similar artists and tags, including one-item lists given as a bare object', () => {
    expect(parseSimilarArtists({ similarartists: { artist: [{ name: 'Lumen', match: '0.82' }, { name: ' ', match: '1' }, { name: 'X', match: '7' }] } })).toEqual([
      { name: 'Lumen', match: 0.82 },
      { name: 'X', match: 1 }
    ])
    expect(parseSimilarArtists({ similarartists: { artist: { name: 'Solo', match: 0.5 } } })).toEqual([{ name: 'Solo', match: 0.5 }])
    expect(parseSimilarArtists(null)).toEqual([])
    expect(parseTopTags({ toptags: { tag: [{ name: 'Synthwave', count: 100 }, { name: 'seen live', count: '40' }] } })).toEqual([
      { name: 'synthwave', count: 100 },
      { name: 'seen live', count: 40 }
    ])
    expect(isLastfmKey(KEY)).toBe(true)
    expect(isLastfmKey('not-a-key')).toBe(false)
  })

  it('asks for the artist with the key, and caches the answer', async () => {
    const { client, calls } = setup(() => ({ body: { similarartists: { artist: [{ name: 'Lumen', match: '0.9' }] } } }))
    expect(await client.similarArtists('Kito & Mara')).toEqual([{ name: 'Lumen', match: 0.9 }])
    expect(await client.similarArtists('Kito & Mara')).toHaveLength(1)
    expect(calls).toHaveLength(1)
    const q = calls[0].searchParams
    expect([q.get('method'), q.get('artist'), q.get('api_key'), q.get('format'), q.get('autocorrect')]).toEqual(['artist.getsimilar', 'Kito & Mara', KEY, 'json', '1'])
  })

  it('tells a bad key apart from an unknown artist', async () => {
    const http403 = setup(() => ({ status: 403, body: { error: 10, message: 'Invalid API key' } }))
    await expect(http403.client.topTags('A')).rejects.toBeInstanceOf(LastfmKeyError)
    const inBody = setup(() => ({ body: { error: 26, message: 'Suspended API key' } }))
    await expect(inBody.client.topTags('A')).rejects.toBeInstanceOf(LastfmKeyError)
    const unknown = setup(() => ({ status: 400, body: { error: 6, message: 'The artist you supplied could not be found' } }))
    expect(await unknown.client.similarArtists('Nobody')).toEqual([])
    const notFoundIn200 = setup(() => ({ body: { error: 6, message: 'not found' } }))
    expect(await notFoundIn200.client.topTags('Nobody')).toEqual([])
    // a malformed key never leaves the machine
    const malformed = setup(() => ({ body: {} }), 'abc')
    await expect(malformed.client.topTags('A')).rejects.toBeInstanceOf(LastfmKeyError)
    expect(malformed.calls).toHaveLength(0)
  })
})
