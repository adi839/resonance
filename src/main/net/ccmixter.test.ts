import { describe, expect, it } from 'vitest'
import { makeTestDb } from '../db/testDb'
import { CcMixterClient, parseUploads } from './ccmixter'
import { NetClient, NetError, type FetchFn } from './netClient'

const audio = (ext: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({
  file_id: ext === 'mp3' ? 11 : 12,
  file_rawsize: ext === 'mp3' ? 5_100_000 : 30_000_000,
  file_is_remote: 0,
  download_url: `https://ccmixter.org/content/kara/kara_-_Open_Road.${ext}`,
  file_format_info: { 'media-type': 'audio', 'default-ext': ext, ps: '5:19' },
  ...o
})

const upload = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  upload_id: 7001,
  upload_name: 'Open Road',
  user_name: 'kara',
  user_real_name: 'Kara Vale',
  license_url: 'http://creativecommons.org/licenses/by-nc/3.0/',
  file_page_url: 'http://ccmixter.org/files/kara/7001',
  files: [audio('mp3')],
  ...o
})

describe('ccMixter uploads (D188)', () => {
  it('reads an upload with a free licence and an audio file hosted on ccMixter', () => {
    expect(parseUploads([upload()], false)).toEqual([
      {
        uploadId: 7001,
        fileId: 11,
        title: 'Open Road',
        artist: 'Kara Vale',
        handle: 'kara',
        durationMs: 319_000,
        ext: 'mp3',
        sizeBytes: 5_100_000,
        url: 'https://ccmixter.org/content/kara/kara_-_Open_Road.mp3',
        // the API's http links become https
        pageUrl: 'https://ccmixter.org/files/kara/7001',
        licenseUrl: 'http://creativecommons.org/licenses/by-nc/3.0/',
        license: 'CC BY-NC 3.0'
      }
    ])
  })

  it('skips uploads without a free licence, and files that are remote, elsewhere or not audio', () => {
    const none = [
      upload({ license_url: undefined }),
      upload({ license_url: 'http://creativecommons.org/licenses/sampling/1.0/' }),
      upload({ files: [audio('mp3', { file_is_remote: 1 })] }),
      upload({ files: [audio('mp3', { download_url: 'https://evil.test/kara.mp3' })] }),
      upload({ files: [audio('mp3', { download_url: 'https://ccmixter.org.evil.test/kara.mp3' })] }),
      upload({ files: [audio('zip', { file_format_info: { 'media-type': 'archive', 'default-ext': 'zip' } })] }),
      upload({ files: [audio('wav')] }),
      upload({ files: [] }),
      upload({ user_name: '../kara' }),
      upload({ upload_id: 'x' }),
      upload({ upload_name: '' })
    ]
    expect(parseUploads(none, false)).toEqual([])
    expect(parseUploads({ not: 'a list' }, false)).toEqual([])
  })

  it('prefers MP3, or FLAC when lossless is asked for; the real name falls back to the handle', () => {
    const both = upload({ user_real_name: '', files: [audio('flac'), audio('mp3')] })
    expect(parseUploads([both], false)[0]).toMatchObject({ ext: 'mp3', fileId: 11, artist: 'kara' })
    expect(parseUploads([both], true)[0]).toMatchObject({ ext: 'flac', fileId: 12, sizeBytes: 30_000_000 })
  })

  it('asks the query API for the artist’s words, and reports it being down', async () => {
    const { db } = makeTestDb()
    const urls: string[] = []
    let status = 200
    const fetch: FetchFn = (url) => {
      urls.push(url)
      const local = upload({ file_page_url: 'http://cc.test/files/kara/7001', files: [audio('mp3', { download_url: 'https://cc.test/content/kara/kara_-_Open_Road.mp3' })] })
      return Promise.resolve({ status, headers: { get: () => null }, text: () => Promise.resolve(JSON.stringify([local, upload()])) })
    }
    const cc = new CcMixterClient(new NetClient(db, { fetch, online: () => true, userAgent: () => 'test', intervals: { 'cc.test': 1 } }), 'http://cc.test')
    // only files on the site asked (ccmixter.org's own links don't belong to this one); links follow its scheme
    const tracks = await cc.artistUploads('Kara & The Vales', false)
    expect(tracks.map((t) => [t.url, t.pageUrl])).toEqual([['http://cc.test/content/kara/kara_-_Open_Road.mp3', 'http://cc.test/files/kara/7001']])
    const q = new URL(urls[0])
    expect(q.pathname).toBe('/api/query')
    expect(Object.fromEntries(q.searchParams)).toEqual({ f: 'json', search: 'kara vales', search_type: 'all', limit: '20' })
    status = 503
    await expect(cc.artistUploads('Someone Else', false)).rejects.toBeInstanceOf(NetError)
  })
})
