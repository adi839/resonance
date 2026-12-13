import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { PlaylistCreate, PlaylistDetail, PlaylistSummary } from '@shared/playlists'
import type { PlayContext, TrackRow } from '@shared/types'
import { useLibrary } from './library'
import { usePlayer } from './player'
import { toast } from './toast'

/** Playlists (M7): the list lives in main; every window gets the full list on each change. */
interface PlaylistsState {
  list: PlaylistSummary[]
  byId: Map<number, PlaylistSummary>
  ready: boolean
}

export const usePlaylists = create<PlaylistsState>(() => ({ list: [], byId: new Map(), ready: false }))

function apply(list: PlaylistSummary[]): void {
  usePlaylists.setState({ list, byId: new Map(list.map((p) => [p.id, p])), ready: true })
}

export function initPlaylists(): () => void {
  void window.resonance.playlists.list().then(apply)
  return window.resonance.playlists.onChanged(apply)
}

export async function createPlaylist(input: PlaylistCreate = {}): Promise<PlaylistSummary> {
  const p = await window.resonance.playlists.create(input)
  const s = usePlaylists.getState()
  if (!s.byId.has(p.id)) apply([...s.list, p].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id))
  return p
}

export async function addToPlaylist(id: number, trackIds: number[]): Promise<void> {
  const name = usePlaylists.getState().byId.get(id)?.name ?? ''
  try {
    const r = await window.resonance.playlists.addTracks(id, trackIds)
    if (r.added === 0) toast(t('playlists.alreadyIn', { name }))
    else if (r.skipped > 0) toast(t('playlists.addedSome', { count: r.added, name, skipped: r.skipped }))
    else toast(t('playlists.added', { count: r.added, name }))
  } catch {
    toast(t('playlists.alreadyIn', { name }))
  }
}

/**
 * A playlist with every song of a folder, that follows it (D201): a folder of the library (Folders tab), or
 * null to pick one. Returns the playlist to open; null when cancelled.
 */
export async function playlistFromFolder(folder: string | null): Promise<PlaylistSummary | null> {
  let r: Awaited<ReturnType<typeof window.resonance.playlists.fromFolder>>
  try {
    r = await window.resonance.playlists.fromFolder(folder)
  } catch {
    r = null
  }
  if (!r) {
    // cancelling the dialog says nothing; a folder of the page that can't be used does
    if (folder != null) toast(t('playlists.fromFolderFailed'))
    return null
  }
  const p = r.playlist
  const s = usePlaylists.getState()
  if (!s.byId.has(p.id)) apply([...s.list, p].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id))
  if (r.scanning) {
    toast(t('playlists.fromFolderScanning', { name: p.name }))
    void window.resonance.folders.list().then((f) => useLibrary.getState().setFolders(f))
  } else if (r.created) toast(t('playlists.fromFolderMade', { count: r.added, name: p.name }))
  else if (r.added) toast(t('playlists.fromFolderJoined', { count: r.added, name: p.name }))
  return p
}

/** Same folder, whatever the case or a trailing separator. */
export function sameFolder(a: string, b: string): boolean {
  const n = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
  return n(a) === n(b)
}

/** A folder's own name ("C:\\Music\\Road Trip" → "Road Trip"). */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? folder
}

/** The playlist that follows this folder, if one does. */
export function useFolderPlaylist(folder: string | null): PlaylistSummary | undefined {
  return usePlaylists((s) => (folder ? s.list.find((p) => p.folder != null && sameFolder(p.folder, folder)) : undefined))
}

/** A new playlist holding these songs, named after what they came from (or the next default name). */
export async function newPlaylistWith(trackIds: number[], name?: string): Promise<PlaylistSummary> {
  const p = await createPlaylist({ name, trackIds })
  toast(t('playlists.added', { count: trackIds.length, name: p.name }))
  return p
}

/** The play context of a playlist: its songs that are in the library and playable, in order. */
export function playlistContext(detail: Pick<PlaylistDetail, 'id' | 'name' | 'entries'>, trackById: Map<number, TrackRow>): PlayContext {
  const trackIds = detail.entries.map((e) => e.trackId).filter((id): id is number => id != null && trackById.get(id)?.playable === true)
  return { type: 'playlist', id: String(detail.id), name: detail.name, trackIds }
}

