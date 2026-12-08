import { motion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { useEffect } from 'react'
import { createHashRouter, RouterProvider, useLocation, useNavigate, useOutlet } from 'react-router'
import { Toaster } from './components/common/Toaster'
import { PlayerBar } from './components/layout/PlayerBar'
import { RightPanel } from './components/layout/RightPanel'
import { ScrollArea } from './components/layout/ScrollArea'
import { Sidebar } from './components/layout/Sidebar'
import { TopBar } from './components/layout/TopBar'
import { AlbumPage } from './pages/AlbumPage'
import { ArtistPage } from './pages/ArtistPage'
import { GenrePage } from './pages/GenrePage'
import { HomePage } from './pages/HomePage'
import { LibraryPage } from './pages/LibraryPage'
import { OnboardingPage } from './pages/OnboardingPage'
import { SearchPage } from './pages/SearchPage'
import { SettingsPage } from './pages/SettingsPage'
import { StatsPage } from './pages/StatsPage'
import { usePlayer } from './stores/player'
import { useSettings } from './stores/settings'

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
}

/** App-wide keyboard shortcuts (M2 adds the full set + a shortcuts sheet). */
function useShortcuts(): void {
  const navigate = useNavigate()
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        navigate('/search')
        return
      }
      if (isTyping(e)) return
      // keys already handled by a widget (menus, sliders, dialogs) are not shortcuts
      if (e.defaultPrevented || (e.target as HTMLElement).closest?.('[role="menu"],[role="dialog"],[role="listbox"]')) return
      const p = usePlayer.getState()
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

function Shell() {
  const outlet = useOutlet()
  const location = useLocation()
  const onboarded = useSettings((s) => s.settings?.onboarded ?? true)
  useShortcuts()

  if (!onboarded) {
    return (
      <div className="flex h-full flex-col bg-bg">
        <div className="drag h-11 shrink-0" />
        <div className="min-h-0 flex-1">
          <OnboardingPage />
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
              {outlet}
            </motion.div>
          </ScrollArea>
        </main>
        <RightPanel />
      </div>
      <PlayerBar />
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
      document.documentElement.dataset.theme = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme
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
