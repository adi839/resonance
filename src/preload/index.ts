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
  lyrics: {
    get: (trackId) => invoke('lyrics:get', trackId),
    refetch: (trackId) => invoke('lyrics:refetch', trackId),
    setOffset: (trackId, ms) => invoke('lyrics:setOffset', trackId, ms)
  },
  app: {
    version: () => invoke('app:version'),
    showInFolder: (trackId) => invoke('app:showInFolder', trackId),
    platform: process.platform
  }
}

contextBridge.exposeInMainWorld('resonance', api)
