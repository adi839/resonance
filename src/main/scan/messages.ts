import type { LibraryDelta, ScanProgress } from '@shared/types'

/** main → scanner worker */
export type ScanJob =
  | { type: 'scan'; full: boolean }
  /** `force`: read `changed` again even if size and mtime look the same (Edit tags just rewrote them) */
  | { type: 'paths'; changed: string[]; removed: string[]; removedDirs: string[]; force?: boolean }
  /** bring the search index in line after tracks went missing outside a scan (a folder was removed) */
  | { type: 'reindex' }

/** scanner worker → main */
export type ScanMessage =
  | { type: 'progress'; progress: ScanProgress }
  | { type: 'delta'; delta: LibraryDelta }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string }

export interface ScanWorkerData {
  dbPath: string
  coversDir: string
}

export const IDLE_PROGRESS: ScanProgress = {
  running: false,
  phase: 'idle',
  done: 0,
  total: 0,
  added: 0,
  updated: 0,
  removed: 0,
  startedAt: null,
  finishedAt: null
}
