import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { FeedbackState } from '@shared/types'
import { toast } from './toast'

/** Likes, hidden songs and blocked artists (M6), mirrored from main; changes are optimistic. */
interface FeedbackStore {
  ready: boolean
  /** track id → when it was liked (ms) */
  liked: Map<number, number>
  hidden: Set<number>
  blockedArtists: Set<number>
  apply(state: FeedbackState): void
}

export const useFeedback = create<FeedbackStore>((set) => ({
  ready: false,
  liked: new Map(),
  hidden: new Set(),
  blockedArtists: new Set(),
  apply: (s) =>
    set({ ready: true, liked: new Map(s.liked.map((l) => [l.id, l.at])), hidden: new Set(s.hidden), blockedArtists: new Set(s.blockedArtists) })
}))

let started = false
export function initFeedback(): void {
  if (started) return
  started = true
  window.resonance.feedback.onChanged((s) => useFeedback.getState().apply(s))
  void reload()
}

async function reload(): Promise<void> {
  try {
    useFeedback.getState().apply(await window.resonance.feedback.state())
  } catch {
    /* main not ready yet: the next change event fills it in */
  }
}

export const useIsLiked = (id: number | null | undefined): boolean => useFeedback((s) => id != null && s.liked.has(id))
export const isLiked = (id: number): boolean => useFeedback.getState().liked.has(id)

export function setLiked(id: number, liked: boolean): void {
  useFeedback.setState((s) => {
    const m = new Map(s.liked)
    if (liked) m.set(id, m.get(id) ?? Date.now())
    else m.delete(id)
    return { liked: m }
  })
  toast(t(liked ? 'likes.added' : 'likes.removed'))
  window.resonance.feedback.setLiked(id, liked).catch(() => void reload())
}

export const toggleLike = (id: number): void => setLiked(id, !isLiked(id))

export function setHidden(id: number, hidden: boolean): void {
  useFeedback.setState((s) => {
    const h = new Set(s.hidden)
    if (hidden) h.add(id)
    else h.delete(id)
    return { hidden: h }
  })
  toast(t(hidden ? 'likes.hiddenToast' : 'likes.unhiddenToast'))
  window.resonance.feedback.setHidden(id, hidden).catch(() => void reload())
}

export function setArtistBlocked(id: number, name: string, blocked: boolean): void {
  useFeedback.setState((s) => {
    const b = new Set(s.blockedArtists)
    if (blocked) b.add(id)
    else b.delete(id)
    return { blockedArtists: b }
  })
  toast(t(blocked ? 'likes.blockedToast' : 'likes.unblockedToast', { name }))
  window.resonance.feedback.setArtistBlocked(id, blocked).catch(() => void reload())
}
