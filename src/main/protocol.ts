import { protocol } from 'electron'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { AUDIO_MIME, COVER_SIZES, extOf } from '@shared/core/audioFormats'
import type { LibraryRepo } from './db/libraryRepo'

export const SCHEME = 'resonance'

/** Must run before `app.ready`. */
export function registerSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
    }
  ])
}

const HASH_RE = /^[0-9a-f]{40}$/

/**
 * resonance://media/<trackId>          → audio bytes, with HTTP Range (206) so seeking works
 * resonance://cover/<sha1>/<64|256|640> → cached webp thumbnail
 * Files are looked up by id/hash only; the renderer can never ask for an arbitrary path.
 */
export function registerProtocol(repo: LibraryRepo, coversDir: string): void {
  protocol.handle(SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const parts = url.pathname.split('/').filter(Boolean)
      if (url.host === 'media') {
        const id = Number(parts[0])
        if (!Number.isInteger(id)) return new Response('Bad request', { status: 400 })
        const path = repo.trackPath(id)
        if (!path) return new Response('Not found', { status: 404 })
        const type = AUDIO_MIME[extOf(path)] ?? 'application/octet-stream'
        return await serveFile(path, request, type, false)
      }
      if (url.host === 'cover') {
        const [hash, sizeRaw] = parts
        const size = Number(sizeRaw)
        if (!HASH_RE.test(hash ?? '') || !(COVER_SIZES as readonly number[]).includes(size)) {
          return new Response('Bad request', { status: 400 })
        }
        return await serveFile(join(coversDir, `${hash}_${size}.webp`), request, 'image/webp', true)
      }
      return new Response('Not found', { status: 404 })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      return new Response('Not found', { status: code === 'ENOENT' ? 404 : 500 })
    }
  })
}

async function serveFile(path: string, request: Request, contentType: string, immutable: boolean): Promise<Response> {
  const { size } = await stat(path)
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    // Web Audio only receives samples from CORS-clean media (the page origin differs from resonance://)
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
  }
  const range = request.headers.get('range')
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!m) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    let start: number
    let end: number
    if (m[1] === '') {
      // suffix range: last N bytes
      const n = Number(m[2])
      start = Math.max(0, size - n)
      end = size - 1
    } else {
      start = Number(m[1])
      end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
    }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    }
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` }
    })
  }
  const body = Readable.toWeb(createReadStream(path)) as ReadableStream
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(size) } })
}
