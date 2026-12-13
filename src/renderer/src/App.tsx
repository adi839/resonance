import { AnimatePresence, motion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { lazy, Suspense, useEffect } from 'react'
import { createHashRouter, RouterProvider, useLocation, useNavigate, useOutlet } from 'react-router'
import { ShortcutsSheet } from './components/common/ShortcutsSheet'
import { PlaylistDialogs } from './components/playlists/PlaylistDialogs'
import { TagEditorDialog } from './components/tags/TagEditorDialog'
import { FreeDownloadsDialog } from './components/playlists/FreeDownloadsDialog'
import { GetSongDialog } from './components/listen/GetSongDialog'
import { MiniPlayer } from './components/mini/MiniPlayer'
import { ListenOnlineHost } from './components/listen/ListenOnlineHost'
import { PlaylistPage } from './pages/PlaylistPage'
import { Toaster } from './components/common/Toaster'
import { PlayerBar } from './components/layout/PlayerBar'
import { RightPanel, toggleLyricsPanel } from './components/layout/RightPanel'
import { ScrollArea } from './components/layout/ScrollArea'
import { Sidebar } from './components/layout/Sidebar'
import { TopBar } from './components/layout/TopBar'
import { AlbumPage } from './pages/AlbumPage'
import { ArtistPage } from './pages/ArtistPage'
import { GenrePage } from './pages/GenrePage'
import { LikedPage } from './pages/LikedPage'
import { MixPage } from './pages/MixPage'
import { HomePage } from './pages/HomePage'
import { LibraryPage } from './pages/LibraryPage'
import { SearchPage } from './pages/SearchPage'
import { useDynamicColor } from './lib/dynamicColor'
import { useThemeMode } from './lib/theme'
import { toggleLike } from './stores/feedback'
import { toggleNowPlayingLyrics } from './stores/lyrics'
import { usePlayer } from './stores/player'
import { useSettings } from './stores/settings'
import { useUi } from './stores/ui'

/**
 * Pages and overlays that aren't on the first screen load as their own chunks, which keeps the start-up
 * script task short (the whole bundle ran as one ~60 ms task before the window showed). They are fetched
 * as soon as the app is idle, so opening one never waits on disk.
 */
const chunks = {
  stats: () => import('./pages/StatsPage'),
  settings: () => import('./pages/SettingsPage'),
  onboarding: () => import('./pages/OnboardingPage'),
  nowPlaying: () => import('./components/nowplaying/NowPlayingView'),
  wrapped: () => import('./components/wrapped/WrappedView')
}
const StatsPage = lazy(() => chunks.stats().then((m) => ({ default: m.StatsPage })))
const SettingsPage = lazy(() => chunks.settings().then((m) => ({ default: m.SettingsPage })))
const OnboardingPage = lazy(() => chunks.onboarding().then((m) => ({ default: m.OnboardingPage })))
const NowPlayingView = lazy(() => chunks.nowPlaying().then((m) => ({ default: m.NowPlayingView })))
const WrappedView = lazy(() => chunks.wrapped().then((m) => ({ default: m.WrappedView })))

function usePreloadChunks(): void {
  useEffect(() => {
    const id = requestIdleCallback(() => Object.values(chunks).forEach((load) => void load()), { timeout: 3000 })
    return () => cancelIdleCallback(id)
  }, [])
}

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** App-wide keyboard shortcuts (D56, D91); the shortcuts sheet (?) lists them (lib/shortcuts.ts). */
function useShortcuts(): void {
  const navigate = useNavigate()
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Ctrl+Shift+M: the mini player and back
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyM') {
        e.preventDefault()
        void window.resonance.window.setMini(!useUi.getState().mini)
        return
      }
      // the mini player shows no pages or overlays: keys that open them wait for the full window
      if (useUi.getState().mini && ((e.ctrlKey && e.key.toLowerCase() === 'k') || e.key === '?' || (!e.ctrlKey && e.key.toLowerCase() === 'f'))) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        navigate('/search')
        return
      }
      if (isTyping(e)) return
      // keys already handled by a widget (menus, sliders, dialogs) are not shortcuts; Now Playing is not such a dialog
      if (e.defaultPrevented || (e.target as HTMLElement).closest?.('[role="menu"],[role="dialog"]:not([data-np]),[role="alertdialog"],[role="listbox"]')) return
      const p = usePlayer.getState()
      const ui = useUi.getState()
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey
      if (e.key === 'Escape' && ui.nowPlaying) {
        ui.setNowPlaying(false)
        return
      }
      if (plain && e.key.toLowerCase() === 'f' && !e.shiftKey) {
        e.preventDefault()
        ui.setNowPlaying(!ui.nowPlaying)
        return
      }
      // L likes the playing song (brief; D56)
      if (plain && !e.shiftKey && e.code === 'KeyL') {
        e.preventDefault()
        const id = usePlayer.getState().currentId
        if (id != null) toggleLike(id)
        return
      }
      // Ctrl+L: plain L is "like" (brief; D56)
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyL') {
        e.preventDefault()
        if (ui.nowPlaying) toggleNowPlayingLyrics()
        else toggleLyricsPanel()
        return
      }
      if (e.key === '?' && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        ui.setShortcuts(true)
        return
      }
      if (plain && !e.shiftKey && e.key.toLowerCase() === 'm') {
        p.toggleMute()
        return
      }
      if (e.ctrlKey && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        const v = p.muted ? 0 : p.volume
        p.setVolume(Math.max(0, Math.min(1, Math.round((v + (e.key === 'ArrowUp' ? 0.05 : -0.05)) * 100) / 100)))
        return
      }
      if (e.code === 'Space') {
        // A button focused by keyboard keeps its own Space behaviour; one that only holds focus
        // because it was clicked (e.g. Next) must not swallow play/pause.
        const el = e.target as HTMLElement
        if (el instanceof HTMLButtonElement && el.matches(':focus-visible')) return
        e.preventDefault()
        if (el instanceof HTMLButtonElement) el.blur()
        if (!e.repeat) p.toggle()
      } else if (e.ctrlKey && e.key === 'ArrowRight') p.next()
      else if (e.ctrlKey && e.key === 'ArrowLeft') p.prev()
      else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        // seek ±5 s, Shift ±15 s (D24); sliders handle their own arrows
        if ((e.target as HTMLElement).closest('[role="slider"]')) return
        e.preventDefault()
        p.seekBy((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 15_000 : 5_000))
      } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        p.toggleShuffle()
      } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        p.cycleRepeat()
      }
      else if (e.altKey && e.key === 'ArrowLeft') navigate(-1)
      else if (e.altKey && e.key === 'ArrowRight') navigate(1)
    }
    window.addEventListener('keydown', onKey)
    // mouse back/forward buttons
    const onMouse = (e: MouseEvent): void => {
      if (e.button === 3) navigate(-1)
      if (e.button === 4) navigate(1)
    }
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  }, [navigate])
}

