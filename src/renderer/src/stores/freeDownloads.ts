import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { FreeDownloadsStatus } from '@shared/freeDownloads'
import { toast } from './toast'

/** What the free downloads dialog is open for (D186): a playlist's placeholders, or one of them. */
export interface FreeDownloadsRequest {
  entryIds: number[]
  /** the playlist's name, or the song's title */
  name: string
  /** a fresh search each time the dialog opens */
  key: number
}

interface FreeDownloadsState {
  request: FreeDownloadsRequest | null
  /** main's search and download progress; downloads go on while the dialog is closed */
  status: FreeDownloadsStatus | null
}

let nextKey = 1

export const useFreeDownloads = create<FreeDownloadsState>(() => ({ request: null, status: null }))

export const openFreeDownloads = (entryIds: number[], name: string): void => {
  if (entryIds.length) useFreeDownloads.setState({ request: { entryIds, name, key: nextKey++ } })
}

export const closeFreeDownloads = (): void => {
  void window.resonance.freeDownloads.cancelSearch()
  useFreeDownloads.setState({ request: null })
}

let following = false

/** Follow main's status once per window; a batch that ends while the dialog is closed says so in a toast. */
export function followFreeDownloads(): void {
  if (following) return
  following = true
  const apply = (s: FreeDownloadsStatus): void => {
    const before = useFreeDownloads.getState().status
    useFreeDownloads.setState({ status: s })
    const ended = before?.download?.running && s.download && !s.download.running
    if (ended && !useFreeDownloads.getState().request) {
      const ok = s.download!.outcomes.filter((o) => o.ok).length
      const failed = s.download!.outcomes.length - ok
      toast(failed ? t('freeDownloads.toastSome', { count: ok, failed }) : t('freeDownloads.toastDone', { count: ok }), 4000)
    }
  }
  window.resonance.freeDownloads.onStatus(apply)
  void window.resonance.freeDownloads.status().then((s) => {
    if (!useFreeDownloads.getState().status) useFreeDownloads.setState({ status: s })
  })
}
