import { app } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CancellationToken, NsisUpdater, type ProgressInfo } from 'electron-updater'
import type { CancelToken, UpdaterLike } from './services/updates'

export interface UpdaterSetup {
  testing: boolean
  /**
   * Tests only (RESONANCE_UPDATE_URL): a local mock feed ("generic" provider), or `github` for a real check of a
   * packaged build. Tests never install: the installer run is written to update-install.json in the profile.
   */
  testFeed: string | undefined
  /**
   * Tests only (RESONANCE_UPDATE_AS): the version the updater takes this copy for, so a real check of a packaged
   * build can download the latest release (never installed).
   */
  pretendVersion?: string
}

/**
 * electron-updater (electron-builder's own updater, D213), set up for Resonance. The feed is the GitHub release
 * that resources/app-update.yml names (electron-builder writes it from `publish` in electron-builder.yml); the
 * installer is downloaded into %LOCALAPPDATA%\resonance-updater and accepted only when its size and SHA-512
 * match latest.yml. Nothing is downloaded or installed by itself here: UpdateService decides when.
 * Only an installed copy updates: a dev build or a folder that was never installed has nothing to replace.
 */
export function createUpdater(setup: UpdaterSetup): UpdaterLike | null {
  if (process.platform !== 'win32') return null
  const userData = app.getPath('userData')
  let updater: NsisUpdater
  if (setup.testing) {
    if (!setup.testFeed || (setup.testFeed === 'github' && !app.isPackaged)) return null
    // the test profile holds the updater's config; its cache goes where %LOCALAPPDATA% points (the smoke test
    // points it into .test-data)
    const config = join(userData, 'app-update.yml')
    writeFileSync(
      config,
      setup.testFeed === 'github'
        ? 'owner: adi839\nrepo: resonance\nprovider: github\nupdaterCacheDirName: resonance-updater-test\n'
        : `provider: generic\nurl: ${JSON.stringify(setup.testFeed)}\nupdaterCacheDirName: resonance-updater-test\n`
    )
    updater = new NsisUpdater()
    updater.forceDevUpdateConfig = true
    updater.updateConfigPath = config
    if (setup.pretendVersion) {
      const Version = updater.currentVersion.constructor as new (v: string) => typeof updater.currentVersion
      ;(updater as { currentVersion: typeof updater.currentVersion }).currentVersion = new Version(setup.pretendVersion)
    }
  } else {
    if (!app.isPackaged) return null
    // the NSIS installer leaves its uninstaller beside the app; without it this copy was never installed
    if (!existsSync(join(dirname(process.execPath), `Uninstall ${app.getName()}.exe`))) return null
    updater = new NsisUpdater()
  }
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowPrerelease = false
  updater.allowDowngrade = false
  // electron-updater sends a random id kept for this copy, for staged rollouts (which Resonance doesn't use):
  // sent blank, nothing tells one copy from another (D213)
  updater.requestHeaders = { 'x-user-staging-id': '' }
  // its notes go to the console only when something goes wrong
  updater.logger = {
    info: () => undefined,
    warn: (m: unknown) => console.warn('[updates]', m),
    error: (m: unknown) => console.warn('[updates]', m)
  }
  return {
    checkForUpdates: () => updater.checkForUpdates(),
    downloadUpdate: (token: CancelToken) => updater.downloadUpdate(token as CancellationToken),
    install: setup.testing
      ? (silent, relaunch) => {
          writeFileSync(join(userData, 'update-install.json'), JSON.stringify({ silent, relaunch }))
          return true
        }
      : (silent, relaunch) => updater.install(silent, relaunch),
    onProgress: (listener) => {
      updater.on('download-progress', (info: ProgressInfo) => listener(info.percent))
    }
  }
}

export function newCancelToken(): CancelToken {
  return new CancellationToken()
}
