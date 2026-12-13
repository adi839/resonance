import { ChevronRight, FileUp, Folder as FolderIcon, FolderOpen, HardDrive, ListMusic, ListPlus, Plus, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { sortKey } from '@shared/core/normalize'
import { t, type MessageKey } from '@shared/i18n'
import type { AlbumRow, TrackRow } from '@shared/types'
import { AlbumCard, ArtistCard, PlaylistCard, VirtualGrid } from '../components/cards/Cards'
import { Button, PlayButton, Pill } from '../components/common/controls'
import { createPlaylist, openImport, openSmartEditor, playlistFromFolder, useFolderPlaylist, usePlaylists } from '../stores/playlists'
import { TrackList, type SortKey, type SortState } from '../components/tracks/TrackList'
import { genreColor } from '../lib/genreColor'
import { useLibrary } from '../stores/library'
import { usePlayer } from '../stores/player'
import { EmptyState, GridSkeleton, ListSkeleton } from './common'

const TABS: { tab: string; key: MessageKey }[] = [
  { tab: 'playlists', key: 'playlists.title' },
  { tab: 'songs', key: 'library.songs' },
  { tab: 'albums', key: 'library.albums' },
  { tab: 'artists', key: 'library.artists' },
  { tab: 'genres', key: 'library.genres' },
  { tab: 'folders', key: 'library.folders' }
]

export function LibraryPage() {
  const tab = useParams().tab ?? 'albums'
  const navigate = useNavigate()
  const status = useLibrary((s) => s.status)
  const count = useLibrary((s) => s.tracks.length)
  const scanning = useLibrary((s) => s.scan.running)

  return (
    <div className="pb-10">
      <div className="px-8 pb-4 pt-8">
        <h1 className="text-[32px] font-black tracking-[-0.03em]">{t('library.title')}</h1>
        <div className="mt-4 flex flex-wrap gap-2" role="tablist">
          {TABS.map((x) => (
            <Pill key={x.tab} active={tab === x.tab} onClick={() => navigate(`/library/${x.tab}`)}>
              {t(x.key)}
            </Pill>
          ))}
        </div>
      </div>
      {tab === 'playlists' ? (
        <PlaylistsTab />
      ) : status !== 'ready' ? (
        tab === 'songs' || tab === 'folders' ? <ListSkeleton /> : <GridSkeleton />
      ) : count === 0 ? (
        <EmptyState icon={<FolderOpen className="h-9 w-9" />} title={scanning ? t('library.scanning') : t('library.empty')}>
          {!scanning && (
            <Link to="/settings" className="text-sm font-semibold text-accent hover:underline">
              {t('library.emptyHint')}
            </Link>
          )}
        </EmptyState>
      ) : tab === 'songs' ? (
        <SongsTab />
      ) : tab === 'artists' ? (
        <ArtistsTab />
      ) : tab === 'genres' ? (
        <GenresTab />
      ) : tab === 'folders' ? (
        <FoldersTab />
      ) : (
        <AlbumsTab />
      )}
    </div>
  )
}

/* ───────── Songs ───────── */
function compare(a: TrackRow, b: TrackRow, key: SortKey): number {
  switch (key) {
    case 'title':
      return sortKey(a.title).localeCompare(sortKey(b.title))
    case 'album':
      return (a.album ?? '￿').localeCompare(b.album ?? '￿') || (a.discNo ?? 1) - (b.discNo ?? 1) || (a.trackNo ?? 0) - (b.trackNo ?? 0)
    case 'added':
      return a.addedAt - b.addedAt || a.id - b.id
    case 'duration':
      return a.durationMs - b.durationMs
    case 'artist':
    default:
      return (
        sortKey(a.artist).localeCompare(sortKey(b.artist)) ||
        (a.album ?? '').localeCompare(b.album ?? '') ||
        (a.discNo ?? 1) - (b.discNo ?? 1) ||
        (a.trackNo ?? 0) - (b.trackNo ?? 0)
      )
  }
}

function SongsTab() {
  const tracks = useLibrary((s) => s.tracks)
  const [sort, setSort] = useState<SortState>({ key: 'added', dir: 'desc' })
  const sorted = useMemo(() => {
    const out = [...tracks].sort((a, b) => compare(a, b, sort.key))
    return sort.dir === 'desc' ? out.reverse() : out
  }, [tracks, sort])
  return (
    <TrackList
      tracks={sorted}
      context={{ type: 'library', id: `songs:${sort.key}:${sort.dir}`, name: t('library.songs') }}
      sort={sort}
      onSort={(key) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'added' ? 'desc' : 'asc' }))}
    />
  )
}

