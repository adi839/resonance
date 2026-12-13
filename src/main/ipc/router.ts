import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type { EventChannel, EventContract, InvokeArgs, InvokeChannel, InvokeResult } from '@shared/ipc/contract'
import type { DeepPartial, Settings } from '@shared/settings'
import type { ExportRect, PlayerSave, PlayerSnapshot, PlayEventInput } from '@shared/types'
import type { LibraryRepo } from '../db/libraryRepo'
import type { DesktopIntegration } from '../desktop'
import type { PlayerStateService } from '../services/playerState'
import { exportRectSchema, playEventSchema, playerSaveSchema, playerSnapshotSchema, statsRangeSchema, tagWriteSchema, wrappedPeriodSchema } from './schemas'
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
import type { PlaylistService } from '../services/playlists'
import type { CoverStore } from '../scan/covers'
import type { EnrichmentService } from '../services/enrichment'
import type { StorageService } from '../services/storage'
import type { MiniPlayer } from '../miniPlayer'
import type { TagEditorService } from '../services/tagEditor'
import type { FreeDownloadService } from '../services/freeDownloads'
import type { ListenOnline } from '../listenOnline'
import type { UpdateService } from '../services/updates'
import { releasePage } from '@shared/updates'
import { FREE_MAX_DOWNLOADS, FREE_MAX_SEARCH, type FreeDownloadPick } from '@shared/freeDownloads'
import { TAG_MAX_FILES, type TagWriteItem } from '@shared/tags'
import { ImportFormatError, parsePlaylistFile } from '@shared/core/importParsers'
import {
  MAX_IMPORT_ITEMS,
  MAX_IMPORT_PLAYLISTS,
  MAX_SMART_LIMIT,
  MAX_SMART_RULES,
  SMART_SORTS,
  STORES,
  type ImportCommitPlaylist,
  type ImportedPlaylist,
  type ImportPreview,
  type ImportPreviewPlaylist,
  type M3uExportResult,
  type SmartRules,
  type StoreId
} from '@shared/playlists'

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
  playlists: PlaylistService
  /** covers store in main (pictures the user picks for playlists) */
  covers: CoverStore
  /** bumped on every library change: the worker's match index follows it */
  libraryVersion: () => number
  storage: StorageService
  enrichment: EnrichmentService
  mini: MiniPlayer
  /** Edit tags (D175) */
  tags: TagEditorService
  /** free, legal downloads for placeholders (D186) */
  freeDownloads: FreeDownloadService
  /** Listen online: YouTube Music in a locked-down <webview> (D196) */
  listen: ListenOnline
  /** updates from the app's GitHub releases (D213) */
  updates: UpdateService
  /** placeholders whose song is in the library now point at it (the matcher, in the analytics worker) */
  matchMissing: () => Promise<void>
}

const none = z.tuple([])
const int = z.number().int()

/**
 * Test hooks (scripts/smoke.mjs): when set, exports go to this folder and file pickers return these files,
 * without dialogs.
 */
export const testHooks: { exportDir: string | null; openFiles: string[] | null; pickFolder: string | null; external: string[] } = {
  exportDir: null,
  openFiles: null,
  pickFolder: null,
  /** pages the listening view handed to the browser (tests never open one) */
  external: []
}

/** Files picked in an open dialog (or the test hook's). */
async function pickFiles(title: string, filters: Electron.FileFilter[], multi: boolean): Promise<string[]> {
  if (testHooks.openFiles) return testHooks.openFiles
  const win = appWindow()
  const opts: Electron.OpenDialogOptions = { title, filters, properties: multi ? ['openFile', 'multiSelections'] : ['openFile'] }
  const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
  return res.canceled ? [] : res.filePaths
}

/** Text files from other apps: UTF-8 (with or without BOM) or UTF-16 (Windows Notepad's "Unicode"). */
function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2))
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  return buf.toString('utf8')
}

const MAX_PLAYLIST_FILE = 50 * 1024 * 1024
const MAX_COVER_FILE = 25 * 1024 * 1024

/** "Find in store" searches (D77): fixed addresses, only the query is the user's. */
const STORE_URLS: Record<StoreId, (q: string) => string> = {
  bandcamp: (q) => `https://bandcamp.com/search?q=${q}&item_type=t`,
  qobuz: (q) => `https://www.qobuz.com/us-en/search?q=${q}`,
  sevendigital: (q) => `https://us.7digital.com/search?q=${q}`,
  apple: (q) => `https://music.apple.com/us/search?term=${q}`,
  amazon: (q) => `https://music.amazon.com/search/${q}`
}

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

