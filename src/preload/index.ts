import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  EventChannel,
  EventContract,
  InvokeArgs,
  InvokeChannel,
  InvokeResult,
  ResonanceApi,
  Unsubscribe
} from '@shared/ipc/contract'

function invoke<C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>): Promise<InvokeResult<C>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<InvokeResult<C>>
}

function on<C extends EventChannel>(channel: C, cb: (payload: EventContract[C]) => void): Unsubscribe {
  const listener = (_e: IpcRendererEvent, payload: EventContract[C]): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: ResonanceApi = {
  library: {
    getTracks: (cursor, limit) => invoke('library:getTracks', cursor, limit),
    getAlbums: () => invoke('library:getAlbums'),
    getArtists: () => invoke('library:getArtists'),
    getGenres: () => invoke('library:getGenres'),
    getScanStatus: () => invoke('library:getScanStatus'),
    rescan: (full = false) => invoke('library:rescan', full),
    onScanProgress: (cb) => on('library:scanProgress', cb),
    onChanged: (cb) => on('library:changed', cb)
  },
  search: {
    query: (q) => invoke('search:query', q)
  },
  folders: {
    list: () => invoke('folders:list'),
    add: () => invoke('folders:add'),
    remove: (id) => invoke('folders:remove', id)
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
    onChanged: (cb) => on('settings:changed', cb)
  },
  player: {
    loadState: () => invoke('player:loadState'),
    saveState: (state) => invoke('player:saveState', state),
    broadcast: (snapshot) => invoke('player:broadcast', snapshot),
    onCommand: (cb) => on('player:command', cb),
    onFlush: (cb) => on('player:flush', () => cb())
  },
  history: {
    log: (e) => invoke('history:log', e),
    recent: (limit) => invoke('history:recent', limit),
    clear: () => invoke('history:clear'),
    onChanged: (cb) => on('history:changed', () => cb())
  },
  stats: {
    overview: (range) => invoke('stats:overview', range),
    periods: () => invoke('stats:periods'),
    wrapped: (period) => invoke('stats:wrapped', period),
    exportImage: (rect, name) => invoke('stats:exportImage', rect, name)
  },
  feedback: {
    state: () => invoke('feedback:state'),
    setLiked: (trackId, liked) => invoke('feedback:setLiked', trackId, liked),
    setHidden: (trackId, hidden) => invoke('feedback:setHidden', trackId, hidden),
    setArtistBlocked: (artistId, blocked) => invoke('feedback:setArtistBlocked', artistId, blocked),
    onChanged: (cb) => on('feedback:changed', cb)
  },
  recs: {
    home: () => invoke('recs:home'),
    mix: (key) => invoke('recs:mix', key),
    radio: (seed, opts) => invoke('recs:radio', seed, opts),
    smartShuffle: (input) => invoke('recs:smartShuffle', input),
    similar: (trackId, limit) => invoke('recs:similar', trackId, limit)
  },
  features: {
    status: () => invoke('features:status'),
    onProgress: (cb) => on('features:progress', cb),
    loudness: (ids) => invoke('features:loudness', ids)
  },
  lyrics: {
    get: (trackId) => invoke('lyrics:get', trackId),
    refetch: (trackId) => invoke('lyrics:refetch', trackId),
    setOffset: (trackId, ms) => invoke('lyrics:setOffset', trackId, ms)
  },
  playlists: {
    list: () => invoke('playlists:list'),
    get: (id) => invoke('playlists:get', id),
    create: (input) => invoke('playlists:create', input),
    update: (id, patch) => invoke('playlists:update', id, patch),
    delete: (id) => invoke('playlists:delete', id),
    addTracks: (id, trackIds) => invoke('playlists:addTracks', id, trackIds),
    removeEntries: (id, entryIds) => invoke('playlists:removeEntries', id, entryIds),
    moveEntries: (id, entryIds, beforeEntryId) => invoke('playlists:moveEntries', id, entryIds, beforeEntryId),
    chooseCover: (id) => invoke('playlists:chooseCover', id),
    clearCover: (id) => invoke('playlists:clearCover', id),
    exportM3u: (id) => invoke('playlists:exportM3u', id),
    importFiles: () => invoke('playlists:importFiles'),
    importCommit: (playlists) => invoke('playlists:importCommit', playlists),
    previewRules: (rules) => invoke('playlists:previewRules', rules),
    containing: (trackId) => invoke('playlists:containing', trackId),
    fromFolder: (folder) => invoke('playlists:fromFolder', folder),
    unfollowFolder: (id) => invoke('playlists:unfollowFolder', id),
    addMissing: (id, song) => invoke('playlists:addMissing', id, song),
    onChanged: (cb) => on('playlists:changed', cb)
  },
  app: {
    version: () => invoke('app:version'),
    showInFolder: (trackId) => invoke('app:showInFolder', trackId),
    openStore: (store, query) => invoke('app:openStore', store, query),
    storage: () => invoke('app:storage'),
    clearCache: () => invoke('app:clearCache'),
    platform: process.platform
  },
  online: {
    status: () => invoke('online:status'),
    onStatus: (cb) => on('online:status', cb)
  },
  window: {
    setMini: (on) => invoke('window:setMini', on),
    isMini: () => invoke('window:isMini'),
    onMini: (cb) => on('window:mini', cb)
  },
  tags: {
    read: (trackIds) => invoke('tags:read', trackIds),
    write: (items) => invoke('tags:write', items)
  },
  freeDownloads: {
    search: (entryIds, again = false) => invoke('freeDownloads:search', entryIds, again),
    cancelSearch: () => invoke('freeDownloads:cancelSearch'),
    start: (picks) => invoke('freeDownloads:start', picks),
    cancel: () => invoke('freeDownloads:cancel'),
    status: () => invoke('freeDownloads:status'),
    onStatus: (cb) => on('freeDownloads:status', cb),
    openPage: (key, what) => invoke('freeDownloads:openPage', key, what),
    chooseFolder: () => invoke('freeDownloads:chooseFolder'),
    resetFolder: () => invoke('freeDownloads:resetFolder'),
    openFolder: () => invoke('freeDownloads:openFolder')
  },
  listen: {
    homes: () => invoke('listen:homes'),
    openInBrowser: (url) => invoke('listen:openInBrowser', url),
    clearData: () => invoke('listen:clearData')
  },
  updates: {
    status: () => invoke('updates:status'),
    onStatus: (cb) => on('updates:status', cb),
    check: () => invoke('updates:check'),
    restart: () => invoke('updates:restart'),
    openNotes: () => invoke('updates:openNotes')
  }
}

contextBridge.exposeInMainWorld('resonance', api)
