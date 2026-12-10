import { z } from 'zod'
import { TAG_MAX_FILES, TAG_NUMBER_MAX, TAG_TEXT_MAX } from '@shared/tags'

const int = z.number().int()
const id = int.min(0)

const contextType = z.enum(['album', 'artist', 'genre', 'folder', 'playlist', 'liked', 'search', 'library', 'mix', 'radio', 'queue'])

const queueItem = z.object({
  uid: id,
  trackId: id,
  origin: z.enum(['context', 'priority', 'autoplay', 'smart']),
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
  // added in M6: queues saved by older versions have neither
  smart: z.boolean().default(false),
  smartQ: z.array(z.object({ after: int.min(-1), item: queueItem })).max(20_000).default([]),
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

const epoch = int.min(0).max(8_640_000_000_000)

export const playEventSchema = z.object({
  trackId: id,
  startedAt: epoch,
  endedAt: epoch,
  msListened: z.number().min(0).max(1e9),
  durationMs: z.number().min(0).max(1e9),
  endReason: z.enum(['ended', 'next', 'prev', 'select', 'stop', 'quit']),
  contextType: contextType.nullable(),
  contextId: z.string().max(500).nullable(),
  source: z.enum(['user', 'autoplay', 'smart_shuffle', 'radio', 'mix'])
})

export const statsRangeSchema = z.enum(['4w', '6m', 'all'])

export const wrappedPeriodSchema = z.object({
  year: int.min(1970).max(9999),
  month: int.min(1).max(12).nullable()
})

export const exportRectSchema = z.object({
  x: z.number().min(0).max(20_000),
  y: z.number().min(0).max(20_000),
  width: z.number().min(1).max(20_000),
  height: z.number().min(1).max(20_000)
})

/** Edit tags (D175): only the fields the dialog changed, each bounded; anything else is refused. */
const tagText = z.string().max(TAG_TEXT_MAX)
const tagNumber = (max: number) => int.min(1).max(max).nullable()
export const tagChangesSchema = z.strictObject({
  title: tagText.optional(),
  artist: tagText.optional(),
  album: tagText.optional(),
  albumArtist: tagText.optional(),
  genre: tagText.optional(),
  year: tagNumber(TAG_NUMBER_MAX.year).optional(),
  trackNo: tagNumber(TAG_NUMBER_MAX.trackNo).optional(),
  trackTotal: tagNumber(TAG_NUMBER_MAX.trackTotal).optional(),
  discNo: tagNumber(TAG_NUMBER_MAX.discNo).optional(),
  discTotal: tagNumber(TAG_NUMBER_MAX.discTotal).optional()
})
export const tagWriteSchema = z
  .array(
    z.strictObject({
      trackId: int.positive(),
      changes: tagChangesSchema,
      stamp: z.strictObject({ size: int.min(0), mtimeMs: int.min(0) })
    })
  )
  .min(1)
  .max(TAG_MAX_FILES)