export function registerIpc(deps: IpcDeps): void {
  const { repo, folders, search, settings, scanner, watcher, playerState, desktop, history, analytics, lyrics, feedback, features, storage, enrichment, mini, tags, freeDownloads, listen, updates } = deps
  registerPlaylistIpc(deps)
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
    deps.playlists.invalidate()
    broadcast('playlists:changed', deps.playlists.list())
    return repo.getFolders()
  })

  handle('settings:get', none, () => settings.get())
  handle('settings:set', z.tuple([z.record(z.string(), z.unknown())]), (patch) => {
    // the download folder becomes a music folder that files are written into: it is set only through its
    // folder dialog (freeDownloads:chooseFolder), never from a patch
    const online = patch.online
    if (online && typeof online === 'object' && !Array.isArray(online) && 'downloadFolder' in online) {
      const { downloadFolder: _ignored, ...rest } = online as Record<string, unknown>
      patch = { ...patch, online: rest }
    }
    return settings.set(patch as DeepPartial<Settings>)
  })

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
  handle('features:loudness', z.tuple([z.array(int.positive()).max(50)]), (ids) => features.loudness(ids))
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

  handle('app:openStore', z.tuple([z.enum(STORES), z.string().trim().min(1).max(300)]), (store, query) => {
    const url = STORE_URLS[store](encodeURIComponent(query))
    // tests never open the browser
    if (process.env.RESONANCE_TEST_HOOKS) testHooks.external.push(url)
    else void shell.openExternal(url)
  })
  handle('app:version', none, () => app.getVersion())
  handle('app:storage', none, () => storage.usage())
  handle('app:clearCache', none, async () => {
    // a scan writes covers while it runs: clearing then could take one it is about to use
    if (scanner.getStatus().running) return { freedBytes: 0, removedCovers: 0 }
    const result = await storage.clear()
    enrichment.reset()
    enrichment.kick()
    return result
  })
  handle('online:status', none, () => enrichment.status())
  handle('window:setMini', z.tuple([z.boolean()]), (on) => mini.set(on))
  handle('window:isMini', none, () => mini.active)
  handle('app:showInFolder', z.tuple([int.min(0)]), (trackId) => {
    const path = repo.trackPath(trackId)
    if (path) shell.showItemInFolder(path)
  })
  // Edit tags (D175): reads and writes happen in the tags worker; a write is only what the user confirmed
  handle('tags:read', z.tuple([z.array(int.positive()).min(1).max(TAG_MAX_FILES)]), (ids) => tags.read(ids))
  handle('tags:write', z.tuple([tagWriteSchema]), (items) => tags.write(items as TagWriteItem[]))

  // free, legal downloads (D186–D195): addresses never come from here, only placeholder ids and the keys
  // of the latest search
  handle('freeDownloads:search', z.tuple([z.array(int.positive()).min(1).max(FREE_MAX_SEARCH), z.boolean()]), (ids, again) =>
    freeDownloads.search(ids, again)
  )
  handle('freeDownloads:cancelSearch', none, () => freeDownloads.cancelSearch())
  handle(
    'freeDownloads:start',
    z.tuple([z.array(z.object({ entryId: int.positive(), key: z.string().min(1).max(500) })).min(1).max(FREE_MAX_DOWNLOADS)]),
    (picks) => freeDownloads.start(picks as FreeDownloadPick[])
  )
  handle('freeDownloads:cancel', none, () => freeDownloads.cancel())
  handle('freeDownloads:status', none, () => freeDownloads.status())
  handle('freeDownloads:openPage', z.tuple([z.string().min(1).max(500), z.enum(['source', 'license'])]), async (key, what) => {
    const url = freeDownloads.pageOf(key, what)
    if (url) await shell.openExternal(url)
  })
  handle('freeDownloads:chooseFolder', none, async () => {
    let picked: string | null = testHooks.pickFolder
    if (!picked) {
      const win = appWindow()
      const opts: Electron.OpenDialogOptions = {
        title: 'Choose where free downloads are saved',
        defaultPath: freeDownloads.status().folder,
        properties: ['openDirectory', 'createDirectory']
      }
      const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
      picked = res.canceled || !res.filePaths.length ? null : res.filePaths[0]
    }
    if (!picked || !isAbsolute(picked)) return null
    settings.set({ online: { downloadFolder: resolve(picked) } })
    return freeDownloads.status().folder
  })
  handle('freeDownloads:resetFolder', none, () => {
    settings.set({ online: { downloadFolder: '' } })
    return freeDownloads.status().folder
  })
  handle('freeDownloads:openFolder', none, async () => {
    const dir = freeDownloads.status().folder
    if (await stat(dir).then((s) => s.isDirectory(), () => false)) await shell.openPath(dir)
  })

  // Listen online (D196–D199): the renderer only learns the home page; pages leave the view only to the
  // browser, and only YouTube's own
  handle('listen:homes', none, () => listen.homes)
  handle('listen:openInBrowser', z.tuple([z.string().min(1).max(2000)]), (url) => listen.openInBrowser(url))
  handle('listen:clearData', none, () => listen.clearData())
  handle('updates:status', none, () => updates.status())
  handle('updates:check', none, () => updates.check(true))
  handle('updates:restart', none, () => updates.restart())
  handle('updates:openNotes', none, () => {
    const s = updates.status()
    const url = releasePage(s.state === 'ready' || s.state === 'downloading' ? (s.version ?? s.current) : s.current)
    // tests record the page instead of opening a browser
    if (process.env.RESONANCE_TEST_HOOKS) testHooks.external.push(url)
    else void shell.openExternal(url)
  })
}

