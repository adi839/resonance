import type { AnalysisStatus } from '../analysis'
import type { ClearCacheResult, OnlineStatus, StorageUsage } from '../online'
import type { FreeDownloadPick, FreeDownloadsStatus, FreeSearchResult } from '../freeDownloads'
import type { ListenHomes } from '../listenOnline'
import type { UpdateStatus } from '../updates'
import type {
  AlbumRow,
  ArtistRow,
  ExportRect,
  FeedbackState,
  MixDetail,
  MixSummary,
  RadioResult,
  RadioSeed,
  RecItem,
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
import type { TagFileInfo, TagWriteItem, TagWriteResult } from '../tags'
import type {
  AddResult,
  ImportCommitPlaylist,
  ImportPreview,
  M3uExportResult,
  PlaylistCreate,
  FolderPlaylistResult,
  PlaylistDetail,
  PlaylistPatch,
  PlaylistSummary,
  RulesPreview,
  SmartRules,
  StoreId,
  MissingSong,
  AddMissingResult
} from '../playlists'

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
  'feedback:state': [[], FeedbackState]
  'feedback:setLiked': [[trackId: number, liked: boolean], void]
  'feedback:setHidden': [[trackId: number, hidden: boolean], void]
  'feedback:setArtistBlocked': [[artistId: number, blocked: boolean], void]
  'features:status': [[], AnalysisStatus]
  /** analysed loudness (RMS dBFS) of songs, for normalising songs without ReplayGain tags */
  'features:loudness': [[number[]], [number, number][]]
  'recs:home': [[], MixSummary[]]
  'recs:mix': [[key: string], MixDetail | null]
  'recs:radio': [[seed: RadioSeed, opts: { count: number; exclude: number[] }], RadioResult]
  'recs:smartShuffle': [[input: { trackIds: number[]; exclude: number[]; count: number }], RecItem[]]
  'recs:similar': [[trackId: number, limit: number], RecItem[]]
  'lyrics:get': [[trackId: number], LyricsResult]
  'lyrics:refetch': [[trackId: number], LyricsResult]
  'lyrics:setOffset': [[trackId: number, ms: number], void]
  'playlists:list': [[], PlaylistSummary[]]
  'playlists:get': [[id: number], PlaylistDetail | null]
  'playlists:create': [[input: PlaylistCreate], PlaylistSummary]
  'playlists:update': [[id: number, patch: PlaylistPatch], void]
  'playlists:delete': [[id: number], void]
  'playlists:addTracks': [[id: number, trackIds: number[]], AddResult]
  'playlists:removeEntries': [[id: number, entryIds: number[]], void]
  'playlists:moveEntries': [[id: number, entryIds: number[], beforeEntryId: number | null], void]
  'playlists:chooseCover': [[id: number], boolean]
  'playlists:clearCover': [[id: number], void]
  'playlists:exportM3u': [[id: number], M3uExportResult | null]
  'playlists:importFiles': [[], ImportPreview | null]
  'playlists:importCommit': [[playlists: ImportCommitPlaylist[]], number[]]
  'playlists:previewRules': [[rules: SmartRules], RulesPreview]
  'playlists:containing': [[trackId: number], number[]]
  'playlists:fromFolder': [[folder: string | null], FolderPlaylistResult | null]
  'playlists:unfollowFolder': [[id: number], void]
  'playlists:addMissing': [[id: number, song: MissingSong], AddMissingResult | null]
  'app:version': [[], string]
  'app:showInFolder': [[trackId: number], void]
  'app:openStore': [[store: StoreId, query: string], void]
  'app:storage': [[], StorageUsage]
  'app:clearCache': [[], ClearCacheResult]
  'online:status': [[], OnlineStatus]
  'window:setMini': [[on: boolean], void]
  'window:isMini': [[], boolean]
  'tags:read': [[trackIds: number[]], TagFileInfo[]]
  'tags:write': [[items: TagWriteItem[]], TagWriteResult]
  'freeDownloads:search': [[entryIds: number[], again: boolean], FreeSearchResult]
  'freeDownloads:cancelSearch': [[], void]
  'freeDownloads:start': [[picks: FreeDownloadPick[]], FreeDownloadsStatus]
  'freeDownloads:cancel': [[], void]
  'freeDownloads:status': [[], FreeDownloadsStatus]
  'freeDownloads:openPage': [[key: string, what: 'source' | 'license'], void]
  'freeDownloads:chooseFolder': [[], string | null]
  'freeDownloads:resetFolder': [[], string]
  'freeDownloads:openFolder': [[], void]
  'listen:homes': [[], ListenHomes | null]
  'listen:openInBrowser': [[url: string], void]
  'listen:clearData': [[], void]
  'updates:status': [[], UpdateStatus]
  'updates:check': [[], UpdateStatus]
  'updates:restart': [[], void]
  'updates:openNotes': [[], void]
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
  /** likes / hidden songs / blocked artists changed (any window) */
  'feedback:changed': FeedbackState
  /** background audio analysis progressed or paused/resumed */
  'features:progress': AnalysisStatus
  /** a playlist was created, changed or deleted (any window); the full list */
  'playlists:changed': PlaylistSummary[]
  /** online lookups (covers, Last.fm) progressed or stopped */
  'online:status': OnlineStatus
  /** the window became the mini player, or the full window again */
  'window:mini': boolean
  /** free downloads: search or download progress (at most four times a second) */
  'freeDownloads:status': FreeDownloadsStatus
  /** updates: a check, download progress, ready to install (D213) */
  'updates:status': UpdateStatus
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
  feedback: {
    state(): Promise<FeedbackState>
    setLiked(trackId: number, liked: boolean): Promise<void>
    /** "Hide from recommendations" */
    setHidden(trackId: number, hidden: boolean): Promise<void>
    /** "Don't recommend this artist" */
    setArtistBlocked(artistId: number, blocked: boolean): Promise<void>
    onChanged(cb: (state: FeedbackState) => void): Unsubscribe
  }
  /** the recommender (runs in the analytics worker) */
  recs: {
    /** the day's "Made for you" mixes (generated once a day, or when the library changes) */
    home(): Promise<MixSummary[]>
    mix(key: string): Promise<MixDetail | null>
    /** a station from a song, artist or album, or (autoplay) from the songs that just played */
    radio(seed: RadioSeed, opts: { count: number; exclude: number[] }): Promise<RadioResult>
    /** songs that fit a set (Smart Shuffle), never from the set itself */
    smartShuffle(input: { trackIds: number[]; exclude: number[]; count: number }): Promise<RecItem[]>
    similar(trackId: number, limit: number): Promise<RecItem[]>
  }
  /** background audio analysis (the recommender's audio features) */
  features: {
    status(): Promise<AnalysisStatus>
    onProgress(cb: (s: AnalysisStatus) => void): Unsubscribe
    /** [trackId, RMS dBFS] for the analysed songs among `ids` (≤ 50) */
    loudness(ids: number[]): Promise<[number, number][]>
  }
  lyrics: {
    /** local sources first, then LRCLIB when online lyrics are on; cached per track */
    get(trackId: number): Promise<LyricsResult>
    /** "search again": skips every cache */
    refetch(trackId: number): Promise<LyricsResult>
    /** per-track sync adjustment in ms ("+" = lyrics sooner) */
    setOffset(trackId: number, ms: number): Promise<void>
  }
  playlists: {
    list(): Promise<PlaylistSummary[]>
    get(id: number): Promise<PlaylistDetail | null>
    create(input: PlaylistCreate): Promise<PlaylistSummary>
    update(id: number, patch: PlaylistPatch): Promise<void>
    delete(id: number): Promise<void>
    /** at the end; songs already there are skipped */
    addTracks(id: number, trackIds: number[]): Promise<AddResult>
    removeEntries(id: number, entryIds: number[]): Promise<void>
    /** move entries (in their order) to just before another entry, or to the end (null) */
    moveEntries(id: number, entryIds: number[], beforeEntryId: number | null): Promise<void>
    /** pick a picture for the playlist (file dialog); false when cancelled */
    chooseCover(id: number): Promise<boolean>
    clearCover(id: number): Promise<void>
    /** save as .m3u8 (file dialog) */
    exportM3u(id: number): Promise<M3uExportResult | null>
    /** pick playlist files (Spotify data, CSV, M3U, text) and match their songs to the library */
    importFiles(): Promise<ImportPreview | null>
    importCommit(playlists: ImportCommitPlaylist[]): Promise<number[]>
    previewRules(rules: SmartRules): Promise<RulesPreview>
    /** manual playlists that already contain the song */
    containing(trackId: number): Promise<number[]>
    /**
     * Get this song (D219): a song you don't have, at the end of a manual playlist, filled in at once if the
     * library has it; null when there is no such manual playlist
     */
    addMissing(id: number, song: MissingSong): Promise<AddMissingResult | null>
    /**
     * A playlist with every song of a folder, that follows it (D201): a folder of the library, or null to
     * pick one (a folder outside the library becomes a music folder). null: cancelled, or not a folder of the library.
     */
    fromFolder(folder: string | null): Promise<FolderPlaylistResult | null>
    /** the playlist stops following its folder; its songs stay */
    unfollowFolder(id: number): Promise<void>
    onChanged(cb: (list: PlaylistSummary[]) => void): Unsubscribe
  }
  app: {
    version(): Promise<string>
    showInFolder(trackId: number): Promise<void>
    /** search a music store for a song you don't have, in the browser */
    openStore(store: StoreId, query: string): Promise<void>
    /** Settings → Storage */
    storage(): Promise<StorageUsage>
    clearCache(): Promise<ClearCacheResult>
    platform: string
  }
  online: {
    status(): Promise<OnlineStatus>
    onStatus(cb: (s: OnlineStatus) => void): Unsubscribe
  }
  window: {
    setMini(on: boolean): Promise<void>
    isMini(): Promise<boolean>
    onMini(cb: (mini: boolean) => void): Unsubscribe
  }
  /** Edit tags (D175): the one way Resonance changes audio files, and only after the user confirms */
  tags: {
    /** what the files hold now (read in the tags worker), with the size/mtime a write must still match */
    read(trackIds: number[]): Promise<TagFileInfo[]>
    /** write confirmed changes; written files are scanned again */
    write(items: TagWriteItem[]): Promise<TagWriteResult>
  }
  /** Free, legal downloads for playlist placeholders (D186): only what the user confirmed */
  freeDownloads: {
    /** look for these placeholders on the free sources (nothing is downloaded) */
    search(entryIds: number[], again?: boolean): Promise<FreeSearchResult>
    cancelSearch(): Promise<void>
    /** download what the user confirmed (keys from the latest search) */
    start(picks: FreeDownloadPick[]): Promise<FreeDownloadsStatus>
    cancel(): Promise<void>
    status(): Promise<FreeDownloadsStatus>
    onStatus(cb: (s: FreeDownloadsStatus) => void): Unsubscribe
    /** a candidate's page on its source, or its licence, in the browser */
    openPage(key: string, what: 'source' | 'license'): Promise<void>
    /** pick the download folder (a folder dialog); null when cancelled */
    chooseFolder(): Promise<string | null>
    /** back to "Resonance Downloads" in the Music folder */
    resetFolder(): Promise<string>
    openFolder(): Promise<void>
  }
  /** Listen online (D196, D204): YouTube Music's or Spotify's own site in a locked-down <webview> */
  listen: {
    /** each service's home page; null when listening online isn't available */
    homes(): Promise<ListenHomes | null>
    /** the page the view shows, in the browser (the services' pages only) */
    openInBrowser(url: string): Promise<void>
    /** the view's cookies, sign-in and cache */
    clearData(): Promise<void>
  }
  /** Updates from the app's GitHub releases (D213): installed when the app closes */
  updates: {
    status(): Promise<UpdateStatus>
    onStatus(cb: (s: UpdateStatus) => void): Unsubscribe
    /** Check now (answered from the last check when that was less than 30 s ago) */
    check(): Promise<UpdateStatus>
    /** close the app, install the downloaded update and open the app again */
    restart(): Promise<void>
    /** the release's page on GitHub (the downloaded version's, else this one's), in the browser */
    openNotes(): Promise<void>
  }
}
