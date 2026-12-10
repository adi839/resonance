import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import type { CoverArtClient, ReleaseGroupHit } from '../net/coverArt'
import { LastfmKeyError, type ArtistTag, type LastfmClient, type SimilarArtist } from '../net/lastfm'
import { OfflineError } from '../net/netClient'
import type { CoverStore } from '../scan/covers'
import { EnrichmentService } from './enrichment'

const KEY = '0123456789abcdef0123456789abcdef'
const RG = '1b022e01-4da6-387b-8658-8678046e4cef'

function setup(o: { similar?: (a: string) => SimilarArtist[]; tags?: (a: string) => ArtistTag[]; groups?: (artist: string, title: string) => ReleaseGroupHit[]; online?: () => boolean } = {}) {
  const t = makeTestDb()
  const neon = t.album('Neon Coast', 'Kito & Mara')
  const demos = t.album('Untitled Demos', 'Lumen')
  const n1 = t.track('Arrival', 'Kito & Mara', neon)
  const n2 = t.track('Coastline', 'Kito & Mara', neon)
  t.track('Sketch One', 'Lumen', demos)
  t.track('Moss', 'Aurelia Vance', null)
  const calls = { search: 0, cover: 0, similar: 0, tags: 0 }
  const coverArtClient = {
    searchReleaseGroups: async (artist: string, title: string) => {
      calls.search++
      return o.groups ? o.groups(artist, title) : title === 'Neon Coast' ? [{ id: RG, title, artist, score: 100 }] : []
    },
    frontCover: async () => {
      calls.cover++
      return Buffer.from([1, 2, 3])
    }
  } as unknown as CoverArtClient
  const lastfm = {
    similarArtists: async (a: string) => {
      calls.similar++
      return o.similar ? o.similar(a) : []
    },
    topTags: async (a: string) => {
      calls.tags++
      return o.tags ? o.tags(a) : []
    }
  } as unknown as LastfmClient
  const covers = {
    storeImage: async (_data: Buffer, source: string) => {
      t.db.prepare("INSERT OR IGNORE INTO covers (hash, source) VALUES ('h1', ?)").run(source)
      return 'h1'
    }
  } as unknown as CoverStore
  const changed: number[][] = []
  const settings = { coverArt: true, key: KEY }
  const svc = new EnrichmentService(t.db, {
    online: o.online ?? (() => true),
    coverArt: () => settings.coverArt,
    lastfmKey: () => settings.key,
    lastfm,
    coverArtClient,
    covers,
    busy: () => false,
    onCovers: (ids) => changed.push(ids),
    onStatus: () => {}
  })
  return { ...t, svc, calls, changed, settings, ids: { neon, demos, n1, n2 } }
}

const lookups = (db: ReturnType<typeof makeTestDb>['db'], kind: string) =>
  db.prepare('SELECT entity_id AS id, status FROM online_lookups WHERE kind = ? ORDER BY entity_id').all(kind) as { id: number; status: string }[]

describe('online enrichment', () => {
  it('gives albums without a cover the one MusicBrainz knows, once', async () => {
    const s = setup()
    s.settings.key = ''
    s.svc.kick()
    await s.svc.whenIdle()
    const cover = s.db.prepare("SELECT c.source FROM albums al JOIN covers c ON c.id = al.cover_id WHERE al.id = ?").get(s.ids.neon) as { source: string }
    expect(cover.source).toBe('caa')
    expect(s.db.prepare('SELECT cover_id FROM albums WHERE id = ?').pluck().get(s.ids.demos)).toBeNull()
    expect(s.changed.flat().sort()).toEqual([s.ids.n1, s.ids.n2])
    expect(lookups(s.db, 'cover-album')).toEqual([
      { id: s.ids.neon, status: 'found' },
      { id: s.ids.demos, status: 'none' }
    ])
    // the album artist gets the cover as their picture
    expect(s.db.prepare("SELECT image_cover_id FROM artists WHERE name = 'Kito & Mara'").pluck().get()).not.toBeNull()
    expect(s.svc.status().covers).toMatchObject({ state: 'idle', found: 1, done: 2, total: 2 })
    // looked up already: nothing is asked again
    s.svc.kick()
    await s.svc.whenIdle()
    expect(s.calls.search).toBe(2)
  })

  it('keeps similar artists that are in the library and tags that describe music', async () => {
    const s = setup({
      similar: (a) => (a === 'Kito & Mara' ? [{ name: 'LUMEN', match: 0.8 }, { name: 'Not In Library', match: 0.9 }, { name: 'Aurelia Vance', match: 0.01 }] : []),
      tags: (a) => (a === 'Kito & Mara' ? [{ name: 'synthwave', count: 100 }, { name: 'seen live', count: 80 }, { name: 'retro', count: 5 }] : [])
    })
    s.settings.coverArt = false
    s.svc.kick()
    await s.svc.whenIdle()
    const links = s.db.prepare('SELECT a.name AS from_, b.name AS to_, match FROM external_similar e JOIN artists a ON a.id = e.from_id JOIN artists b ON b.id = e.to_id').all()
    expect(links).toEqual([{ from_: 'Kito & Mara', to_: 'Lumen', match: 0.8 }])
    expect(s.db.prepare('SELECT tag, weight FROM external_tags').all()).toEqual([{ tag: 'synthwave', weight: 1 }])
    expect(s.db.prepare("SELECT value_json FROM kv WHERE key = 'external.version'").pluck().get()).toBe('1')
    expect(lookups(s.db, 'lastfm-artist').map((l) => l.status).sort()).toEqual(['found', 'none', 'none'])
    expect(s.svc.status().lastfm).toMatchObject({ state: 'idle', artists: 1, tagged: 1, total: 3, done: 3 })
  })

  it('stops at a key Last.fm turns down, until the key changes', async () => {
    const s = setup({
      similar: () => {
        throw new LastfmKeyError()
      }
    })
    s.settings.coverArt = false
    s.svc.kick()
    await s.svc.whenIdle()
    expect(s.calls.similar).toBe(1)
    expect(lookups(s.db, 'lastfm-artist')).toEqual([])
    expect(s.svc.status().lastfm.state).toBe('invalidKey')
    s.svc.kick()
    await s.svc.whenIdle()
    expect(s.calls.similar).toBe(1)
    s.settings.key = 'ffffffffffffffffffffffffffffffff'
    expect(s.svc.status().lastfm.state).toBe('idle')
  })

  it('does nothing offline, and remembers nothing', async () => {
    let online = true
    const s = setup({
      online: () => online,
      groups: () => {
        online = false
        throw new OfflineError()
      }
    })
    s.settings.key = ''
    s.svc.kick()
    await s.svc.whenIdle()
    expect(lookups(s.db, 'cover-album')).toEqual([])
    expect(s.svc.status().covers.state).toBe('off')
  })
})
