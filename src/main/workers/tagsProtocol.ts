import type { TagChanges, TagError, TagStamp, TagTextField, TagValues } from '@shared/tags'

/** main → tags worker (D175): read many files, or write one confirmed edit. */
export type TagsRequest =
  | { id: number; method: 'read'; paths: string[] }
  | { id: number; method: 'write'; path: string; changes: TagChanges; stamp: TagStamp }

/** One file read by the worker: its tags, or why they couldn't be read. */
export type TagsReadOutcome = { ok: true; values: TagValues; multi: TagTextField[]; stamp: TagStamp } | { ok: false; error: TagError }

/** A confirmed edit in place: `leftover` is the original, moved aside and not deleted yet (D179). */
export interface TagsWriteOutcome {
  leftover: string | null
}

/** tags worker → main */
export type TagsResponse =
  | { id: number; ok: true; result: TagsReadOutcome[] | TagsWriteOutcome }
  | { id: number; ok: false; error: TagError }
