import { create } from 'zustand'
import type { MissingSong } from '@shared/playlists'
import { nowPlayingInListen, useListen } from './listenOnline'

export interface GetSongRequest {
  key: number
  /** what the form starts with: the song playing in the panel, else the panel's search words */
  song: MissingSong
  /** where the details came from (the dialog says so): the song playing in the panel, or the search because
   * nothing played there or an ad was playing */
  from: 'panel' | 'search' | 'ad'
}

interface GetSongState {
  request: GetSongRequest | null
}

export const useGetSong = create<GetSongState>(() => ({ request: null }))

let nextKey = 1

/**
 * Get this song (D219): a song heard in Listen online goes into a playlist as a song you don't have yet, then
 * on to a free download or a store. The form starts from the song the panel plays (D220), else its search.
 */
export async function openGetSong(): Promise<void> {
  const playing = await nowPlayingInListen()
  const song: MissingSong = playing && playing !== 'ad' ? playing : { title: useListen.getState().query, artist: '', album: null }
  useGetSong.setState({ request: { key: nextKey++, song, from: playing === 'ad' ? 'ad' : playing ? 'panel' : 'search' } })
}

export const closeGetSong = (): void => useGetSong.setState({ request: null })

/** the playlist songs went to last time (D221), kept on this computer only */
const LAST_KEY = 'resonance.getSong.playlist'

export function lastGetSongPlaylist(): number | null {
  try {
    const v = Number(localStorage.getItem(LAST_KEY))
    return Number.isInteger(v) && v > 0 ? v : null
  } catch {
    return null
  }
}

export function rememberGetSongPlaylist(id: number): void {
  try {
    localStorage.setItem(LAST_KEY, String(id))
  } catch {
    // storage unavailable: the form starts from the default next time
  }
}
