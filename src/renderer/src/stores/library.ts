import { create } from 'zustand'
import type { AlbumRow, ArtistRow, Folder, GenreRow, ScanProgress, TrackRow } from '@shared/types'

const IDLE: ScanProgress = {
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

export interface LibraryIndexes {
  tracksByAlbum: Map<number, TrackRow[]>
  tracksByArtist: Map<number, TrackRow[]>
  tracksByGenre: Map<number, TrackRow[]>
  albumsByArtist: Map<number, AlbumRow[]>
}

interface LibraryState {
  status: 'idle' | 'loading' | 'ready'
  version: number
  tracks: TrackRow[]
  trackById: Map<number, TrackRow>
  albums: AlbumRow[]
  albumById: Map<number, AlbumRow>
  artists: ArtistRow[]
  artistById: Map<number, ArtistRow>
  genres: GenreRow[]
  genreById: Map<number, GenreRow>
  folders: Folder[]
  scan: ScanProgress
  indexes: LibraryIndexes
  load(): Promise<void>
  setFolders(f: Folder[]): void
}

const byDiscTrack = (a: TrackRow, b: TrackRow): number =>
  (a.discNo ?? 1) - (b.discNo ?? 1) || (a.trackNo ?? 9999) - (b.trackNo ?? 9999) || a.title.localeCompare(b.title)

function buildIndexes(tracks: TrackRow[], albums: AlbumRow[]): LibraryIndexes {
  const tracksByAlbum = new Map<number, TrackRow[]>()
  const tracksByArtist = new Map<number, TrackRow[]>()
  const tracksByGenre = new Map<number, TrackRow[]>()
  const push = <K,>(m: Map<K, TrackRow[]>, k: K, t: TrackRow): void => {
    const list = m.get(k)
    if (list) list.push(t)
    else m.set(k, [t])
  }
  for (const t of tracks) {
    if (t.albumId != null) push(tracksByAlbum, t.albumId, t)
    for (const a of t.artistIds) push(tracksByArtist, a, t)
    for (const g of t.genreIds) push(tracksByGenre, g, t)
  }
  for (const list of tracksByAlbum.values()) list.sort(byDiscTrack)
  const albumsByArtist = new Map<number, AlbumRow[]>()
  for (const al of albums) {
    if (al.artistId == null) continue
    const list = albumsByArtist.get(al.artistId)
    if (list) list.push(al)
    else albumsByArtist.set(al.artistId, [al])
  }
  for (const list of albumsByArtist.values()) list.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  return { tracksByAlbum, tracksByArtist, tracksByGenre, albumsByArtist }
}

let loading: Promise<void> | null = null
let reloadAgain = false

export const useLibrary = create<LibraryState>((set, get) => ({
  status: 'idle',
  version: 0,
  tracks: [],
  trackById: new Map(),
  albums: [],
  albumById: new Map(),
  artists: [],
  artistById: new Map(),
  genres: [],
  genreById: new Map(),
  folders: [],
  scan: IDLE,
  indexes: buildIndexes([], []),

  async load() {
    if (loading) {
      reloadAgain = true
      return loading
    }
    if (get().status === 'idle') set({ status: 'loading' })
    loading = (async () => {
      const api = window.resonance
      const tracks: TrackRow[] = []
      let cursor: number | null = 0
      while (cursor != null) {
        const page = await api.library.getTracks(cursor, 5000)
        tracks.push(...page.rows)
        cursor = page.next
      }
      const [albums, artists, genres, folders] = await Promise.all([
        api.library.getAlbums(),
        api.library.getArtists(),
        api.library.getGenres(),
        api.folders.list()
      ])
      artists.sort((a, b) => a.sortName.localeCompare(b.sortName))
      genres.sort((a, b) => b.trackCount - a.trackCount)
      set({
        status: 'ready',
        version: get().version + 1,
        tracks,
        trackById: new Map(tracks.map((t) => [t.id, t])),
        albums,
        albumById: new Map(albums.map((a) => [a.id, a])),
        artists,
        artistById: new Map(artists.map((a) => [a.id, a])),
        genres,
        genreById: new Map(genres.map((g) => [g.id, g])),
        folders,
        indexes: buildIndexes(tracks, albums)
      })
    })()
    try {
      await loading
    } finally {
      loading = null
    }
    if (reloadAgain) {
      reloadAgain = false
      await get().load()
    }
  },

  setFolders(folders) {
    set({ folders })
  }
}))

/** Wire IPC events: reload on library changes (throttled while a scan is running). */
export function initLibrarySync(): () => void {
  const api = window.resonance
  let timer: ReturnType<typeof setTimeout> | null = null
  let due = 0
  /** Coalesce reloads; a sooner request (e.g. scan finished) replaces a later pending one. */
  const schedule = (delay: number): void => {
    const at = Date.now() + delay
    if (timer && due <= at) return
    if (timer) clearTimeout(timer)
    due = at
    timer = setTimeout(() => {
      timer = null
      void useLibrary.getState().load()
    }, delay)
  }
  const offChanged = api.library.onChanged(() => schedule(useLibrary.getState().scan.running ? 2000 : 250))
  const offProgress = api.library.onScanProgress((p) => {
    const wasRunning = useLibrary.getState().scan.running
    useLibrary.setState({ scan: p })
    if (wasRunning && !p.running) schedule(50)
  })
  void api.library.getScanStatus().then((p) => useLibrary.setState({ scan: p }))
  void useLibrary.getState().load()
  return () => {
    offChanged()
    offProgress()
    if (timer) clearTimeout(timer)
  }
}
