import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initLibrarySync } from './stores/library'
import { initDesktopBridge } from './audio/mediaSession'
import { initPlayer } from './stores/player'
import { initPlayerPersistence } from './stores/playerPersist'
import { initFeedback } from './stores/feedback'
import { initRecsQueue } from './stores/recs'
import { initPlaylists } from './stores/playlists'
import { initSettingsSync } from './stores/settings'

async function boot(): Promise<void> {
  // Settings first (theme, onboarding gate, volume), then the library streams in.
  await initSettingsSync()
  initPlayer()
  initLibrarySync()
  initFeedback()
  initPlaylists()
  initRecsQueue()
  initPlayerPersistence()
  initDesktopBridge()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

void boot()
