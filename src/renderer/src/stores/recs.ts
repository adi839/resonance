import { create } from 'zustand'
import { contextKey, type QueueState } from '@shared/core/queue'
import { t } from '@shared/i18n'
import type { MixSummary, PlayContext, RadioSeed } from '@shared/types'
import { useLibrary } from './library'
import { usePlayer } from './player'
import { useSettings } from './settings'
import { toast } from './toast'

/**
 * Recommendations in the renderer: the Home mixes, starting a radio, and keeping the queue topped up —
 * autoplay after the end of a context (and for every station) and Smart Shuffle picks. All requests go to
 * the analytics worker through main; the UI never waits on them.
 */

/* ───────── titles ───────── */

export function mixTitle(m: Pick<MixSummary, 'kind' | 'slot' | 'decade'>): string {
  switch (m.kind) {
    case 'daily':
      return t('mixes.daily', { n: m.slot })
    case 'discover':
      return t('mixes.discover')
    case 'onRepeat':
      return t('mixes.onRepeat')
    case 'repeatRewind':
      return t('mixes.repeatRewind')
    case 'timeCapsule':
      return t('mixes.timeCapsule', { decade: String(m.decade ?? '') }) // a year, not a number: no "2,020s"
    case 'recentlyAdded':
      return t('mixes.recentlyAdded')
  }
}

/** "A, B and more" from the mix's main artists. */
export function mixArtists(m: Pick<MixSummary, 'artistIds'>): string {
  const byId = useLibrary.getState().artistById
  const names = m.artistIds.map((id) => byId.get(id)?.name).filter((n): n is string => !!n)
  if (!names.length) return ''
  if (names.length === 1) return names[0]
  return t('mixes.artistsAndMore', { names: names.slice(0, 3).join(', ') })
}

/** One line saying why this mix exists. */
export function mixExplanation(m: MixSummary): string {
  const titleOf = (id: number): string | undefined => useLibrary.getState().trackById.get(id)?.title
  const because = m.because.map(titleOf).filter((x): x is string => !!x)
  if (m.coldStart && (m.kind === 'daily' || m.kind === 'timeCapsule')) return t('mixes.coldStart')
  if (because.length && (m.kind === 'daily' || m.kind === 'discover')) {
    return because.length > 1 ? t('mixes.becauseTwo', { a: because[0], b: because[1] }) : t('mixes.because', { a: because[0] })
  }
  switch (m.kind) {
    case 'discover':
      return t('mixes.discoverHint')
    case 'onRepeat':
      return t('mixes.onRepeatHint')
    case 'repeatRewind':
      return t('mixes.repeatRewindHint')
    case 'timeCapsule':
      return t('mixes.timeCapsuleHint', { decade: String(m.decade ?? '') })
    case 'recentlyAdded':
      return t('mixes.recentlyAddedHint')
    default:
      return mixArtists(m)
  }
}

export function mixContext(m: MixSummary, trackIds: number[]): PlayContext {
  return { type: 'mix', id: m.key, name: mixTitle(m), trackIds }
}

/* ───────── the Home shelf ───────── */

interface MixesState {
  mixes: MixSummary[] | null
  error: boolean
  load(): Promise<void>
}

let loading: Promise<void> | null = null

export const useMixes = create<MixesState>((set) => ({
  mixes: null,
  error: false,
  load() {
    loading ??= window.resonance.recs
      .home()
      .then((mixes) => set({ mixes, error: false }))
      .catch(() => set((s) => ({ mixes: s.mixes ?? [], error: true })))
      .finally(() => (loading = null))
    return loading
  }
}))

/* ───────── radio ───────── */

export async function startRadio(seed: Exclude<RadioSeed, { type: 'tracks' }>, name: string): Promise<void> {
  try {
    const r = await window.resonance.recs.radio(seed, { count: 30, exclude: [] })
    const ids = [...r.start, ...r.picks.map((p) => p.id)]
    if (ids.length < 2) {
      toast(t('radio.empty'))
      return
    }
    // a station plays in its own order
    usePlayer.getState().playContext({ type: 'radio', id: `${seed.type}:${seed.id}`, name: t('radio.name', { name }), trackIds: ids }, 0, { shuffle: false })
    toast(t('radio.started', { name }))
  } catch {
    toast(t('radio.failed'))
  }
}

