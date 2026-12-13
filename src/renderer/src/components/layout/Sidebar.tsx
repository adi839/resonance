import { BarChart3, Disc3, FileUp, Folder, FolderPlus, Globe, Home, Library, ListMusic, Mic2, PanelLeftClose, PanelLeftOpen, Pencil, Play, Plus, Search, Settings, Sparkles, Tags, Trash2, Wand2 } from 'lucide-react'
import { ContextMenu, DropdownMenu } from 'radix-ui'
import { memo, useMemo, useState, type ComponentType } from 'react'
import { NavLink, useLocation, useMatch, useNavigate } from 'react-router'
import type { PlaylistSummary } from '@shared/playlists'
import { useShallow } from 'zustand/react/shallow'
import { t, type MessageKey } from '@shared/i18n'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { useFeedback } from '../../stores/feedback'
import { useSettings } from '../../stores/settings'
import { toggleListenPanel, useListen, useListenOn, useListenPanelOpen } from '../../stores/listenOnline'
import { LikedArt } from '../../pages/LikedPage'
import {
  addToPlaylist,
  confirmDeletePlaylist,
  createPlaylist,
  dragTrackIds,
  hasDragTracks,
  openDetails,
  openImport,
  openSmartEditor,
  playlistFromFolder,
  playPlaylist,
  usePlaylists
} from '../../stores/playlists'
import { contentClass, MenuItem, MenuSeparator } from '../menus/menus'
import { PlaylistArt } from '../playlists/PlaylistArt'
import { Cover } from '../Cover'
import { IconButton, Tooltip } from '../common/controls'
import { EqBars } from '../tracks/EqBars'
import { ScanStatus } from './ScanStatus'
import { UpdateReady } from './UpdateReady'

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>

/**
 * Whether a route is open. NavLink's function `className` can't be used under a Radix trigger (Tooltip,
 * ContextMenu): their Slot joins class names as strings and would stringify the function.
 */
function useActive(to: string, end = false): boolean {
  return useMatch({ path: to, end }) != null
}

function NavItem({ to, icon: I, label, collapsed, end }: { to: string; icon: Icon; label: string; collapsed: boolean; end?: boolean }) {
  const isActive = useActive(to, end)
  const link = (
    <NavLink
      to={to}
      end={end}
      aria-label={collapsed ? label : undefined}
      className={cn(
        'flex h-10 items-center gap-4 rounded-lg px-3 text-[15px] font-semibold transition-colors',
        isActive ? 'text-fg' : 'text-muted hover:text-fg',
        collapsed && 'justify-center px-0'
      )}
    >
      <I className="h-[22px] w-[22px] shrink-0" strokeWidth={2} />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  )
  return collapsed ? <Tooltip label={label} side="right">{link}</Tooltip> : link
}

/** Listen online (D196), while online services and its switch are on: opens or closes its panel. */
function ListenNavItem({ collapsed }: { collapsed: boolean }) {
  const on = useListenOn()
  const open = useListenPanelOpen()
  const playing = useListen((s) => s.playing)
  if (!on) return null
  const label = t('nav.listen')
  const item = (
    <button
      type="button"
      onClick={toggleListenPanel}
      aria-pressed={open}
      aria-label={collapsed ? label : undefined}
      data-testid="sidebar-listen"
      className={cn(
        'flex h-10 w-full items-center gap-4 rounded-lg px-3 text-left text-[15px] font-semibold transition-colors',
        open ? 'text-fg' : 'text-muted hover:text-fg',
        collapsed && 'justify-center px-0'
      )}
    >
      <Globe className="h-[22px] w-[22px] shrink-0" strokeWidth={2} />
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!collapsed && playing && <EqBars playing />}
    </button>
  )
  return collapsed ? <Tooltip label={label} side="right">{item}</Tooltip> : item
}

