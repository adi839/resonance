import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { CoverArtClient, parseReleaseGroups, pickReleaseGroup, type ReleaseGroupHit } from './coverArt'
import { NetClient, type FetchFn } from './netClient'

const RG = '1b022e01-4da6-387b-8658-8678046e4cef'
const hit = (title: string, artist: string, score = 100, id = RG): ReleaseGroupHit => ({ id, title, artist, score })

describe('cover art lookups', () => {
  it('reads release groups with their artist credit', () => {
    const body = {
      'release-groups': [
        { id: RG, title: 'Neon Coast', score: 100, 'artist-credit': [{ name: 'Kito', joinphrase: ' & ' }, { name: 'Mara' }] },
        { title: 'no id' }
      ]
    }
    expect(parseReleaseGroups(body)).toEqual([hit('Neon Coast', 'Kito & Mara')])
    expect(parseReleaseGroups({})).toEqual([])
  })

  it('takes only a release group that is clearly the album', () => {
    expect(pickReleaseGroup([hit('Neon Coast', 'Kito & Mara')], 'Kito & Mara', 'Neon Coast')?.id).toBe(RG)
    // editions in brackets, accents and case don't matter
    expect(pickReleaseGroup([hit('Neon Coast (Deluxe Edition)', 'KITO & MARA')], 'Kito & Mara', 'Neon Coast')).not.toBeNull()
    expect(pickReleaseGroup([hit('Opus Nights', 'Mireille Ebene')], 'Mireille Ébène', 'Opus Nights')).not.toBeNull()
    // MusicBrainz unsure, another album, another artist
    expect(pickReleaseGroup([hit('Neon Coast', 'Kito & Mara', 80)], 'Kito & Mara', 'Neon Coast')).toBeNull()
    expect(pickReleaseGroup([hit('Quiet Rooms Live', 'Aurelia Vance', 95)], 'Aurelia Vance', 'Quiet Room')).toBeNull()
    expect(pickReleaseGroup([hit('Quiet Rooms (Live at the Barbican)', 'Aurelia Vance', 95)], 'Aurelia Vance', 'Quiet Room')).toBeNull()
    expect(pickReleaseGroup([hit('Quiet Room (Live at the Barbican)', 'Aurelia Vance', 95)], 'Aurelia Vance', 'Quiet Room')).toBeNull()
    expect(pickReleaseGroup([hit('Quiet Room (Live)', 'Aurelia Vance')], 'Aurelia Vance', 'Quiet Room (Live)')).not.toBeNull()
    // "&" and "and", a leading "the"
    expect(pickReleaseGroup([hit('Salt and Pepper', 'Oslo Rain')], 'Oslo Rain', 'Salt & Pepper')).not.toBeNull()
    expect(pickReleaseGroup([hit('The Low Hum', 'The Low Hum')], 'The Low Hum', 'Low Hum')).not.toBeNull()
    expect(pickReleaseGroup([hit('Neon Coast', 'Neon Coast Tribute Band')], 'Kito & Mara', 'Neon Coast')).toBeNull()
    // compilations
    expect(pickReleaseGroup([hit('Summer Selection', 'Various Artists')], 'Various Artists', 'Summer Selection')).not.toBeNull()
    // the closest of several
    const best = pickReleaseGroup([hit('Neon Coast Remixes', 'Kito & Mara', 99, 'a'), hit('Neon Coast', 'Kito & Mara', 97, 'b')], 'Kito & Mara', 'Neon Coast')
    expect(best?.id).toBe('b')
  })

  it('searches by phrase and downloads the front cover, if there is one', async () => {
    const { db } = makeTestDb()
    const urls: string[] = []
    const fetch: FetchFn = (url) => {
      urls.push(url)
      const u = new URL(url)
      if (u.host === 'mb.test') {
        return Promise.resolve({ status: 200, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify({ 'release-groups': [{ id: RG, title: 'X', score: 100 }] })) })
      }
      const found = u.pathname.includes(RG)
      const type = u.pathname.endsWith('html') ? 'text/html' : 'image/jpeg'
      return Promise.resolve({
        status: found ? 200 : 404,
        headers: { get: (n: string) => (n === 'content-type' && found ? type : null) },
        text: () => Promise.resolve(''),
        arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer)
      })
    }
    const net = new NetClient(db, { fetch, online: () => true, userAgent: () => 'Resonance/1.0.0', intervals: { 'mb.test': 1, 'caa.test': 1 } })
    const client = new CoverArtClient(net, 'https://mb.test/ws/2/', 'https://caa.test/')
    expect(await client.searchReleaseGroups('Kito "K" & Mara', 'Neon Coast')).toHaveLength(1)
    expect(decodeURIComponent(urls[0])).toContain('releasegroup:"Neon Coast" AND artist:"Kito \\"K\\" & Mara"')
    expect([...((await client.frontCover(RG)) ?? [])]).toEqual([1, 2, 3])
    expect(urls.at(-1)).toBe(`https://caa.test/release-group/${RG}/front-500`)
    expect(await client.frontCover('00000000-0000-0000-0000-000000000000')).toBeNull()
    const before = urls.length
    expect(await client.frontCover('../../etc')).toBeNull()
    expect(urls).toHaveLength(before)
  })
})