const ruleSchema = z.object({
  field: z.string().max(40),
  op: z.string().max(20),
  value: z.union([z.string().max(200), z.number(), z.null()]),
  value2: z.number().nullable().optional()
})
const rulesSchema = z.object({
  match: z.enum(['all', 'any']),
  rules: z.array(ruleSchema).max(MAX_SMART_RULES),
  limit: z.number().int().positive().max(MAX_SMART_LIMIT).nullable(),
  sort: z.enum(SMART_SORTS),
  desc: z.boolean()
})
const nullableText = (max: number) => z.string().max(max).nullable()
const importItemSchema = z.object({
  title: z.string().max(500),
  artist: nullableText(500),
  album: nullableText(500),
  durationMs: z.number().int().min(0).max(86_400_000).nullable(),
  isrc: nullableText(20),
  path: nullableText(2000).optional()
})
const importCommitSchema = z
  .array(
    z.object({
      name: z.string().max(200),
      source: z.enum(['spotify', 'csv', 'm3u', 'text', 'youtube']),
      items: z.array(importItemSchema).max(MAX_IMPORT_ITEMS),
      trackIds: z.array(z.number().int().positive().nullable()).max(MAX_IMPORT_ITEMS)
    })
  )
  .max(MAX_IMPORT_PLAYLISTS)

