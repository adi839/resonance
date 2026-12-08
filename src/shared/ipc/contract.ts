import type {
  AlbumRow,
  ArtistRow,
  Folder,
  GenreRow,
  LibraryDelta,
  PlayerCommand,
  ScanProgress,
  TracksPage
} from '../types'
import type { DeepPartial, Settings } from '../settings'

/**
 * Request/response channels (renderer → main, ipcRenderer.invoke).
 * Each entry: [argument tuple, result]. Main validates arguments with zod (src/main/ipc/router.ts).
 */
export interface InvokeContract {
  'library:getTracks': [[cursor: number, limit: number], TracksPage]
  'library:getAlbums': [[], AlbumRow[]]
  'library:getArtists': [[], ArtistRow[]]
  'library:getGenres': [[], GenreRow[]]
  'library:getScanStatus': [[], ScanProgress]
  'library:rescan': [[full: boolean], void]
  'folders:list': [[], Folder[]]
  'folders:add': [[], Folder[]]
  'folders:remove': [[id: number], Folder[]]
  'settings:get': [[], Settings]
  'settings:set': [[patch: DeepPartial<Settings>], Settings]
  'app:version': [[], string]
}

/** Events (main → renderer). */
export interface EventContract {
  'library:scanProgress': ScanProgress
  'library:changed': LibraryDelta
  'settings:changed': Settings
  'player:command': PlayerCommand
}

export type InvokeChannel = keyof InvokeContract
export type InvokeArgs<C extends InvokeChannel> = InvokeContract[C][0]
export type InvokeResult<C extends InvokeChannel> = InvokeContract[C][1]
export type EventChannel = keyof EventContract

export type Unsubscribe = () => void

/** The object exposed as `window.resonance` by the preload. */
export interface ResonanceApi {
  library: {
    getTracks(cursor: number, limit: number): Promise<TracksPage>
    getAlbums(): Promise<AlbumRow[]>
    getArtists(): Promise<ArtistRow[]>
    getGenres(): Promise<GenreRow[]>
    getScanStatus(): Promise<ScanProgress>
    rescan(full?: boolean): Promise<void>
    onScanProgress(cb: (p: ScanProgress) => void): Unsubscribe
    onChanged(cb: (d: LibraryDelta) => void): Unsubscribe
  }
  folders: {
    list(): Promise<Folder[]>
    add(): Promise<Folder[]>
    remove(id: number): Promise<Folder[]>
  }
  settings: {
    get(): Promise<Settings>
    set(patch: DeepPartial<Settings>): Promise<Settings>
    onChanged(cb: (s: Settings) => void): Unsubscribe
  }
  player: {
    onCommand(cb: (c: PlayerCommand) => void): Unsubscribe
  }
  app: {
    version(): Promise<string>
    platform: string
  }
}
