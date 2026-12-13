import type { DB } from '../db/connection'
import type {
  FolderPlaylistResult,
  ImportCommitPlaylist,
  ImportItem,
  ImportSource,
  MissingSong,
  PlaylistCreate,
  PlaylistDetail,
  PlaylistEntry,
  PlaylistKind,
  PlaylistPatch,
  PlaylistSummary,
  SmartRules
} from '@shared/playlists'
import { DEFAULT_SMART_RULES, MAX_IMPORT_ITEMS } from '@shared/playlists'
import { normalize } from '@shared/core/normalize'
import { compileRules, sanitizeRules } from './smartRules'

/**
 * Playlists (M7, brief §G; DECISIONS D159–D163). Manual playlists are ordered entries that remember what
 * each song was, so a song that isn't in the library (imported, or its file went away) keeps its place as
 * a placeholder. Smart playlists are rules, evaluated when asked (cached for a minute for the sidebar).
 */

export interface CreatePlaylistInput extends PlaylistCreate {
  source?: ImportSource | null
}

interface PlaylistRow {
  id: number
  name: string
  description: string | null
  kind: PlaylistKind
  rules_json: string | null
  custom_cover_hash: string | null
  source: ImportSource | null
  folder_path: string | null
  created_at: number
  updated_at: number
}

/** "C:\Music\Road" → "C:\Music\Road\" (the separator the path itself uses). */
function folderPrefix(folder: string): string {
  if (/[\\/]$/.test(folder)) return folder
  return folder + (folder.includes('\\') ? '\\' : '/')
}

/** The folder's own name, for the playlist ("C:\Music\Road Trip" → "Road Trip"; a drive: "D:"). */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? folder
}

/** Same folder, whatever the case or a trailing separator (Windows paths). */
export function sameFolder(a: string, b: string): boolean {
  const n = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
  return n(a) === n(b)
}

/** Files in a folder's order: "2 Song" before "10 Song". */
const byPath = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const SMART_TTL_MS = 60_000
export const MAX_PLAYLIST_ENTRIES = 10_000
const MAX_NAME = 200
const MAX_DESCRIPTION = 1000

export class PlaylistService {
  private readonly q
  private smartCache = new Map<number, { key: string; at: number; ids: number[] }>()

