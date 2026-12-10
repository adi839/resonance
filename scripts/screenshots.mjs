#!/usr/bin/env node
/**
 * README screenshots (docs/screenshots/*.png), taken from the test library.
 * Run `npm run fixtures`, `npm run build` and `npm run smoke` first: this reuses the profile the smoke test
 * leaves behind (history, likes, playlists), so the pages have something to show.
 * The app stays offline: LRCLIB points at a closed local port, and the other online services are off in
 * test mode (D138, D172).
 */
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const profile = join(root, '.test-data', 'profile')
const outDir = join(root, 'docs', 'screenshots')
if (!existsSync(join(root, 'out', 'main', 'index.js'))) throw new Error('Run `npm run build` first')
if (!existsSync(join(profile, 'resonance.db'))) throw new Error('Run `npm run smoke` first: the screenshots use its profile')
mkdirSync(outDir, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await electron.launch({
  executablePath: require('electron'),
  args: [root],
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RENDERER_URL: '',
    RESONANCE_USER_DATA: profile,
    RESONANCE_TEST_INACTIVE: '1',
    RESONANCE_TEST_HOOKS: '1',
    RESONANCE_LRCLIB_URL: 'http://127.0.0.1:9/',
    RESONANCE_ONLINE_DELAY_MS: '3600000',
    RESONANCE_ANALYSIS_DELAY_MS: '3600000'
  }
})
const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')
const VIEW = { width: 1360, height: 860 }
await win.setViewportSize(VIEW)
await win.waitForSelector('[data-testid="sidebar-playlist"]', { timeout: 20000 })

const store = (fn, ...args) => win.evaluate(([f, a]) => new Function('s', 'args', `return (${f})(s, args)`)(window.__resonanceDebug.store.getState(), a), [fn.toString(), args])
const go = async (hash) => {
  await win.evaluate((h) => (location.hash = h), hash)
  await sleep(1200)
}
/** no toast, no hover, nothing still animating in */
const settle = async () => {
  await win.mouse.move(VIEW.width - 8, VIEW.height / 2)
  await win.waitForFunction(() => !document.querySelector('[role="status"][aria-live="polite"] > *'), null, { timeout: 10000 }).catch(() => {})
  await sleep(500)
}
const shot = async (name, opts = {}) => {
  await settle()
  await win.screenshot({ path: join(outDir, `${name}.png`), ...opts })
  console.log(`docs/screenshots/${name}.png`)
}

// friendlier names than the test imports
await win.evaluate(async () => {
  const api = window.resonance.playlists
  const names = { exportify: 'Late Night Drive', 'old player': 'Sunday Morning' }
  for (const p of await api.list()) if (names[p.name]) await api.update(p.id, { name: names[p.name] })
  // an empty smart playlist makes a dull sidebar
  for (const p of await api.list()) if (p.kind === 'smart' && p.trackCount === 0) await api.delete(p.id)
  if (!(await api.list()).some((p) => p.name === 'New this month')) {
    await api.create({ kind: 'smart', name: 'New this month', rules: { match: 'all', rules: [{ field: 'added', op: 'inLast', value: 30 }], limit: null, sort: 'added', desc: true } })
  }
})

const lib = await win.evaluate(async () => (await window.resonance.library.getTracks(0, 5000)).rows)
const albumTracks = (title) => lib.filter((t) => t.album === title).sort((a, b) => a.discNo - b.discNo || a.trackNo - b.trackNo)
const neon = albumTracks('Neon Coast')
const albums = await win.evaluate(() => window.resonance.library.getAlbums())
const neonAlbum = albums.find((a) => a.title === 'Neon Coast')

// a song from Neon Coast, paused a few seconds in: the player bar and the album page take its colours
await store((s, [ids]) => s.playContext({ type: 'album', id: 'shots', name: 'Neon Coast', trackIds: ids }, 1), neon.map((t) => t.id))
await sleep(1500)
await store((s) => s.seek(9000))
await sleep(400)
await store((s) => s.pause())

await go('#/')
await shot('home')

await go(`#/album/${neonAlbum.id}`)
await shot('album')

const roadTrip = (await win.evaluate(() => window.resonance.playlists.list())).find((p) => p.name === 'Road Trip')
await go(`#/playlist/${roadTrip.id}`)
await shot('playlist')

// Now Playing with synced lyrics: "Moss" has an .lrc file next to it
const moss = lib.find((t) => t.title === 'Moss')
await store((s, [id]) => s.playContext({ type: 'queue', id: 'shots-lyrics', name: 'Moss', trackIds: [id] }, 0), moss.id)
await sleep(1500)
await store((s) => s.seek(9500))
await sleep(1200)
await store((s) => s.pause())
await go('#/')
await win.getByRole('button', { name: 'Full-screen Now Playing (F)' }).last().click()
await sleep(2000)
await shot('now-playing')
await win.keyboard.press('Escape')
await sleep(800)

// the equalizer, with a preset on (put back afterwards)
const before = await win.evaluate(() => window.resonance.settings.get().then((s) => s.playback))
await win.evaluate(() => window.resonance.settings.set({ playback: { eqEnabled: true, eqPreset: 'rock', eqBands: [4.5, 3.5, 2, 0.5, -1, -1, 0.5, 2, 3.5, 4.5] } }))
await go('#/settings')
const playback = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Playback', exact: true }) })
await playback.evaluate((el) => el.scrollIntoView({ block: 'start' }))
await sleep(400)
const box = await playback.boundingBox()
// a little room around the section, so controls at its edge aren't cut
await shot('settings-playback', { clip: { x: box.x - 24, y: box.y + 12, width: Math.min(VIEW.width - box.x + 24, box.width + 64), height: Math.min(VIEW.height - box.y - 12, box.height) } })
await win.evaluate((p) => window.resonance.settings.set({ playback: { eqEnabled: p.eqEnabled, eqPreset: p.eqPreset, eqBands: p.eqBands } }), before)

// the mini player, back on the song from Neon Coast
await store((s, [ids]) => s.playContext({ type: 'album', id: 'shots', name: 'Neon Coast', trackIds: ids }, 2), neon.map((t) => t.id))
await sleep(1500)
await store((s) => s.seek(12000))
await sleep(400)
await store((s) => s.pause())
await go('#/')
await win.getByTestId('mini-open').click()
await win.getByTestId('mini-player').waitFor({ timeout: 5000 })
await sleep(800)
const mini = await app.evaluate(() => globalThis.__resonance.mini.debug())
await win.setViewportSize({ width: mini.bounds.width, height: mini.bounds.height - 32 })
await sleep(600)
await shot('mini-player')
await win.getByTestId('mini-back').click()
await sleep(800)

await app.close()
