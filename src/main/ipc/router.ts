import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import type { EventChannel, EventContract, InvokeArgs, InvokeChannel, InvokeResult } from '@shared/ipc/contract'
import type { DeepPartial, Settings } from '@shared/settings'
import type { PlayerSave, PlayerSnapshot } from '@shared/types'
import type { LibraryRepo } from '../db/libraryRepo'
import type { DesktopIntegration } from '../desktop'
import type { PlayerStateService } from '../services/playerState'
import { playerSaveSchema, playerSnapshotSchema } from './schemas'
import type { FolderService } from '../services/folders'
import type { SearchService } from '../services/search'
import type { ScannerController } from '../services/scannerController'
import type { SettingsService } from '../services/settings'
import type { LibraryWatcher } from '../services/watcher'

type Handler<C extends InvokeChannel> = (
  ...args: InvokeArgs<C>
) => InvokeResult<C> | Promise<InvokeResult<C>>

function isTrusted(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? ''
  const dev = process.env.ELECTRON_RENDERER_URL
  return url.startsWith('file://') || (!!dev && url.startsWith(dev))
}

function handle<C extends InvokeChannel>(channel: C, schema: z.ZodType<unknown[]>, fn: Handler<C>): void {
  ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
    if (!isTrusted(event)) throw new Error(`Untrusted IPC sender for ${channel}`)
    const args = schema.parse(raw) as InvokeArgs<C>
    return fn(...args)
  })
}

export function broadcast<C extends EventChannel>(channel: C, payload: EventContract[C]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

export interface IpcDeps {
  repo: LibraryRepo
  folders: FolderService
  search: SearchService
  settings: SettingsService
  scanner: ScannerController
  watcher: LibraryWatcher
  playerState: PlayerStateService
  desktop: DesktopIntegration
}

const none = z.tuple([])
const int = z.number().int()

export function registerIpc({ repo, folders, search, settings, scanner, watcher, playerState, desktop }: IpcDeps): void {
  const resync = async (): Promise<void> => {
    await watcher.sync(folders.enabled().map((f) => f.path))
  }

  handle('library:getTracks', z.tuple([int.min(0), int.min(1).max(20000)]), (cursor, limit) =>
    repo.getTracks(cursor, limit)
  )
  handle('library:getAlbums', none, () => repo.getAlbums())
  handle('library:getArtists', none, () => repo.getArtists())
  handle('library:getGenres', none, () => repo.getGenres())
  handle('library:getScanStatus', none, () => scanner.getStatus())
  handle('library:rescan', z.tuple([z.boolean()]), (full) => scanner.scan(full))
  handle('search:query', z.tuple([z.string().max(200)]), (q) => search.query(q))

  handle('folders:list', none, () => repo.getFolders())
  handle('folders:add', none, async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose a music folder',
      properties: ['openDirectory', 'multiSelections']
    })
    if (!result.canceled && result.filePaths.length) {
      let added = false
      for (const p of result.filePaths) added = folders.add(p) || added
      if (added) {
        scanner.scan(false)
        await resync()
      }
    }
    return repo.getFolders()
  })
  handle('folders:remove', z.tuple([int]), async (id) => {
    folders.remove(id)
    scanner.reindex()
    await resync()
    broadcast('library:changed', { added: [], updated: [], removed: [] })
    return repo.getFolders()
  })

  handle('settings:get', none, () => settings.get())
  handle('settings:set', z.tuple([z.record(z.string(), z.unknown())]), (patch) =>
    settings.set(patch as DeepPartial<Settings>)
  )

  handle('player:loadState', none, () => playerState.load())
  handle('player:saveState', z.tuple([playerSaveSchema]), (state) => playerState.save(state as PlayerSave))
  handle('player:broadcast', z.tuple([playerSnapshotSchema]), (snap) => desktop.update(snap as PlayerSnapshot))

  handle('app:version', none, () => app.getVersion())
  handle('app:showInFolder', z.tuple([int.min(0)]), (trackId) => {
    const path = repo.trackPath(trackId)
    if (path) shell.showItemInFolder(path)
  })
}