/** Play a playlist from anywhere (cards, sidebar): loads its songs first; toggles when it is playing. */
export async function playPlaylist(id: number): Promise<void> {
  const p = usePlayer.getState()
  if (p.context?.type === 'playlist' && p.context.id === String(id) && p.currentId != null) {
    p.toggle()
    return
  }
  const detail = await window.resonance.playlists.get(id)
  if (!detail) return
  const ctx = playlistContext(detail, useLibrary.getState().trackById)
  if (ctx.trackIds.length) usePlayer.getState().playContext(ctx)
}

/** One playlist with its entries, reloaded when it or the library changes. */
export function usePlaylistDetail(id: number | null): { detail: PlaylistDetail | null; loading: boolean; reload: () => void } {
  const summary = usePlaylists((s) => (id != null ? s.byId.get(id) : undefined))
  const libraryVersion = useLibrary((s) => s.version)
  const [state, setState] = useState<{ id: number | null; detail: PlaylistDetail | null; loading: boolean }>({ id: null, detail: null, loading: true })
  const [nonce, setNonce] = useState(0)
  const stamp = summary ? `${summary.updatedAt}:${summary.trackCount}:${summary.missingCount}:${summary.coverHash}` : ''
  useEffect(() => {
    if (id == null) return
    let alive = true
    setState((s) => (s.id === id ? s : { id, detail: null, loading: true }))
    void window.resonance.playlists.get(id).then((detail) => {
      if (alive) setState({ id, detail, loading: false })
    })
    return () => {
      alive = false
    }
  }, [id, stamp, libraryVersion, nonce])
  return { detail: state.id === id ? state.detail : null, loading: state.id !== id || state.loading, reload: () => setNonce((n) => n + 1) }
}

/* ───────── drag and drop ───────── */

/** Songs dragged from any list, onto a playlist (sidebar, playlist page). */
export const DRAG_TRACKS = 'application/x-resonance-tracks'
/** Rows dragged inside a playlist page (reordering). */
export const DRAG_ENTRIES = 'application/x-resonance-entries'

export function setDragTracks(e: React.DragEvent, trackIds: number[], label: string): void {
  e.dataTransfer.setData(DRAG_TRACKS, JSON.stringify(trackIds))
  e.dataTransfer.setData('text/plain', label)
  e.dataTransfer.effectAllowed = 'copyMove'
  // a small label instead of the whole row as the drag image
  const ghost = document.createElement('div')
  ghost.textContent = label
  ghost.className = 'drag-ghost'
  document.body.appendChild(ghost)
  e.dataTransfer.setDragImage(ghost, 12, 16)
  setTimeout(() => ghost.remove(), 0)
}

export function dragTrackIds(e: React.DragEvent): number[] | null {
  const raw = e.dataTransfer.getData(DRAG_TRACKS)
  if (!raw) return null
  try {
    const ids = JSON.parse(raw) as unknown
    return Array.isArray(ids) ? ids.filter((x): x is number => Number.isInteger(x) && x > 0).slice(0, 20000) : null
  } catch {
    return null
  }
}

export const hasDragTracks = (e: React.DragEvent): boolean => e.dataTransfer.types.includes(DRAG_TRACKS)

/* ───────── dialogs ───────── */

interface PlaylistDialogsState {
  /** smart playlist editor: `playlistId` null creates one */
  smart: { playlistId: number | null } | null
  /** name, description and picture */
  details: number | null
  importOpen: boolean
  /** "Delete playlist?" confirmation; `after` runs once it is deleted (leave its page) */
  deleting: { id: number; after?: () => void } | null
}

export const usePlaylistDialogs = create<PlaylistDialogsState>(() => ({ smart: null, details: null, importOpen: false, deleting: null }))
export const confirmDeletePlaylist = (id: number, after?: () => void): void => usePlaylistDialogs.setState({ deleting: { id, after } })

export const openSmartEditor = (playlistId: number | null = null): void => usePlaylistDialogs.setState({ smart: { playlistId } })
export const openDetails = (playlistId: number): void => usePlaylistDialogs.setState({ details: playlistId })
export const openImport = (): void => usePlaylistDialogs.setState({ importOpen: true })
