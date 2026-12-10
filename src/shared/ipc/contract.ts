import type {
  AlbumRow,
  ArtistRow,
  ExportRect,
  Folder,
  GenreRow,
  LibraryDelta,
  LyricsResult,
  PersistedPlayerState,
  PlayerCommand,
  PlayerSave,
  PlayerSnapshot,
  PlayEventInput,
  RecentItem,
  ScanProgress,
  SearchResults,
  StatsOverview,
  StatsRange,
  TracksPage,
  WrappedData,
  WrappedPeriod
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
  'search:query': [[q: string], SearchResults]
  'folders:list': [[], Folder[]]
  'folders:add': [[], Folder[]]
  'folders:remove': [[id: number], Folder[]]
  'settings:get': [[], Settings]
  'settings:set': [[patch: DeepPartial<Settings>], Settings]
  'player:loadState': [[], PersistedPlayerState | null]
  'player:saveState': [[state: PlayerSave], void]
  'player:broadcast': [[snapshot: PlayerSnapshot], void]
  'history:log': [[event: PlayEventInput], void]
  'history:recent': [[limit: number], RecentItem[]]
  'history:clear': [[], void]
  'stats:overview': [[range: StatsRange], StatsOverview]
  'stats:periods': [[], WrappedPeriod[]]
  'stats:wrapped': [[period: { year: number; month: number | null }], WrappedData]
  'stats:exportImage': [[rect: ExportRect, suggestedName: string], string | null]
  'lyrics:get': [[trackId: number], LyricsResult]
  'lyrics:refetch': [[trackId: number], LyricsResult]
  'lyrics:setOffset': [[trackId: number, ms: number], void]
  'app:version': [[], string]
  'app:showInFolder': [[trackId: number], void]
}

/** Events (main → renderer). */
export interface EventContract {
  'library:scanProgress': ScanProgress
  'library:changed': LibraryDelta
  'settings:changed': Settings
  'player:command': PlayerCommand
  /** main is about to quit: send the final player state now */
  'player:flush': null
  /** a play was logged or the history was cleared */
  'history:changed': null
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
  search: {
    query(q: string): Promise<SearchResults>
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
    loadState(): Promise<PersistedPlayerState | null>
    saveState(s: PlayerSave): Promise<void>
    broadcast(s: PlayerSnapshot): Promise<void>
    onCommand(cb: (c: PlayerCommand) => void): Unsubscribe
    onFlush(cb: () => void): Unsubscribe
  }
  history: {
    log(e: PlayEventInput): Promise<void>
    recent(limit: number): Promise<RecentItem[]>
    clear(): Promise<void>
    onChanged(cb: () => void): Unsubscribe
  }
  stats: {
    overview(range: StatsRange): Promise<StatsOverview>
    periods(): Promise<WrappedPeriod[]>
    wrapped(period: { year: number; month: number | null }): Promise<WrappedData>
    /** capture part of the window as a PNG and offer to save it; resolves to the saved path or null */
    exportImage(rect: ExportRect, suggestedName: string): Promise<string | null>
  }
  lyrics: {
    /** local sources first, then LRCLIB when online lyrics are on; cached per track */
    get(trackId: number): Promise<LyricsResult>
    /** "search again": skips every cache */
    refetch(trackId: number): Promise<LyricsResult>
    /** per-track sync adjustment in ms ("+" = lyrics sooner) */
    setOffset(trackId: number, ms: number): Promise<void>
  }
  app: {
    version(): Promise<string>
    showInFolder(trackId: number): Promise<void>
    platform: string
  }
}
