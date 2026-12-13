import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { UpdateStatus } from '@shared/updates'
import { toast } from './toast'

/** Updates (D213): main's status, followed once per window. */
export const useUpdates = create<{ status: UpdateStatus | null }>(() => ({ status: null }))

let following = false

/**
 * Follow main's update status. A download that becomes ready says so once, and so does the first launch after
 * an update (D217).
 */
export function followUpdates(): void {
  if (following) return
  following = true
  window.resonance.updates.onStatus((s) => {
    const before = useUpdates.getState().status
    useUpdates.setState({ status: s })
    if (s.state === 'ready' && before?.state !== 'ready' && s.version) toast(t('updates.readyToast', { version: s.version }), 6000)
  })
  void window.resonance.updates.status().then((s) => {
    if (!useUpdates.getState().status) useUpdates.setState({ status: s })
    if (s.updatedFrom) toast(t('updates.updatedToast', { version: s.current }), 6000)
  })
}