  constructor(
    private db: DB,
    private opts: { now?: () => number; onChange?: () => void } = {}
  ) {
    this.q = {
      all: db.prepare<[], PlaylistRow>('SELECT * FROM playlists ORDER BY name COLLATE NOCASE, id'),
      one: db.prepare<[number], PlaylistRow>('SELECT * FROM playlists WHERE id = ?'),
      names: db.prepare<[], { name: string }>('SELECT name FROM playlists'),
      manualStats: db.prepare<[], { id: number; tracks: number; missing: number; ms: number }>(
        `SELECT e.playlist_id AS id,
           SUM(CASE WHEN t.missing = 0 THEN 1 ELSE 0 END) AS tracks,
           SUM(CASE WHEN t.id IS NULL OR t.missing = 1 THEN 1 ELSE 0 END) AS missing,
           COALESCE(SUM(CASE WHEN t.missing = 0 THEN t.duration_ms END), 0) AS ms
         FROM playlist_entries e LEFT JOIN tracks t ON t.id = e.track_id GROUP BY e.playlist_id`
      ),
      oneStats: db.prepare<[number], { tracks: number; missing: number; ms: number }>(
        `SELECT COALESCE(SUM(CASE WHEN t.missing = 0 THEN 1 ELSE 0 END), 0) AS tracks,
           COALESCE(SUM(CASE WHEN t.id IS NULL OR t.missing = 1 THEN 1 ELSE 0 END), 0) AS missing,
           COALESCE(SUM(CASE WHEN t.missing = 0 THEN t.duration_ms END), 0) AS ms
         FROM playlist_entries e LEFT JOIN tracks t ON t.id = e.track_id WHERE e.playlist_id = ?`
      ),
      manualCovers: db.prepare<[number], { id: number; cover: number }>(
        `SELECT t.id AS id, COALESCE(t.cover_id, al.cover_id) AS cover FROM playlist_entries e JOIN tracks t ON t.id = e.track_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE e.playlist_id = ? AND t.missing = 0 AND COALESCE(t.cover_id, al.cover_id) IS NOT NULL ORDER BY e.pos, e.id LIMIT 300`
      ),
      idsCovers: db.prepare<[string], { id: number; cover: number }>(
        `SELECT t.id AS id, COALESCE(t.cover_id, al.cover_id) AS cover FROM json_each(?) j JOIN tracks t ON t.id = j.value
         LEFT JOIN albums al ON al.id = t.album_id WHERE COALESCE(t.cover_id, al.cover_id) IS NOT NULL ORDER BY j.key LIMIT 300`
      ),
      idsDuration: db.prepare<[string], { ms: number }>('SELECT COALESCE(SUM(t.duration_ms), 0) AS ms FROM json_each(?) j JOIN tracks t ON t.id = j.value'),
      entries: db.prepare<[number], PlaylistEntry>(
        `SELECT e.id AS id, CASE WHEN t.missing = 0 THEN t.id END AS trackId,
           COALESCE(t.title, e.title) AS title, COALESCE(t.artist_display, e.artist) AS artist,
           COALESCE(al.title, e.album) AS album, COALESCE(t.duration_ms, e.duration_ms) AS durationMs, e.added_at AS addedAt
         FROM playlist_entries e LEFT JOIN tracks t ON t.id = e.track_id LEFT JOIN albums al ON al.id = t.album_id
         WHERE e.playlist_id = ? ORDER BY e.pos, e.id`
      ),
      idsEntries: db.prepare<[string], PlaylistEntry>(
        `SELECT t.id AS id, t.id AS trackId, t.title AS title, t.artist_display AS artist, al.title AS album,
           t.duration_ms AS durationMs, t.added_at AS addedAt
         FROM json_each(?) j JOIN tracks t ON t.id = j.value LEFT JOIN albums al ON al.id = t.album_id ORDER BY j.key`
      ),
      insert: db.prepare<[string, string | null, PlaylistKind, string | null, string | null, number, number]>(
        'INSERT INTO playlists (name, description, kind, rules_json, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ),
      touch: db.prepare<[number, number]>('UPDATE playlists SET updated_at = ? WHERE id = ?'),
      rename: db.prepare<[string, number, number]>('UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?'),
      describe: db.prepare<[string | null, number, number]>('UPDATE playlists SET description = ?, updated_at = ? WHERE id = ?'),
      setRules: db.prepare<[string, number, number]>("UPDATE playlists SET rules_json = ?, updated_at = ? WHERE id = ? AND kind = 'smart'"),
      setCover: db.prepare<[string | null, number, number]>('UPDATE playlists SET custom_cover_hash = ?, updated_at = ? WHERE id = ?'),
      delete: db.prepare<[number]>('DELETE FROM playlists WHERE id = ?'),
      entryIds: db.prepare<[number], { id: number; pos: number }>('SELECT id, pos FROM playlist_entries WHERE playlist_id = ? ORDER BY pos, id'),
      memberTracks: db.prepare<[number], { id: number }>('SELECT track_id AS id FROM playlist_entries WHERE playlist_id = ? AND track_id IS NOT NULL'),
      placeholders: db.prepare<[string], { id: number; title: string; artist: string | null; album: string | null; ms: number | null; isrc: string | null }>(
        'SELECT id, title, artist, album, duration_ms AS ms, isrc FROM playlist_entries WHERE track_id IS NULL AND id IN (SELECT value FROM json_each(?))'
      ),
      maxPos: db.prepare<[number], { pos: number | null; n: number }>('SELECT MAX(pos) AS pos, COUNT(*) AS n FROM playlist_entries WHERE playlist_id = ?'),
      addTrack: db.prepare<[number, number, number, number]>(
        `INSERT INTO playlist_entries (playlist_id, pos, track_id, title, artist, album, duration_ms, isrc, added_at)
         SELECT ?, ?, t.id, t.title, t.artist_display, al.title, t.duration_ms, t.isrc, ?
         FROM tracks t LEFT JOIN albums al ON al.id = t.album_id WHERE t.id = ? AND t.missing = 0`
      ),
      addPlaceholder: db.prepare<[number, number, string, string | null, string | null, number | null, string | null, number]>(
        `INSERT INTO playlist_entries (playlist_id, pos, track_id, title, artist, album, duration_ms, isrc, added_at)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`
      ),
      removeEntry: db.prepare<[number, number]>('DELETE FROM playlist_entries WHERE playlist_id = ? AND id = ?'),
      entryTrack: db.prepare<[number], { t: number | null }>(
        'SELECT e.track_id AS t FROM playlist_entries e JOIN tracks t ON t.id = e.track_id WHERE e.id = ? AND t.missing = 0'
      ),
      setPos: db.prepare<[number, number]>('UPDATE playlist_entries SET pos = ? WHERE id = ?'),
      fill: db.prepare<[{ t: number; e: number }]>(
        'UPDATE playlist_entries SET track_id = @t WHERE id = @e AND track_id IS NULL AND EXISTS (SELECT 1 FROM tracks WHERE id = @t AND missing = 0)'
      ),
      fillOwners: db.prepare<[string], { id: number }>('SELECT DISTINCT playlist_id AS id FROM playlist_entries WHERE id IN (SELECT value FROM json_each(?))'),
      tracksIn: db.prepare<[number], { id: number }>(
        "SELECT DISTINCT e.playlist_id AS id FROM playlist_entries e JOIN playlists p ON p.id = e.playlist_id WHERE e.track_id = ? AND p.kind = 'manual'"
      ),
      exportRows: db.prepare<[number], { path: string | null; title: string; artist: string | null; ms: number | null }>(
        `SELECT CASE WHEN t.missing = 0 THEN t.path END AS path, COALESCE(t.title, e.title) AS title,
           COALESCE(t.artist_display, e.artist) AS artist, COALESCE(t.duration_ms, e.duration_ms) AS ms
         FROM playlist_entries e LEFT JOIN tracks t ON t.id = e.track_id WHERE e.playlist_id = ? ORDER BY e.pos, e.id`
      ),
      exportIds: db.prepare<[string], { path: string; title: string; artist: string; ms: number }>(
        'SELECT t.path AS path, t.title AS title, t.artist_display AS artist, t.duration_ms AS ms FROM json_each(?) j JOIN tracks t ON t.id = j.value ORDER BY j.key'
      ),
      following: db.prepare<[], { id: number; folder: string }>(
        "SELECT id, folder_path AS folder FROM playlists WHERE folder_path IS NOT NULL AND kind = 'manual' ORDER BY id"
      ),
      // songs in a folder or below it; lower() on both sides, so the comparison is SQLite's own either way
      inFolder: db.prepare<[{ prefix: string }], { id: number; path: string }>(
        'SELECT id, path FROM tracks WHERE missing = 0 AND substr(lower(path), 1, length(@prefix)) = lower(@prefix)'
      ),
      seen: db.prepare<[number], { id: number }>('SELECT track_id AS id FROM playlist_folder_seen WHERE playlist_id = ?'),
      markSeen: db.prepare<[number, number]>('INSERT OR IGNORE INTO playlist_folder_seen (playlist_id, track_id) VALUES (?, ?)'),
      setFolder: db.prepare<[string | null, number, number]>('UPDATE playlists SET folder_path = ?, updated_at = ? WHERE id = ?'),
      forgetSeen: db.prepare<[number]>('DELETE FROM playlist_folder_seen WHERE playlist_id = ?')
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  private changed(): void {
    this.opts.onChange?.()
  }

  /** The library changed: smart playlists must be evaluated again. */
  invalidate(): void {
    this.smartCache.clear()
  }

  private rulesOf(row: PlaylistRow): SmartRules {
    if (!row.rules_json) return DEFAULT_SMART_RULES
    try {
      return sanitizeRules(JSON.parse(row.rules_json))
    } catch {
      return DEFAULT_SMART_RULES
    }
  }

  /** Song ids matching smart rules, in the playlist's order. */
  evaluate(rules: SmartRules): number[] {
    const { sql, params } = compileRules(rules, this.now())
    return (this.db.prepare(sql).all(...params) as { id: number }[]).map((r) => r.id)
  }

  private smartIds(row: PlaylistRow, fresh: boolean): number[] {
    const key = `${row.updated_at}:${row.rules_json ?? ''}`
    const cached = this.smartCache.get(row.id)
    const now = this.now()
    if (!fresh && cached && cached.key === key && now - cached.at < SMART_TTL_MS) return cached.ids
    const ids = this.evaluate(this.rulesOf(row))
    this.smartCache.set(row.id, { key, at: now, ids })
    return ids
  }

  /** Up to four songs with different covers, for the 2×2 collage. */
  private collage(rows: { id: number; cover: number }[]): number[] {
    const seen = new Set<number>()
    const out: number[] = []
    for (const r of rows) {
      if (seen.has(r.cover)) continue
      seen.add(r.cover)
      out.push(r.id)
      if (out.length === 4) break
    }
    return out
  }

  private summary(row: PlaylistRow, stats: { tracks: number; missing: number; ms: number } | undefined, fresh = false): PlaylistSummary {
    const base = {
      id: row.id,
      name: row.name,
      description: row.description,
      kind: row.kind,
      coverHash: row.custom_cover_hash,
      source: row.source,
      folder: row.folder_path,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
    if (row.kind === 'smart') {
      const ids = this.smartIds(row, fresh)
      const json = JSON.stringify(ids)
      return {
        ...base,
        trackCount: ids.length,
        missingCount: 0,
        durationMs: this.q.idsDuration.get(json)?.ms ?? 0,
        coverTrackIds: this.collage(this.q.idsCovers.all(JSON.stringify(ids.slice(0, 300))))
      }
    }
    return {
      ...base,
      trackCount: stats?.tracks ?? 0,
      missingCount: stats?.missing ?? 0,
      durationMs: stats?.ms ?? 0,
      coverTrackIds: this.collage(this.q.manualCovers.all(row.id))
    }
  }

  list(): PlaylistSummary[] {
    const stats = new Map(this.q.manualStats.all().map((s) => [s.id, s]))
    return this.q.all.all().map((row) => this.summary(row, stats.get(row.id)))
  }

  get(id: number): PlaylistDetail | null {
    const row = this.q.one.get(id)
    if (!row) return null
    if (row.kind === 'smart') {
      const summary = this.summary(row, undefined, true)
      const ids = this.smartIds(row, false)
      return { ...summary, rules: this.rulesOf(row), entries: this.q.idsEntries.all(JSON.stringify(ids)) }
    }
    const entries = this.q.entries.all(id)
    const stats = { tracks: 0, missing: 0, ms: 0 }
    for (const e of entries) {
      if (e.trackId != null) {
        stats.tracks++
        stats.ms += e.durationMs ?? 0
      } else stats.missing++
    }
    return { ...this.summary(row, stats), rules: null, entries }
  }

  /** "My playlist #3": the next free default name. */
  private defaultName(kind: PlaylistKind): string {
    const names = new Set(this.q.names.all().map((r) => r.name.toLowerCase()))
    const base = kind === 'smart' ? 'Smart playlist' : 'My playlist'
    for (let n = 1; ; n++) {
      const name = `${base} #${n}`
      if (!names.has(name.toLowerCase())) return name
    }
  }

  create(input: CreatePlaylistInput): PlaylistSummary {
    const kind: PlaylistKind = input.kind === 'smart' ? 'smart' : 'manual'
    const name = (input.name ?? '').trim().slice(0, MAX_NAME) || this.defaultName(kind)
    const description = input.description?.trim().slice(0, MAX_DESCRIPTION) || null
    const rules = kind === 'smart' ? JSON.stringify(sanitizeRules(input.rules ?? DEFAULT_SMART_RULES)) : null
    const now = this.now()
    const id = this.db.transaction(() => {
      const pid = Number(this.q.insert.run(name, description, kind, rules, input.source ?? null, now, now).lastInsertRowid)
      if (kind === 'manual' && input.trackIds?.length) this.insertTracks(pid, input.trackIds, false)
      return pid
    })()
    this.changed()
    return this.summaryOf(id)!
  }

  /** One playlist's summary, freshly counted. */
  summaryOf(id: number): PlaylistSummary | null {
    const row = this.q.one.get(id)
    return row ? this.summary(row, row.kind === 'manual' ? this.q.oneStats.get(id) : undefined, true) : null
  }

  update(id: number, patch: PlaylistPatch): void {
    const row = this.q.one.get(id)
    if (!row) return
    const now = this.now()
    this.db.transaction(() => {
      if (patch.name !== undefined) {
        const name = patch.name.trim().slice(0, MAX_NAME)
        if (name) this.q.rename.run(name, now, id)
      }
      if (patch.description !== undefined) this.q.describe.run(patch.description?.trim().slice(0, MAX_DESCRIPTION) || null, now, id)
      if (patch.rules !== undefined && row.kind === 'smart') this.q.setRules.run(JSON.stringify(sanitizeRules(patch.rules)), now, id)
    })()
    this.smartCache.delete(id)
    this.changed()
  }

  remove(id: number): void {
    this.q.delete.run(id)
    this.smartCache.delete(id)
    this.changed()
  }

  private insertTracks(id: number, trackIds: number[], skipDuplicates: boolean): { added: number; skipped: number } {
    const present = new Set(skipDuplicates ? this.q.memberTracks.all(id).map((r) => r.id) : [])
    const max = this.q.maxPos.get(id)
    let pos = (max?.pos ?? -1) + 1
    let room = MAX_PLAYLIST_ENTRIES - (max?.n ?? 0)
    const now = this.now()
    let added = 0
    let skipped = 0
    for (const tid of trackIds) {
      if (present.has(tid) || room <= 0) {
        skipped++
        continue
      }
      if (this.q.addTrack.run(id, pos, now, tid).changes) {
        present.add(tid)
        pos++
        room--
        added++
      } else skipped++
    }
    return { added, skipped }
  }

  /** Add songs at the end; songs already in the playlist are skipped (so is a repeat inside `trackIds`). */
  addTracks(id: number, trackIds: number[]): { added: number; skipped: number } {
    const row = this.q.one.get(id)
    if (!row || row.kind !== 'manual') return { added: 0, skipped: trackIds.length }
    const res = this.db.transaction(() => {
      const r = this.insertTracks(id, trackIds, true)
      if (r.added) this.q.touch.run(this.now(), id)
      return r
    })()
    if (res.added) this.changed()
    return res
  }

  removeEntries(id: number, entryIds: number[]): void {
    const removed = this.db.transaction(() => {
      let n = 0
      for (const e of entryIds) n += this.q.removeEntry.run(id, e).changes
      if (n) this.q.touch.run(this.now(), id)
      return n
    })()
    if (removed) this.changed()
  }

  /** Move entries (kept in their current order) to just before `beforeEntryId`, or to the end. */
  moveEntries(id: number, entryIds: number[], beforeEntryId: number | null): void {
    const moving = new Set(entryIds)
    if (beforeEntryId != null && moving.has(beforeEntryId)) return
    const rows = this.q.entryIds.all(id)
    const picked = rows.filter((r) => moving.has(r.id))
    if (!picked.length) return
    const rest = rows.filter((r) => !moving.has(r.id))
    let at = beforeEntryId == null ? rest.length : rest.findIndex((r) => r.id === beforeEntryId)
    if (at < 0) at = rest.length
    const next = [...rest.slice(0, at), ...picked, ...rest.slice(at)]
    this.db.transaction(() => {
      next.forEach((r, i) => {
        if (r.pos !== i) this.q.setPos.run(i, r.id)
      })
      this.q.touch.run(this.now(), id)
    })()
    this.changed()
  }

  setCover(id: number, hash: string | null): void {
    this.q.setCover.run(hash, this.now(), id)
    this.changed()
  }

  /** Manual playlists that already hold this song (the "Add to playlist" menu marks them). */
  containing(trackId: number): number[] {
    return this.q.tracksIn.all(trackId).map((r) => r.id)
  }

  /** Preview of smart rules in the editor: how many songs, how long, the first few. */
  preview(rules: SmartRules): { count: number; durationMs: number; trackIds: number[] } {
    const ids = this.evaluate(rules)
    return { count: ids.length, durationMs: this.q.idsDuration.get(JSON.stringify(ids))?.ms ?? 0, trackIds: ids.slice(0, 50) }
  }

  /**
   * An extended M3U (UTF-8, absolute paths) that other players open. Songs that aren't in the library
   * can't be written as files; they are left out and counted.
   */
  toM3u(id: number): { name: string; text: string; written: number; skipped: number } | null {
    const row = this.q.one.get(id)
    if (!row) return null
    const rows = row.kind === 'smart' ? this.q.exportIds.all(JSON.stringify(this.smartIds(row, true))) : this.q.exportRows.all(id)
    const lines = ['#EXTM3U', `#PLAYLIST:${row.name.replace(/[\r\n]+/g, ' ')}`]
    let written = 0
    let skipped = 0
    for (const r of rows) {
      if (!r.path) {
        skipped++
        continue
      }
      const secs = r.ms ? Math.round(r.ms / 1000) : -1
      const label = `${r.artist ? `${r.artist} - ` : ''}${r.title}`.replace(/[\r\n]+/g, ' ')
      lines.push(`#EXTINF:${secs},${label}`, r.path)
      written++
    }
    return { name: row.name, text: lines.join('\r\n') + '\r\n', written, skipped }
  }

  /** Create playlists from a reviewed import: matched songs point at the library, the rest are placeholders. */
  importPlaylists(list: ImportCommitPlaylist[]): number[] {
    const now = this.now()
    const ids = this.db.transaction(() =>
      list.map((p) => {
        const name = p.name.trim().slice(0, MAX_NAME) || this.defaultName('manual')
        const pid = Number(this.q.insert.run(name, null, 'manual', null, p.source, now, now).lastInsertRowid)
        let pos = 0
        p.items.slice(0, MAX_IMPORT_ITEMS).forEach((it, i) => {
          const tid = p.trackIds[i] ?? null
          if (tid != null && this.q.addTrack.run(pid, pos, now, tid).changes) {
            pos++
            return
          }
          this.q.addPlaceholder.run(pid, pos++, it.title.slice(0, 500), it.artist?.slice(0, 500) ?? null, it.album?.slice(0, 500) ?? null, it.durationMs, it.isrc, now)
        })
        return pid
      })
    )()
    if (ids.length) this.changed()
    return ids
  }

  /**
   * Get this song (D219): a song you don't have, at the end of a manual playlist, as a placeholder (the matcher
   * fills it in when the library has it). A song the playlist already holds, with or without its file (same
   * title and artist), isn't added twice. Null when there is no such manual playlist.
   */
  addMissing(id: number, song: MissingSong): { entryId: number; added: boolean } | null {
    const row = this.q.one.get(id)
    if (!row || row.kind !== 'manual') return null
    const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 500)
    const title = clean(song.title)
    const artist = clean(song.artist)
    const album = clean(song.album ?? '') || null
    if (!normalize(title)) return null
    const same = this.q.entries.all(id).find((e) => normalize(e.title) === normalize(title) && normalize(e.artist) === normalize(artist))
    if (same) return { entryId: same.id, added: false }
    const now = this.now()
    const pos = (this.q.maxPos.get(id)?.pos ?? -1) + 1
    const entryId = Number(this.q.addPlaceholder.run(id, pos, title, artist || null, album, null, null, now).lastInsertRowid)
    this.q.touch.run(now, id)
    this.changed()
    return { entryId, added: true }
  }

  /** The library song an entry plays, if it has one. */
  entryTrack(entryId: number): number | null {
    return this.q.entryTrack.get(entryId)?.t ?? null
  }

  /** The placeholders among these entries (songs not in the library), in the order given (free downloads, D186). */
  placeholders(entryIds: number[]): (ImportItem & { entryId: number })[] {
    if (!entryIds.length) return []
    const order = new Map(entryIds.map((id, i) => [id, i]))
    return this.q.placeholders
      .all(JSON.stringify(entryIds))
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      .map((r) => ({ entryId: r.id, title: r.title, artist: r.artist, album: r.album, durationMs: r.ms, isrc: r.isrc }))
  }

  /**
   * A playlist from a folder (D201): every song in it and below it, in the folder's order, named after the
   * folder. It follows the folder: songs that turn up there later join it (syncFolders). One playlist per
   * folder: asked again, the folder's playlist is brought up to date and returned.
   */
  fromFolder(folder: string): Omit<FolderPlaylistResult, 'scanning'> {
    const existing = this.q.following.all().find((r) => sameFolder(r.folder, folder))
    if (existing) {
      const added = this.db.transaction(() => this.takeNew(existing.id, existing.folder))()
      if (added) this.changed()
      return { playlist: this.summaryOf(existing.id)!, created: false, added }
    }
    const now = this.now()
    const name = folderName(folder).slice(0, MAX_NAME) || this.defaultName('manual')
    const { id, added } = this.db.transaction(() => {
      const pid = Number(this.q.insert.run(name, null, 'manual', null, null, now, now).lastInsertRowid)
      this.q.setFolder.run(folder, now, pid)
      return { id: pid, added: this.takeNew(pid, folder) }
    })()
    this.changed()
    return { playlist: this.summaryOf(id)!, created: true, added }
  }

  /** Songs in the folder the playlist hasn't taken yet join it at the end, in the folder's order. */
  private takeNew(id: number, folder: string): number {
    const seen = new Set(this.q.seen.all(id).map((r) => r.id))
    const fresh = this.q.inFolder.all({ prefix: folderPrefix(folder) }).filter((r) => !seen.has(r.id))
    if (!fresh.length) return 0
    fresh.sort((a, b) => byPath.compare(a.path, b.path) || a.id - b.id)
    for (const r of fresh) this.q.markSeen.run(id, r.id)
    const { added } = this.insertTracks(id, fresh.map((r) => r.id), true)
    if (added) this.q.touch.run(this.now(), id)
    return added
  }

  /** After the library changed: songs new to followed folders join their playlists. Returns how many. */
  syncFolders(): number {
    const following = this.q.following.all()
    if (!following.length) return 0
    const added = this.db.transaction(() => following.reduce((n, r) => n + this.takeNew(r.id, r.folder), 0))()
    if (added) this.changed()
    return added
  }

  /** The playlist stops following its folder; its songs stay. */
  unfollowFolder(id: number): void {
    const changed = this.db.transaction(() => {
      const n = this.q.setFolder.run(null, this.now(), id).changes
      this.q.forgetSeen.run(id)
      return n
    })()
    if (changed) this.changed()
  }

  /** Placeholders whose song has turned up in the library (the worker matched them). */
  fillPlaceholders(pairs: [entryId: number, trackId: number][]): number {
    if (!pairs.length) return 0
    const filled = this.db.transaction(() => {
      let n = 0
      for (const [entryId, trackId] of pairs) n += this.q.fill.run({ t: trackId, e: entryId }).changes
      return n
    })()
    if (filled) {
      const owners = this.q.fillOwners.all(JSON.stringify(pairs.map((p) => p[0])))
      for (const o of owners) this.q.touch.run(this.now(), o.id)
      this.changed()
    }
    return filled
  }
}
