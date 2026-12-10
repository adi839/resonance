import { parentPort } from 'node:worker_threads'
import type { TagError } from '@shared/tags'
import { asTagError, readTagFile, writeTagFile } from '../tags/tagFile'
import type { TagsReadOutcome, TagsRequest, TagsResponse } from './tagsProtocol'

/**
 * Tags worker (D175): node-taglib-sharp reads and writes files synchronously, so it runs here and never
 * on the main process's event loop (or in the renderer). Started on first use, stopped when idle.
 */
const port = parentPort
if (!port) throw new Error('tags.worker must run as a worker thread')

const asError = (e: unknown): TagError => {
  const err = asTagError(e)
  return { code: err.code, message: err.message }
}

port.on('message', (req: TagsRequest) => {
  void (async (): Promise<TagsResponse> => {
    try {
      if (req.method === 'read') {
        const result = req.paths.map((path): TagsReadOutcome => {
          try {
            return { ok: true, ...readTagFile(path) }
          } catch (e) {
            return { ok: false, error: asError(e) }
          }
        })
        return { id: req.id, ok: true, result }
      }
      const { leftover } = await writeTagFile(req.path, req.changes, req.stamp)
      return { id: req.id, ok: true, result: { leftover } }
    } catch (e) {
      return { id: req.id, ok: false, error: asError(e) }
    }
  })().then((res) => port.postMessage(res))
})