const SECTIONS: { tab: string; icon: Icon; key: MessageKey }[] = [
  { tab: 'songs', icon: ListMusic, key: 'library.songs' },
  { tab: 'albums', icon: Disc3, key: 'library.albums' },
  { tab: 'artists', icon: Mic2, key: 'library.artists' },
  { tab: 'genres', icon: Tags, key: 'library.genres' },
  { tab: 'folders', icon: Folder, key: 'library.folders' }
]

function LikedEntry({ collapsed, count, active, playing }: { collapsed: boolean; count: number; active: boolean; playing: boolean }) {
  const isActive = useActive('/liked', true)
  const item = (
    <NavLink
      to="/liked"
      data-testid="sidebar-liked"
      className={cn('group flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors hover:bg-fg/[0.06]', isActive && 'bg-fg/[0.08]', collapsed && 'justify-center')}
    >
      <LikedArt className="h-12 w-12" iconClassName="h-5 w-5" />
      {!collapsed && (
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[15px] font-medium', active ? 'text-accent' : 'text-fg')}>{t('likes.title')}</span>
          <span className="block truncate text-[13px] text-muted">
            {t('kinds.playlist')} • {t('library.songCount', { count })}
          </span>
        </span>
      )}
      {!collapsed && active && <EqBars playing={playing} />}
    </NavLink>
  )
  return collapsed ? <Tooltip label={t('likes.title')} side="right">{item}</Tooltip> : item
}

const dropItemClass = 'flex cursor-default select-none items-center gap-2.5 rounded-md px-2.5 py-2 outline-none data-[highlighted]:bg-fg/10'

