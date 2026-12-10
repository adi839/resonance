import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import sharp from 'sharp'
import { COVER_EXTENSIONS, COVER_FILE_NAMES, COVER_SIZES } from '@shared/core/audioFormats'
import { computePalette } from '@shared/core/palette'
import type { DB } from '../db/connection'

type Source = 'embedded' | 'folder' | 'custom' | 'caa'

/**
 * Cover-art cache. Each unique image (by SHA-1 of its bytes) is resized once into
 * 64/256/640 px webp files and gets a palette for dynamic theming.
 */
export class CoverStore {
  private hashToId = new Map<string, number>()
  private inflight = new Map<string, Promise<number | null>>()
  private dirImages = new Map<string, Promise<Buffer | null>>()
  private insert
  private exists

  constructor(
    db: DB,
    private coversDir: string,
    private log: (msg: string) => void
  ) {
    for (const row of db.prepare('SELECT id, hash FROM covers').all() as { id: number; hash: string }[]) {
      this.hashToId.set(row.hash, row.id)
    }
    this.insert = db.prepare(
      'INSERT INTO covers (hash, source, width, height, palette_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(hash) DO UPDATE SET hash = hash RETURNING id'
    )
    this.exists = db.prepare('SELECT 1 FROM covers WHERE id = ?').pluck()
  }

  /** Embedded picture first, then a cover image file in the track's folder. */
  async forTrack(picture: { data: Uint8Array } | undefined, filePath: string): Promise<number | null> {
    if (picture?.data?.byteLength) {
      const buf = Buffer.from(picture.data.buffer, picture.data.byteOffset, picture.data.byteLength)
      const id = await this.store(buf, 'embedded')
      if (id != null) return id
    }
    const folderImage = await this.folderImage(dirname(filePath))
    return folderImage ? this.store(folderImage, 'folder') : null
  }

  /** A picture the user chose (playlist covers): stored like any cover; resolves to its hash, or null. */
  async storeImage(data: Buffer, source: Source): Promise<string | null> {
    const hash = createHash('sha1').update(data).digest('hex')
    return (await this.store(data, source)) != null ? hash : null
  }

  /** Forget per-directory lookups (call at the start of each scan so new cover files are seen). */
  resetDirCache(): void {
    this.dirImages.clear()
  }

  private folderImage(dir: string): Promise<Buffer | null> {
    let p = this.dirImages.get(dir)
    if (!p) {
      p = (async () => {
        try {
          const names = await readdir(dir)
          const candidates = names
            .filter((n) => COVER_EXTENSIONS.includes(extname(n).toLowerCase()))
            .map((n) => {
              const base = n.slice(0, n.length - extname(n).length).toLowerCase()
              const rank = COVER_FILE_NAMES.findIndex((c) => base === c || (c === 'albumart' && base.startsWith('albumart')))
              return { n, rank }
            })
            .filter((c) => c.rank >= 0)
            .sort((a, b) => a.rank - b.rank)
          if (!candidates.length) return null
          return await readFile(join(dir, candidates[0].n))
        } catch {
          return null
        }
      })()
      this.dirImages.set(dir, p)
    }
    return p
  }

  private store(data: Buffer, source: Source): Promise<number | null> {
    const hash = createHash('sha1').update(data).digest('hex')
    const known = this.hashToId.get(hash)
    // a cache clear (Settings → Storage) may have removed it since: then it's made again
    if (known != null && this.exists.get(known)) return Promise.resolve(known)
    if (known != null) this.hashToId.delete(hash)
    const pending = this.inflight.get(hash)
    if (pending) return pending

    const p = (async (): Promise<number | null> => {
      try {
        const base = sharp(data, { failOn: 'none' }).rotate()
        const meta = await base.metadata()
        await Promise.all(
          COVER_SIZES.map((size) =>
            base
              .clone()
              .resize(size, size, { fit: 'cover' })
              .webp({ quality: size <= 64 ? 72 : 84 })
              .toFile(join(this.coversDir, `${hash}_${size}.webp`))
          )
        )
        const raw = await base.clone().resize(48, 48, { fit: 'cover' }).removeAlpha().raw().toBuffer()
        const palette = computePalette(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), 3)
        const row = this.insert.get(hash, source, meta.width ?? null, meta.height ?? null, JSON.stringify(palette)) as {
          id: number
        }
        this.hashToId.set(hash, row.id)
        return row.id
      } catch (e) {
        this.log(`cover processing failed (${source}): ${e instanceof Error ? e.message : String(e)}`)
        return null
      } finally {
        this.inflight.delete(hash)
      }
    })()
    this.inflight.set(hash, p)
    return p
  }
}
