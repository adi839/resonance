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
    onCommand: (cb) => on('player:command', cb)
  },
  app: {
    version: () => invoke('app:version'),
    platform: process.platform
  }
}

contextBridge.exposeInMainWorld('resonance', api)
