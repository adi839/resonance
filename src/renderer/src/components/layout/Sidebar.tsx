import { BarChart3, Disc3, Folder, Home, Library, ListMusic, Mic2, PanelLeftClose, PanelLeftOpen, Search, Settings, Tags } from 'lucide-react'
import { useMemo, type ComponentType } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { t, type MessageKey } from '@shared/i18n'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { useFeedback } from '../../stores/feedback'
import { useSettings } from '../../stores/settings'
import { LikedArt } from '../../pages/LikedPage'
import { Cover } from '../Cover'
import { IconButton, Tooltip } from '../common/controls'
import { EqBars } from '../tracks/EqBars'
import { ScanStatus } from './ScanStatus'

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>

function NavItem({ to, icon: I, label, collapsed, end }: { to: string; icon: Icon; label: string; collapsed: boolean; end?: boolean }) {
  const link = (
    <NavLink
      to={to}
      end={end}
      aria-label={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          'flex h-10 items-center gap-4 rounded-lg px-3 text-[15px] font-semibold transition-colors',
          isActive ? 'text-fg' : 'text-muted hover:text-fg',
          collapsed && 'justify-center px-0'
        )
      }
    >
      <I className="h-[22px] w-[22px] shrink-0" strokeWidth={2} />
      {!collapsed && <span className="truncate">{label}</span>}
    </NavLink>
  )
  return collapsed ? <Tooltip label={label} side="right">{link}</Tooltip> : link
}

const SECTIONS: { tab: string; icon: Icon; key: MessageKey }[] = [
  { tab: 'songs', icon: ListMusic, key: 'library.songs' },
  { tab: 'albums', icon: Disc3, key: 'library.albums' },
  { tab: 'artists', icon: Mic2, key: 'library.artists' },
  { tab: 'genres', icon: Tags, key: 'library.genres' },
  { tab: 'folders', icon: Folder, key: 'library.folders' }
]

function LikedEntry({ collapsed, count, active, playing }: { collapsed: boolean; count: number; active: boolean; playing: boolean }) {
  const item = (
    <NavLink
      to="/liked"
      data-testid="sidebar-liked"
      className={({ isActive }) =>
        cn('group flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors hover:bg-fg/[0.06]', isActive && 'bg-fg/[0.08]', collapsed && 'justify-center')
      }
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
          <NavItem to="/settings" icon={Settings} label={t('nav.settings')} collapsed={collapsed} />
        </div>
      </div>
    </aside>
  )
}