/** The station's seed back from a radio context id ("track:12"). */
function radioSeed(id: string): Exclude<RadioSeed, { type: 'tracks' }> | null {
  const m = /^(track|artist|album):(\d+)$/.exec(id)
  return m ? { type: m[1] as 'track' | 'artist' | 'album', id: Number(m[2]) } : null
}

/* ───────── keeping the queue topped up ───────── */

const MAX_IDS = 20_000
let smartBusy = ''
let autoBusy = ''
/** contexts for which Smart Shuffle found nothing (don't ask again for this pass) */
const smartExhausted = new Set<string>()
const autoExhausted = new Set<string>()

function recentIds(q: QueueState, n: number): number[] {
  const ids = q.history.slice(-n).map((h) => h.trackId)
  if (q.current) ids.push(q.current.trackId)
  return ids
}

async function topUpSmart(q: QueueState): Promise<void> {
  if (!q.context || !q.shuffle || !q.smart || q.context.type === 'radio') return
  const key = `${contextKey(q.context)}#${q.pass}`
  const lastAfter = q.smartQ.reduce((m, e) => Math.max(m, e.after), q.cursor)
  const ahead = q.smartQ.filter((e) => e.after >= q.cursor).length
  if (ahead >= 3 || q.order.length - 1 - lastAfter < 3 || smartBusy === key || smartExhausted.has(key)) return
  smartBusy = key
  try {
    const exclude = [...q.smartQ.map((e) => e.item.trackId), ...recentIds(q, 200)]
    const picks = await window.resonance.recs.smartShuffle({ trackIds: q.context.trackIds.slice(0, MAX_IDS), exclude: exclude.slice(0, MAX_IDS), count: 6 })
    const now = usePlayer.getState().queue
    if (!now.context || contextKey(now.context) !== contextKey(q.context) || !now.smart) return
    if (!picks.length) smartExhausted.add(key)
    else usePlayer.getState().addSmart(picks.map((p) => p.id))
  } catch {
    // offline worker or timeout: Smart Shuffle simply adds nothing this time
  } finally {
    smartBusy = ''
  }
}

async function topUpAutoplay(q: QueueState): Promise<void> {
  if (!q.context || !q.current || q.repeat !== 'off' || q.priority.length) return
  const isRadio = q.context.type === 'radio'
  if (!isRadio && !useSettings.getState().settings?.autoplay) return
  const contextLeft = Math.max(0, q.order.length - q.cursor - 1)
  const nearEnd = q.current.origin === 'autoplay' || contextLeft <= 1
  if (!nearEnd || q.autoplay.length >= 3) return
  const key = `${contextKey(q.context)}#${q.autoplay.length}#${q.history.length}`
  if (autoBusy === key || autoExhausted.has(contextKey(q.context))) return
  autoBusy = key
  try {
    const seed: RadioSeed | null = isRadio ? radioSeed(q.context.id) : { type: 'tracks', ids: recentIds(q, 3).slice(-3) }
    if (!seed) return
    const exclude = [...q.context.trackIds, ...q.autoplay.map((x) => x.trackId), ...recentIds(q, 300)]
    const r = await window.resonance.recs.radio(seed, { count: 10, exclude: [...new Set(exclude)].slice(0, MAX_IDS) })
    const ids = [...r.start.filter((id) => !exclude.includes(id)), ...r.picks.map((p) => p.id)]
    const now = usePlayer.getState().queue
    if (!now.context || contextKey(now.context) !== contextKey(q.context)) return
    if (!ids.length) autoExhausted.add(contextKey(q.context))
    else usePlayer.getState().appendAutoplay(ids)
  } catch {
    // no recommendations right now: the queue ends as it would without autoplay
  } finally {
    autoBusy = ''
  }
}

/** Watch the queue and settings; top up Smart Shuffle and autoplay a moment after things settle. */
export function initRecsQueue(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const schedule = (): void => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      const q = usePlayer.getState().queue
      void topUpSmart(q)
      void topUpAutoplay(q)
    }, 500)
  }
  const offs = [
    usePlayer.subscribe((s, prev) => {
      if (s.queue === prev.queue) return
      if (s.queue.context !== prev.queue.context) {
        smartExhausted.clear()
        autoExhausted.clear()
      }
      schedule()
    }),
    useSettings.subscribe(schedule)
  ]
  return () => {
    offs.forEach((off) => off())
    if (timer) clearTimeout(timer)
  }
}