/* ───────── Albums ───────── */
type AlbumSort = 'recent' | 'alpha' | 'artist' | 'year'
const ALBUM_SORTS: { id: AlbumSort; label: MessageKey }[] = [
  { id: 'recent', label: 'library.recentlyAdded' },
  { id: 'alpha', label: 'columns.title' },
  { id: 'artist', label: 'columns.artist' }
]

function AlbumsTab() {
  const albums = useLibrary((s) => s.albums)
  const [sort, setSort] = useState<AlbumSort>('recent')
  const sorted = useMemo(() => {
    const cmp: Record<AlbumSort, (a: AlbumRow, b: AlbumRow) => number> = {
      recent: (a, b) => b.addedAt - a.addedAt || b.id - a.id,
      alpha: (a, b) => sortKey(a.title).localeCompare(sortKey(b.title)),
      artist: (a, b) => sortKey(a.artist).localeCompare(sortKey(b.artist)) || (a.year ?? 0) - (b.year ?? 0),
      year: (a, b) => (b.year ?? 0) - (a.year ?? 0)
    }
    return [...albums].sort(cmp[sort])
  }, [albums, sort])
  return (
    <div className="px-4 md:px-5">
      <div className="mb-2 flex gap-2 px-4 text-xs">
        {ALBUM_SORTS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSort(s.id)}
            className={sort === s.id ? 'font-semibold text-fg' : 'text-muted hover:text-fg'}
            aria-pressed={sort === s.id}
          >
            {t(s.label)}
          </button>
        ))}
      </div>
      <VirtualGrid items={sorted} getKey={(a) => a.id} render={(a) => <AlbumCard album={a} />} />
    </div>
  )
}

/* ───────── Playlists ───────── */
function PlaylistsTab() {
  const list = usePlaylists((s) => s.list)
  const ready = usePlaylists((s) => s.ready)
  const navigate = useNavigate()
  const create = async (): Promise<void> => {
    const p = await createPlaylist({})
    navigate(`/playlist/${p.id}`)
  }
  return (
    <div className="px-4 md:px-5" data-testid="library-playlists">
      <div className="mb-4 flex flex-wrap gap-2 px-4">
        <Button variant="secondary" onClick={() => void create()} data-testid="new-playlist">
          <Plus className="h-4 w-4" />
          {t('playlists.newPlaylist')}
        </Button>
        <Button variant="secondary" onClick={() => openSmartEditor()}>
          <Sparkles className="h-4 w-4" />
          {t('playlists.newSmart')}
        </Button>
        <Button variant="secondary" onClick={openImport} data-testid="open-import">
          <FileUp className="h-4 w-4" />
          {t('playlists.importFiles')}
        </Button>
      </div>
      {!ready ? (
        <GridSkeleton count={5} />
      ) : list.length === 0 ? (
        <EmptyState icon={<ListMusic className="h-9 w-9" />} title={t('playlists.empty')}>
          <p className="max-w-md text-sm text-muted">{t('playlists.emptyHint')}</p>
        </EmptyState>
      ) : (
        <VirtualGrid items={list} getKey={(p) => p.id} render={(p) => <PlaylistCard playlist={p} />} />
      )}
    </div>
  )
}

/* ───────── Artists ───────── */
function ArtistsTab() {
  const artists = useLibrary((s) => s.artists)
  return (
    <div className="px-4 md:px-5">
      <VirtualGrid items={artists} getKey={(a) => a.id} render={(a) => <ArtistCard artist={a} />} />
    </div>
  )
}

/* ───────── Genres ───────── */
function GenresTab() {
  const genres = useLibrary((s) => s.genres)
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4 px-8">
      {genres.map((g) => (
        <Link
          key={g.id}
          to={`/genre/${g.id}`}
          className="group relative h-28 overflow-hidden rounded-xl p-4 transition-transform duration-200 hover:scale-[1.02] focus-visible:scale-[1.02]"
          style={{ background: `linear-gradient(135deg, ${genreColor(g.name)}, color-mix(in oklab, ${genreColor(g.name)} 45%, black))` }}
        >
          <div className="text-lg font-bold leading-tight text-white drop-shadow">{g.name}</div>
          <div className="mt-1 text-xs font-medium text-white/80">{t('library.songCount', { count: g.trackCount })}</div>
        </Link>
      ))}
    </div>
  )
}

/* ───────── Folders ───────── */
function sepOf(p: string): string {
  return p.includes('\\') ? '\\' : '/'
}

