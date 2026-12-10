/** Background online lookups (M7): covers from MusicBrainz, similar artists and tags from Last.fm. */
export type OnlineJobState = 'off' | 'idle' | 'running' | 'invalidKey'

export interface OnlineStatus {
  covers: {
    state: OnlineJobState
    /** albums looked at in the current run */
    done: number
    total: number
    /** albums that have a cover from the Cover Art Archive */
    found: number
  }
  lastfm: {
    state: OnlineJobState
    done: number
    total: number
    /** library artists with similar artists from Last.fm */
    artists: number
    /** library artists with Last.fm tags */
    tagged: number
  }
}

/** Settings → Storage */
export interface StorageUsage {
  /** cover thumbnails on disk */
  coverBytes: number
  coverImages: number
  /** online answers kept in the database: lookups, lyrics found online, Last.fm data (an estimate) */
  onlineBytes: number
  onlineItems: number
  /** the library database file */
  databaseBytes: number
}

export interface ClearCacheResult {
  freedBytes: number
  removedCovers: number
}
