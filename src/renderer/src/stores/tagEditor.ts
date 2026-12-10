import { create } from 'zustand'

/** What the Edit tags dialog is open for (D178): one song, or the shared fields of an album. */
export interface TagEditorRequest {
  mode: 'song' | 'album'
  trackIds: number[]
  /** the album's name, for the hint ("all 4 songs of …") */
  name: string
  /** a fresh editor each time the dialog opens */
  key: number
}

let nextKey = 1

export const useTagEditor = create<{ request: TagEditorRequest | null }>(() => ({ request: null }))

export const editSongTags = (trackId: number): void =>
  useTagEditor.setState({ request: { mode: 'song', trackIds: [trackId], name: '', key: nextKey++ } })

export const editAlbumTags = (trackIds: number[], name: string): void => {
  if (trackIds.length) useTagEditor.setState({ request: { mode: 'album', trackIds, name, key: nextKey++ } })
}

export const closeTagEditor = (): void => useTagEditor.setState({ request: null })