function FoldersTab() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const folders = useLibrary((s) => s.folders)
  const tracks = useLibrary((s) => s.tracks)
  const current = params.get('path')
  const playingCtx = usePlayer((s) => (s.isPlaying && s.context?.type === 'folder' ? s.context.id : null))
  const folderPlaylist = useFolderPlaylist(current)

  const view = useMemo(() => {
    if (!current) return null
    const sep = sepOf(current)
    const prefix = current.endsWith(sep) ? current : current + sep
    const lower = prefix.toLowerCase()
    const subdirs = new Map<string, number>()
    const direct: TrackRow[] = []
    const all: TrackRow[] = []
    for (const tr of tracks) {
      if (!tr.path.toLowerCase().startsWith(lower)) continue
      all.push(tr)
      const rel = tr.path.slice(prefix.length)
      const i = rel.indexOf(sep)
      if (i < 0) direct.push(tr)
      else {
        const name = rel.slice(0, i)
        subdirs.set(name, (subdirs.get(name) ?? 0) + 1)
      }
    }
    const byPath = (a: TrackRow, b: TrackRow): number => a.path.localeCompare(b.path, undefined, { numeric: true })
    direct.sort(byPath)
    all.sort(byPath)
    return {
      prefix,
      subdirs: [...subdirs.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })),
      direct,
      all
    }
  }, [current, tracks])

  if (!current || !view) {
    return (
      <ul className="flex flex-col gap-1 px-6">
        {folders.map((f) => (
          <li key={f.id}>
            <button
              type="button"
              onClick={() => navigate(`/library/folders?path=${encodeURIComponent(f.path)}`)}
              className="flex w-full items-center gap-4 rounded-lg p-3 text-left hover:bg-fg/[0.06]"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-md bg-fg/[0.06] text-accent">
                <HardDrive className="h-6 w-6" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{f.path}</span>
                <span className="block text-[13px] text-muted">{t('library.songCount', { count: f.trackCount })}</span>
              </span>
              <ChevronRight className="h-5 w-5 text-subtle" />
            </button>
          </li>
        ))}
      </ul>
    )
  }

  const root = folders.find((f) => current.toLowerCase().startsWith(f.path.toLowerCase()))
  const sep = sepOf(current)
  const crumbs: { label: string; path: string | null }[] = [{ label: t('library.folderRoot'), path: null }]
  if (root) {
    crumbs.push({ label: root.path, path: root.path })
    const rest = current.slice(root.path.length).split(sep).filter(Boolean)
    let acc = root.path
    for (const part of rest) {
      acc = acc.endsWith(sep) ? acc + part : acc + sep + part
      crumbs.push({ label: part, path: acc })
    }
  }
  const ctx = { type: 'folder' as const, id: current, name: crumbs[crumbs.length - 1].label }

  return (
    <div>
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 px-8 pb-3 text-sm text-muted">
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-subtle" />}
            <button
              type="button"
              onClick={() => navigate(c.path ? `/library/folders?path=${encodeURIComponent(c.path)}` : '/library/folders')}
              className={i === crumbs.length - 1 ? 'font-semibold text-fg' : 'hover:text-fg hover:underline'}
            >
              {c.label}
            </button>
          </span>
        ))}
      </nav>
      <div className="flex items-center gap-4 px-8 pb-4">
        <PlayButton
          size="md"
          playing={playingCtx === current}
          label={t('player.playAlbum', { name: ctx.name })}
          onClick={() => {
            const s = usePlayer.getState()
            if (s.context?.type === 'folder' && s.context.id === current && s.currentId != null) s.toggle()
            else s.playContext({ ...ctx, trackIds: view.all.map((x) => x.id) })
          }}
        />
        {/* a playlist with all of the folder's songs, that follows it (D201) */}
        <Button
          title={folderPlaylist ? undefined : t('library.makeFolderPlaylistHint')}
          disabled={!folderPlaylist && view.all.length === 0}
          onClick={() => {
            if (folderPlaylist) navigate(`/playlist/${folderPlaylist.id}`)
            else void playlistFromFolder(current).then((p) => p && navigate(`/playlist/${p.id}`))
          }}
          data-testid="folder-playlist"
        >
          {folderPlaylist ? <ListMusic className="h-4 w-4" /> : <ListPlus className="h-4 w-4" />}
          {folderPlaylist ? t('library.openFolderPlaylist') : t('library.makeFolderPlaylist')}
        </Button>
      </div>
      {view.subdirs.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-1 px-6 pb-4">
          {view.subdirs.map(([name, n]) => (
            <li key={name}>
              <button
                type="button"
                onClick={() => navigate(`/library/folders?path=${encodeURIComponent(view.prefix + name)}`)}
                className="flex w-full items-center gap-3 rounded-lg p-2.5 text-left hover:bg-fg/[0.06]"
              >
                <FolderIcon className="h-5 w-5 shrink-0 text-accent" fill="currentColor" fillOpacity={0.15} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
                <span className="text-xs text-subtle tabular">{n}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {view.direct.length > 0 && <TrackList tracks={view.direct} variant="compact" context={ctx} />}
    </div>
  )
}