/** The app, and the Listen online view (D196) beside it in every layout, so its music never stops on a switch
 * of page or panel. */
function Shell() {
  return (
    <>
      <ShellBody />
      <ListenOnlineHost />
    </>
  )
}

function ShellBody() {
  const outlet = useOutlet()
  const location = useLocation()
  const onboarded = useSettings((s) => s.settings?.onboarded ?? true)
  useShortcuts()
  useDynamicColor()
  usePreloadChunks()
  const nowPlaying = useUi((s) => s.nowPlaying)
  const wrapped = useUi((s) => s.wrapped)
  const mini = useUi((s) => s.mini)
  useEffect(() => {
    let alive = true
    void window.resonance.window.isMini().then((m) => alive && useUi.setState({ mini: m }))
    const off = window.resonance.window.onMini((m) => useUi.setState({ mini: m, ...(m ? { nowPlaying: false, shortcuts: false } : {}) }))
    return () => {
      alive = false
      off()
    }
  }, [])

  if (mini) {
    return (
      <div className="h-full">
        <MiniPlayer />
        <Toaster />
      </div>
    )
  }

  if (!onboarded) {
    return (
      <div className="flex h-full flex-col bg-bg">
        <div className="drag h-11 shrink-0" />
        <div className="min-h-0 flex-1">
          <Suspense fallback={null}>
            <OnboardingPage />
          </Suspense>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-bg">
      <TopBar />
      <div className="flex min-h-0 flex-1 gap-2 px-2">
        <Sidebar />
        <main className="@container relative min-w-0 flex-1 overflow-hidden rounded-xl bg-elevated">
          <ScrollArea>
            <motion.div key={location.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
              <Suspense fallback={null}>{outlet}</Suspense>
            </motion.div>
          </ScrollArea>
        </main>
        <RightPanel />
      </div>
      <PlayerBar />
      <AnimatePresence>
        {nowPlaying && (
          <Suspense key="np" fallback={null}>
            <NowPlayingView />
          </Suspense>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {wrapped && (
          <Suspense key={`${wrapped.year}-${wrapped.month}`} fallback={null}>
            <WrappedView target={wrapped} />
          </Suspense>
        )}
      </AnimatePresence>
      <ShortcutsSheet />
      <PlaylistDialogs />
      <TagEditorDialog />
      <FreeDownloadsDialog />
      <GetSongDialog />
      <Toaster />
    </div>
  )
}

const router = createHashRouter([
  {
    element: <Shell />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/search', element: <SearchPage /> },
      { path: '/library/:tab?', element: <LibraryPage /> },
      { path: '/album/:id', element: <AlbumPage /> },
      { path: '/artist/:id', element: <ArtistPage /> },
      { path: '/genre/:id', element: <GenrePage /> },
      { path: '/liked', element: <LikedPage /> },
      { path: '/mix/:key', element: <MixPage /> },
      { path: '/playlist/:id', element: <PlaylistPage /> },
      { path: '/stats', element: <StatsPage /> },
      { path: '/settings', element: <SettingsPage /> },
      { path: '*', element: <HomePage /> }
    ]
  }
])

/** Applies the theme setting to <html data-theme>, following the OS when set to "system". */
function useTheme(): void {
  const theme = useSettings((s) => s.settings?.theme ?? 'dark')
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const apply = (): void => {
      const mode = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme
      document.documentElement.dataset.theme = mode
      useThemeMode.setState({ mode })
    }
    apply()
    if (theme !== 'system') return
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
}

export function App() {
  useTheme()
  return (
    <Tooltip.Provider delayDuration={500}>
      <RouterProvider router={router} />
    </Tooltip.Provider>
  )
}