/** Playlists (M7): CRUD, covers, M3U export, imports (parsed here, matched in the analytics worker). */
function registerPlaylistIpc({ playlists, covers, analytics, libraryVersion, folders, scanner, watcher, matchMissing }: IpcDeps): void {
  const id = z.number().int().positive()
  const idList = z.array(id).max(20000)
  handle('playlists:list', none, () => playlists.list())
  handle('playlists:get', z.tuple([id]), (pid) => playlists.get(pid))
  handle(
    'playlists:create',
    z.tuple([
      z.object({
        name: z.string().max(500).optional(),
        description: nullableText(5000).optional(),
        kind: z.enum(['manual', 'smart']).optional(),
        rules: rulesSchema.optional(),
        trackIds: idList.optional()
      })
    ]),
    (input) => playlists.create(input as Parameters<PlaylistService['create']>[0])
  )
  handle(
    'playlists:update',
    z.tuple([id, z.object({ name: z.string().max(500).optional(), description: nullableText(5000).optional(), rules: rulesSchema.optional() })]),
    (pid, patch) => playlists.update(pid, patch as Parameters<PlaylistService['update']>[1])
  )
  handle('playlists:delete', z.tuple([id]), (pid) => playlists.remove(pid))
  handle('playlists:addTracks', z.tuple([id, idList]), (pid, ids) => playlists.addTracks(pid, ids))
  handle('playlists:removeEntries', z.tuple([id, idList]), (pid, ids) => playlists.removeEntries(pid, ids))
  handle('playlists:moveEntries', z.tuple([id, idList, id.nullable()]), (pid, ids, before) => playlists.moveEntries(pid, ids, before))
  // Playlist from a folder (D201): a folder of the library (the Folders tab), or one picked in a dialog
  handle('playlists:fromFolder', z.tuple([z.string().min(1).max(4000).nullable()]), async (given) => {
    let folder: string | null = given
    if (folder == null) {
      folder = testHooks.pickFolder
      if (!folder) {
        const win = appWindow()
        const opts: Electron.OpenDialogOptions = { title: 'Choose a folder for the playlist', properties: ['openDirectory'] }
        const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
        folder = res.canceled || !res.filePaths.length ? null : res.filePaths[0]
      }
    } else if (!isAbsolute(folder) || !folders.covers(folder)) {
      // a path from the page itself: only a folder whose songs are already in the library
      return null
    }
    if (!folder || !isAbsolute(folder)) return null
    folder = resolve(folder)
    if (!(await stat(folder).then((s) => s.isDirectory(), () => false))) return null
    let scanning = false
    if (!folders.covers(folder)) {
      // picked outside the library: it becomes a music folder, like Add folder; its songs join the playlist
      // as the scan finds them
      if (!folders.add(folder)) return null
      scanner.scan(false)
      await watcher.sync(folders.enabled().map((f) => f.path))
      scanning = true
    }
    return { ...playlists.fromFolder(folder), scanning }
  })
  handle('playlists:unfollowFolder', z.tuple([id]), (pid) => playlists.unfollowFolder(pid))
  handle('playlists:previewRules', z.tuple([rulesSchema]), (rules) => playlists.preview(rules as SmartRules))
  handle('playlists:containing', z.tuple([id]), (trackId) => playlists.containing(trackId))

  handle('playlists:chooseCover', z.tuple([id]), async (pid) => {
    const [file] = await pickFiles('Choose a picture', [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] }], false)
    if (!file) return false
    const info = await stat(file)
    if (info.size > MAX_COVER_FILE) throw new Error('That picture is too large (25 MB at most).')
    const hash = await covers.storeImage(await readFile(file), 'custom')
    if (!hash) throw new Error('That picture could not be read.')
    playlists.setCover(pid, hash)
    return true
  })
  handle('playlists:clearCover', z.tuple([id]), (pid) => playlists.setCover(pid, null))

  handle('playlists:exportM3u', z.tuple([id]), async (pid): Promise<M3uExportResult | null> => {
    const out = playlists.toM3u(pid)
    if (!out) return null
    const name = (out.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim().slice(0, 120) || 'Playlist') + '.m3u8'
    let target: string | null
    if (testHooks.exportDir) target = join(testHooks.exportDir, name)
    else {
      const win = appWindow()
      const opts: Electron.SaveDialogOptions = {
        title: 'Export playlist',
        defaultPath: join(app.getPath('music'), name),
        filters: [{ name: 'M3U playlist', extensions: ['m3u8', 'm3u'] }]
      }
      const res = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts))
      target = res.canceled || !res.filePath ? null : res.filePath
    }
    if (!target) return null
    await writeFile(target, '\ufeff' + out.text, 'utf8')
    return { path: target, written: out.written, skipped: out.skipped }
  })

  handle('playlists:importFiles', none, async (): Promise<ImportPreview | null> => {
    const files = await pickFiles(
      'Import playlists',
      [
        { name: 'Playlists (Spotify data, CSV, M3U, text)', extensions: ['json', 'csv', 'tsv', 'm3u', 'm3u8', 'txt'] },
        { name: 'All files', extensions: ['*'] }
      ],
      true
    )
    if (!files.length) return null
    const parsed: ImportedPlaylist[] = []
    const errors: ImportPreview['errors'] = []
    for (const file of files.slice(0, 50)) {
      const name = basename(file)
      try {
        const info = await stat(file)
        if (info.size > MAX_PLAYLIST_FILE) throw new ImportFormatError('This file is too large to be a playlist.')
        for (const p of parsePlaylistFile(name, decodeText(await readFile(file)))) {
          // M3U paths are relative to the playlist file
          if (p.source === 'm3u') p.items = p.items.map((it) => (it.path && !isAbsolute(it.path) ? { ...it, path: resolve(dirname(file), it.path) } : it))
          parsed.push(p)
        }
      } catch (e) {
        errors.push({ name, message: e instanceof ImportFormatError ? e.message : 'This file could not be read.' })
      }
    }
    // matched in the worker, a slice at a time so stats and recommendations keep answering meanwhile
    const out: ImportPreviewPlaylist[] = []
    for (const p of parsed.slice(0, MAX_IMPORT_PLAYLISTS)) {
      const matches: ImportPreviewPlaylist['matches'] = []
      for (let i = 0; i < p.items.length; i += 1500) {
        const [res] = await analytics.call('matchImport', [{ ...p, items: p.items.slice(i, i + 1500) }], libraryVersion())
        matches.push(...res.matches)
      }
      out.push({ ...p, matches })
    }
    return { playlists: out, errors }
  })
  handle('playlists:importCommit', z.tuple([importCommitSchema]), (list) => playlists.importPlaylists(list as ImportCommitPlaylist[]))
  const words = z.string().trim().min(1).max(200)
  handle(
    'playlists:addMissing',
    z.tuple([id, z.object({ title: words, artist: words, album: z.string().trim().max(200).nullable() })]),
    async (pid, song) => {
      const r = playlists.addMissing(pid, song)
      if (!r) return null
      // a song the library already has fills its place at once (the import matcher, D76)
      if (r.added) await matchMissing()
      return { ...r, trackId: playlists.entryTrack(r.entryId) }
    }
  )
}
