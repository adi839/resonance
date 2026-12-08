import { z } from 'zod'

const int = z.number().int()
const id = int.min(0)

const contextType = z.enum(['album', 'artist', 'genre', 'folder', 'playlist', 'liked', 'search', 'library', 'mix', 'radio', 'queue'])

const queueItem = z.object({
  uid: id,
  trackId: id,
  origin: z.enum(['context', 'priority', 'autoplay']),
  index: id.optional(),
  ctx: z.string().max(600).optional()
})

/** Mirrors QueueState (shared/core/queue.ts). Bounded so a corrupt or hostile payload can't balloon. */
export const queueStateSchema = z.object({
  context: z
    .object({ type: contextType, id: z.string().max(500), name: z.string().max(500), trackIds: z.array(id).max(250_000) })
    .nullable(),
  order: z.array(id).max(250_000),
  cursor: int.min(-1),
  priority: z.array(queueItem).max(20_000),
  autoplay: z.array(queueItem).max(20_000),
  current: queueItem.nullable(),
  history: z.array(queueItem).max(1_000),
  shuffle: z.boolean(),
  repeat: z.enum(['off', 'all', 'one']),
  seed: int.min(0),
  pass: int.min(0),
  playId: int.min(0),
  ended: z.boolean(),
  nextUid: int.min(1)
})

export const playerSaveSchema = z.object({
  queue: queueStateSchema.optional(),
  trackId: id.nullable(),
  positionMs: z.number().min(0).max(1e9),
  final: z.boolean().optional()
})

export const playerSnapshotSchema = z.object({
  trackId: id.nullable(),
  title: z.string().max(1000).nullable(),
  artist: z.string().max(1000).nullable(),
  isPlaying: z.boolean(),
  canPrev: z.boolean(),
  canNext: z.boolean()
})
