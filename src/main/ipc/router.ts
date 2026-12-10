import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { EventChannel, EventContract, InvokeArgs, InvokeChannel, InvokeResult } from '@shared/ipc/contract'
import type { DeepPartial, Settings } from '@shared/settings'
import type { ExportRect, PlayerSave, PlayerSnapshot, PlayEventInput } from '@shared/types'
import type { LibraryRepo } from '../db/libraryRepo'
import type { DesktopIntegration } from '../desktop'
import type { PlayerStateService } from '../services/playerState'
import { exportRectSchema, playEventSchema, playerSaveSchema, playerSnapshotSchema, statsRangeSchema, wrappedPeriodSchema } from './schemas'
import type { AnalyticsClient } from '../services/analytics'
import type { HistoryService } from '../services/history'
import type { FeedbackService } from '../services/feedback'
import type { FeatureService } from '../services/features'
import type { LyricsService } from '../services/lyrics'
import type { FolderService } from '../services/folders'
import type { SearchService } from '../services/search'
import type { ScannerController } from '../services/scannerController'
import type { SettingsService } from '../services/settings'
import type { LibraryWatcher } from '../services/watcher'

type Handler<C extends InvokeChannel> = (
  ...args: InvokeArgs<C>
) => InvokeResult<C> | Promise<InvokeResult<C>>

/** webContents of helper windows (the hidden analysis window): no app API, no broadcasts */
const internal = new Set<number>()
export function markInternal(win: BrowserWindow): void {
  const id = win.webContents.id
  internal.add(id)
  win.once('closed', () => internal.delete(id))
}

/** The window dialogs and captures belong to (never a hidden helper window). */
function appWindow(): BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !internal.has(focused.webContents.id)) return focused
  return BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !internal.has(w.webContents.id))
}

function isTrusted(event: IpcMainInvokeEvent): boolean {
  if (internal.has(event.sender.id)) return false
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
    if (!win.isDestroyed() && !internal.has(win.webContents.id)) win.webContents.send(channel, payload)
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
  history: HistoryService
  analytics: AnalyticsClient
  lyrics: LyricsService
  feedback: FeedbackService
  features: FeatureService
}

const none = z.tuple([])
const int = z.number().int()

/** Test hook (scripts/smoke.mjs): when set, image exports go to this folder without a save dialog. */
export const testHooks: { exportDir: string | null } = { exportDir: null }

/** A safe file name from a suggested title ("Your 2026 · Wrapped" → "Your 2026 - Wrapped"). */
function fileName(s: string): string {
  const clean = s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+·\s+/g, ' - ').trim().slice(0, 120)
  return (clean || 'Resonance') + '.png'
}

async function exportImage(rect: ExportRect, suggestedName: string): Promise<string | null> {
  const win = appWindow()
  if (!win) return null
  const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
  const image = await win.webContents.capturePage(r)
  if (image.isEmpty()) return null
  let target: string | null
  if (testHooks.exportDir) target = join(testHooks.exportDir, fileName(suggestedName))
  else {
    const res = await dialog.showSaveDialog(win, {
      title: 'Save image',
      defaultPath: join(app.getPath('pictures'), fileName(suggestedName)),
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    })
    target = res.canceled || !res.filePath ? null : res.filePath
  }
  if (!target) return null
  await writeFile(target, image.toPNG())
  return target
}

export function registerIpc({ repo, folders, search, settings, scanner, watcher, playerState, desktop, history, analytics, lyrics, feedback, features }: IpcDeps): void {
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
    const win = appWindow()
    const opts = {
      title: 'Choose a music folder',
      properties: ['openDirectory', 'multiSelections'] as Array<'openDirectory' | 'multiSelections'>
    }
    const result = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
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

  handle('history:log', z.tuple([playEventSchema]), (e) => {
    if (history.log(e as PlayEventInput)) broadcast('history:changed', null)
  })
  handle('history:recent', z.tuple([int.min(1).max(200)]), (limit) => history.recent(limit))
  handle('history:clear', none, () => {
    history.clear()
    broadcast('history:changed', null)
  })
  handle('stats:overview', z.tuple([statsRangeSchema]), (range) => analytics.call('overview', range))
  handle('stats:periods', none, () => analytics.call('periods'))
  handle('stats:wrapped', z.tuple([wrappedPeriodSchema]), (p) => analytics.call('wrapped', p))
  handle('stats:exportImage', z.tuple([exportRectSchema, z.string().max(200)]), (rect, name) => exportImage(rect, name))
  handle('feedback:state', none, () => feedback.state())
  handle('feedback:setLiked', z.tuple([int.positive(), z.boolean()]), (id, liked) => feedback.setLiked(id, liked))
  handle('feedback:setHidden', z.tuple([int.positive(), z.boolean()]), (id, hidden) => feedback.setHidden(id, hidden))
  handle('feedback:setArtistBlocked', z.tuple([int.positive(), z.boolean()]), (id, blocked) => feedback.setArtistBlocked(id, blocked))
  handle('features:status', none, () => features.status())
  const ids = z.array(int.positive()).max(20000)
  const seedSchema = z.union([
    z.object({ type: z.enum(['track', 'artist', 'album']), id: int.positive() }),
    z.object({ type: z.literal('tracks'), ids: z.array(int.positive()).min(1).max(50) })
  ])
  handle('recs:home', none, () => analytics.call('recsHome', Date.now()))
  handle('recs:mix', z.tuple([z.string().regex(/^[a-z0-9-]{1,32}$/)]), (key) => analytics.call('recsMix', key, Date.now()))
  handle('recs:radio', z.tuple([seedSchema, z.object({ count: int.min(1).max(100), exclude: ids })]), (seed, opts) => analytics.call('recsRadio', seed, opts))
  handle('recs:smartShuffle', z.tuple([z.object({ trackIds: ids, exclude: ids, count: int.min(1).max(100) })]), (input) => analytics.call('recsSmartShuffle', input))
  handle('recs:similar', z.tuple([int.positive(), int.min(1).max(100)]), (id, limit) => analytics.call('recsSimilar', id, limit))

  handle('lyrics:get', z.tuple([int.positive()]), (id) => lyrics.get(id))
  handle('lyrics:refetch', z.tuple([int.positive()]), (id) => lyrics.refetch(id))
  handle('lyrics:setOffset', z.tuple([int.positive(), int.min(-60_000).max(60_000)]), (id, ms) => lyrics.setOffset(id, ms))

  handle('app:version', none, () => app.getVersion())
  handle('app:showInFolder', z.tuple([int.min(0)]), (trackId) => {
    const path = repo.trackPath(trackId)
    if (path) shell.showItemInFolder(path)
  })
}