/** "+": new playlist, new smart playlist, a playlist from a folder (D201), import (brief §G). */
function CreateMenu() {
  const navigate = useNavigate()
  const items: { icon: Icon; label: string; testId: string; run: () => void }[] = [
    {
      icon: ListMusic,
      label: t('playlists.newPlaylist'),
      testId: 'create-playlist',
      run: () => void createPlaylist({}).then((p) => navigate(`/playlist/${p.id}`))
    },
    { icon: Sparkles, label: t('playlists.newSmart'), testId: 'create-smart', run: () => openSmartEditor() },
    {
      icon: FolderPlus,
      label: t('playlists.fromFolder'),
      testId: 'create-from-folder',
      run: () => void playlistFromFolder(null).then((p) => p && navigate(`/playlist/${p.id}`))
    },
    { icon: FileUp, label: t('playlists.importFiles'), testId: 'create-import', run: openImport }
  ]
  return (
    <DropdownMenu.Root modal={false}>
      <Tooltip label={t('playlists.create')}>
        <DropdownMenu.Trigger
          aria-label={t('playlists.create')}
          data-testid="sidebar-create"
          className="flex h-8 w-8 items-center justify-center rounded-full text-muted outline-none transition-colors hover:bg-fg/[0.08] hover:text-fg focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-fg/[0.08] data-[state=open]:text-fg"
        >
          <Plus className="h-[18px] w-[18px]" />
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={contentClass} align="end" sideOffset={6}>
          {items.map((it) => (
            <DropdownMenu.Item key={it.testId} className={dropItemClass} onSelect={it.run} data-testid={it.testId}>
              <it.icon className="h-4 w-4 text-muted" />
              {it.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** A playlist in the sidebar: opens it, takes dropped songs (manual playlists), right-click for actions. */
const SidebarPlaylist = memo(function SidebarPlaylist({
  playlist: p,
  collapsed,
  active,
  playing
}: {
  playlist: PlaylistSummary
  collapsed: boolean
  active: boolean
  playing: boolean
}) {
  const [over, setOver] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const isActive = useActive(`/playlist/${p.id}`, true)
  const accepts = p.kind === 'manual'
  const item = (
    <NavLink
      to={`/playlist/${p.id}`}
      data-testid="sidebar-playlist"
      data-playlist-id={p.id}
      onDragOver={(e) => {
        if (!accepts || !hasDragTracks(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!over) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const ids = dragTrackIds(e)
        if (!accepts || !ids?.length) return
        e.preventDefault()
        void addToPlaylist(p.id, ids)
      }}
      className={cn(
        'group flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors hover:bg-fg/[0.06]',
        isActive && 'bg-fg/[0.08]',
        over && 'bg-accent/15 ring-2 ring-inset ring-accent',
        collapsed && 'justify-center'
      )}
    >
      <PlaylistArt playlist={p} size={64} className="h-12 w-12" rounded="sm" />
      {!collapsed && (
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[15px] font-medium', active ? 'text-accent' : 'text-fg')}>{p.name}</span>
          <span className="block truncate text-[13px] text-muted">
            {p.kind === 'smart' ? t('playlists.smart') : t('kinds.playlist')} • {t('library.songCount', { count: p.trackCount })}
          </span>
        </span>
      )}
      {!collapsed && active && <EqBars playing={playing} />}
    </NavLink>
  )
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{collapsed ? <Tooltip label={p.name} side="right">{item}</Tooltip> : item}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={contentClass} aria-label={p.name}>
          <MenuItem icon={<Play className="h-4 w-4" />} disabled={p.trackCount === 0} onSelect={() => void playPlaylist(p.id)}>
            {t('menu.play')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Pencil className="h-4 w-4" />} onSelect={() => openDetails(p.id)}>
            {t('playlists.edit')}
          </MenuItem>
          {p.kind === 'smart' && (
            <MenuItem icon={<Wand2 className="h-4 w-4" />} onSelect={() => openSmartEditor(p.id)}>
              {t('playlists.editRules')}
            </MenuItem>
          )}
          <MenuItem
            icon={<Trash2 className="h-4 w-4" />}
            onSelect={() =>
              confirmDeletePlaylist(p.id, () => {
                if (location.pathname === `/playlist/${p.id}`) navigate('/library/playlists')
              })
            }
          >
            {t('playlists.delete')}
          </MenuItem>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
})

function PlaylistsSection({ collapsed }: { collapsed: boolean }) {
  const list = usePlaylists((s) => s.list)
  const playingId = usePlayer((s) => (s.context?.type === 'playlist' ? s.context.id : null))
  const isPlaying = usePlayer((s) => s.isPlaying)
  return (
    <>
      <div className={cn('flex items-center px-2 pb-1 pt-3', collapsed ? 'justify-center' : 'justify-between')}>
        {!collapsed && <span className="text-xs font-semibold uppercase tracking-wider text-subtle">{t('playlists.title')}</span>}
        <CreateMenu />
      </div>
      <ul className="flex flex-col" data-testid="sidebar-playlists">
        {list.map((p) => (
          <li key={p.id}>
            <SidebarPlaylist playlist={p} collapsed={collapsed} active={playingId === String(p.id)} playing={isPlaying} />
          </li>
        ))}
      </ul>
    </>
  )
}

export function Sidebar() {
  const collapsed = useSettings((s) => s.settings?.ui.sidebarCollapsed ?? false)
  const update = useSettings((s) => s.update)
  const albums = useLibrary((s) => s.albums)
  const counts = useLibrary(
    useShallow((s) => ({ songs: s.tracks.length, albums: s.albums.length, artists: s.artists.length, genres: s.genres.length, folders: s.folders.length }))
  )
  const playingAlbum = usePlayer((s) => (s.context?.type === 'album' ? s.context.id : null))
  const playingLiked = usePlayer((s) => s.context?.type === 'liked')
  const likedCount = useFeedback((s) => s.liked.size)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const navigate = useNavigate()

  const recent = useMemo(() => [...albums].sort((a, b) => b.addedAt - a.addedAt).slice(0, 60), [albums])

  return (
    <aside className={cn('flex shrink-0 flex-col gap-2 transition-[width] duration-300 ease-out', collapsed ? 'w-[76px]' : 'w-[280px]')}>
      <nav aria-label="Main" className="rounded-xl bg-elevated px-3 py-2">
        <NavItem to="/" end icon={Home} label={t('nav.home')} collapsed={collapsed} />
        <NavItem to="/search" icon={Search} label={t('nav.search')} collapsed={collapsed} />
        <ListenNavItem collapsed={collapsed} />
        <NavItem to="/stats" icon={BarChart3} label={t('nav.stats')} collapsed={collapsed} />
      </nav>

      <div className="flex min-h-0 flex-1 flex-col rounded-xl bg-elevated">
        <div className={cn('flex items-center gap-2 px-3 pb-1 pt-3', collapsed ? 'flex-col' : 'justify-between')}>
          <NavLink
            to="/library"
            className={({ isActive }) =>
              cn('flex h-10 items-center gap-3 rounded-lg px-3 text-[15px] font-semibold transition-colors', isActive ? 'text-fg' : 'text-muted hover:text-fg', collapsed && 'px-0')
            }
            aria-label={t('nav.library')}
          >
            <Library className="h-[22px] w-[22px]" />
            {!collapsed && t('nav.library')}
          </NavLink>
          <IconButton
            label={collapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
            size="sm"
            onClick={() => void update({ ui: { sidebarCollapsed: !collapsed } })}
          >
            {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" /> : <PanelLeftClose className="h-[18px] w-[18px]" />}
          </IconButton>
        </div>

        {!collapsed && (
          <div className="flex flex-wrap gap-1.5 px-4 pb-2 pt-1">
            {SECTIONS.map((s) => (
              <NavLink
                key={s.tab}
                to={`/library/${s.tab}`}
                className={({ isActive }) =>
                  cn('rounded-full px-3 py-1 text-[13px] font-medium transition-colors', isActive ? 'bg-fg text-bg' : 'bg-fg/[0.07] text-fg hover:bg-fg/[0.12]')
                }
              >
                {t(s.key)}
                <span className="ml-1.5 tabular opacity-60">{counts[s.tab as keyof typeof counts]}</span>
              </NavLink>
            ))}
          </div>
        )}

        <div className="scroll-y min-h-0 flex-1 px-2 pb-2">
          <LikedEntry collapsed={collapsed} count={likedCount} active={playingLiked} playing={isPlaying} />
          <PlaylistsSection collapsed={collapsed} />
          {!collapsed && recent.length > 0 && (
            <div className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-subtle">{t('library.recentlyAdded')}</div>
          )}
          <ul className="flex flex-col">
            {recent.map((al) => {
              const active = playingAlbum === String(al.id)
              const item = (
                <button
                  type="button"
                  onClick={() => navigate(`/album/${al.id}`)}
                  className={cn('group flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors hover:bg-fg/[0.06]', collapsed && 'justify-center')}
                >
                  <Cover hash={al.coverHash} size={64} seed={al.title} className="h-12 w-12" rounded="sm" />
                  {!collapsed && (
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-[15px] font-medium', active ? 'text-accent' : 'text-fg')}>{al.title}</span>
                      <span className="block truncate text-[13px] text-muted">
                        {t('kinds.album')} • {al.artist ?? t('library.unknownArtist')}
                      </span>
                    </span>
                  )}
                  {!collapsed && active && <EqBars playing={isPlaying} />}
                </button>
              )
              return <li key={al.id}>{collapsed ? <Tooltip label={al.title} side="right">{item}</Tooltip> : item}</li>
            })}
          </ul>
        </div>

        <div className="flex flex-col gap-2 border-t border-line px-3 py-2">
          <ScanStatus collapsed={collapsed} />
          <UpdateReady collapsed={collapsed} />
          <NavItem to="/settings" icon={Settings} label={t('nav.settings')} collapsed={collapsed} />
        </div>
      </div>
    </aside>
  )
}
