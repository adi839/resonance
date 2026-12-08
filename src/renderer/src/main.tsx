import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initLibrarySync } from './stores/library'
import { initPlayer } from './stores/player'
import { initSettingsSync } from './stores/settings'

async function boot(): Promise<void> {
  // Settings first (theme, onboarding gate, volume), then the library streams in.
  await initSettingsSync()
  initPlayer()
  initLibrarySync()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

void boot()
