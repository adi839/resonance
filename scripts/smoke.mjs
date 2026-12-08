#!/usr/bin/env node
/**
 * End-to-end smoke test of the built app (run `npm run build` and `npm run fixtures` first).
 * Launches Electron with an isolated profile pointed at fixtures/library, waits for the scan,
 * screenshots every main view, plays/seeks/skips, and exercises the folder watcher.
 * Screenshots and a JSON report land in .test-data/smoke/.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const electronPath = require('electron')
const library = join(root, 'fixtures', 'library')
const outDir = join(root, '.test-data', 'smoke')
const profile = join(root, '.test-data', 'profile')
const onboardingProfile = join(root, '.test-data', 'profile-onboarding')

if (!existsSync(join(root, 'out', 'main', 'index.js'))) throw new Error('Run `npm run build` first')
if (!existsSync(library)) throw new Error('Run `npm run fixtures` first')

rmSync(outDir, { recursive: true, force: true })
rmSync(profile, { recursive: true, force: true })
rmSync(onboardingProfile, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const report = { checks: [], console: [], data: {} }
let failed = 0
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail })
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, timeout = 15000, step = 200) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last) return last
    await sleep(step)
  }
  return last
}

async function launch(env) {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [root],
    cwd: root,
    env: { ...process.env, ELECTRON_RENDERER_URL: '', RESONANCE_TEST_INACTIVE: '1', RESONANCE_TEST_HOOKS: '1', ...env }
  })
  const win = await app.firstWindow()
  win.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') report.console.push(`[${m.type()}] ${m.text()}`)
  })
  win.on('pageerror', (e) => report.console.push(`[pageerror] ${e.message}`))
  await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
  await win.waitForLoadState('domcontentloaded')
  return { app, win }
}

const shot = (win, name) => win.screenshot({ path: join(outDir, `${name}.png`) })
const go = async (win, hash) => {
  await win.evaluate((h) => (location.hash = h), hash)
  await sleep(700)
}

/* ───────── 1. First run (onboarding) ───────── */
{
  const { app, win } = await launch({ RESONANCE_USER_DATA: onboardingProfile })
  const heading = await win.getByRole('heading', { name: 'Welcome to Resonance' }).waitFor({ timeout: 10000 }).then(() => true, () => false)
  check('first run shows onboarding', heading)
  await sleep(500)
  await shot(win, '00-onboarding')
  await app.close()
}

/* ───────── 2. Library with fixtures ───────── */
const t0 = Date.now()
const { app, win } = await launch({ RESONANCE_USER_DATA: profile, RESONANCE_TEST_FOLDERS: library })

const scan = await until(
  () => win.evaluate(async () => {
    const s = await window.resonance.library.getScanStatus()
    return !s.running && s.finishedAt ? s : null
  }),
  60000,
  250
)
check('scan finishes', scan, scan ? { added: scan.added, ms: scan.finishedAt - scan.startedAt } : 'timeout')
report.data.scan = scan

const lib = await win.evaluate(async () => {
  const api = window.resonance
  const page = await api.library.getTracks(0, 5000)
  const [albums, artists, genres, folders] = await Promise.all([api.library.getAlbums(), api.library.getArtists(), api.library.getGenres(), api.folders.list()])
  return { tracks: page.rows, albums, artists, genres, folders }
})
report.data.albums = lib.albums.map((a) => ({ title: a.title, artist: a.artist, tracks: a.trackCount, year: a.year, compilation: a.isCompilation, cover: !!a.coverHash, palette: a.palette?.vibrant ?? null }))
report.data.artists = lib.artists.map((a) => `${a.name} (${a.trackCount}/${a.albumCount}) img=${!!a.coverHash}`)
report.data.genres = lib.genres.map((g) => `${g.name} (${g.trackCount})`)
report.data.tracks = lib.tracks.map((t) => ({ title: t.title, artist: t.artist, album: t.album, no: t.trackNo, disc: t.discNo, dur: Math.round(t.durationMs / 1000), codec: t.codec, playable: t.playable, cover: !!t.coverHash, rg: t.rgTrackGain }))

const byTitle = (title) => lib.tracks.find((t) => t.title === title)
const album = (title) => lib.albums.find((a) => a.title === title)
check('all 25 audio files indexed', lib.tracks.length === 25, lib.tracks.length)
check('every track has a duration', lib.tracks.every((t) => t.durationMs > 5000), lib.tracks.filter((t) => !(t.durationMs > 5000)).map((t) => t.title))
check('embedded MP3 cover', !!album('Neon Coast')?.coverHash)
check('embedded FLAC cover', !!album('Glass Gardens')?.coverHash)
check('embedded M4A cover', !!album('Paper Satellites')?.coverHash)
check('folder.jpg cover (OGG)', !!album('Field Recordings')?.coverHash)
check('cover.jpg cover (Opus)', !!album('Opus Nights')?.coverHash)
check('palette extracted', !!album('Neon Coast')?.palette?.vibrant, album('Neon Coast')?.palette)
check('band name with & kept whole', lib.artists.some((a) => a.name === 'Kito & Mara') && !lib.artists.some((a) => a.name === 'Kito' || a.name === 'Mara'))
const nd = byTitle('Night Drive (feat. Lumen)') ?? byTitle('Night Drive')
check('feat. credit links featured artist', nd && nd.artistIds.length === 2, nd && { title: nd.title, artist: nd.artist, ids: nd.artistIds })
check('multi-disc album', album('Glass Gardens')?.trackCount === 4 && new Set(lib.tracks.filter((t) => t.album === 'Glass Gardens').map((t) => t.discNo)).size === 2)
check('multi-genre split', lib.genres.some((g) => g.name === 'Ambient') && lib.genres.some((g) => g.name === 'Electronic'))
const comp = album('Summer Selection')
check('compilation → Various Artists', comp && comp.isCompilation && comp.artist === 'Various Artists' && comp.trackCount === 3, comp && { artist: comp.artist, compilation: comp.isCompilation, n: comp.trackCount })
check('diacritics preserved', lib.artists.some((a) => a.name === 'Mireille Ébène'))
check('WAV RIFF INFO tags read', byTitle('Sketch One')?.artist === 'Lumen')
const ghost = byTitle('Midnight Static')
check('filename fallback: "03 - Artist - Title"', ghost?.artist === 'Ghost Artist' && ghost?.trackNo === 3, ghost && { artist: ghost.artist, no: ghost.trackNo })
check('filename fallback: junk + YouTube id stripped', !!byTitle('Signal Fade'), lib.tracks.filter((t) => t.path.includes('Signal')).map((t) => t.title))
check('filename fallback: "Artist - Title"', byTitle('Afterglow')?.artist === 'Lumen')
check('ReplayGain read', byTitle('Arrival')?.rgTrackGain != null, byTitle('Arrival')?.rgTrackGain)
check('ALAC flagged unplayable', byTitle('Quiet Room')?.playable === false)
check('"The" sort name', lib.artists.find((a) => a.name === 'The Low Hum')?.sortName?.toLowerCase().startsWith('low hum'))

/* Screens */
const uiReady = await until(() => win.evaluate(() => document.body.innerText.includes('Recently added') || null), 1500, 100)
check('UI shows the library within 1.5 s of scan end', uiReady)
await sleep(600)
await shot(win, '01-home')
for (const tab of ['albums', 'songs', 'artists', 'genres', 'folders']) {
  await go(win, `#/library/${tab}`)
  await shot(win, `02-library-${tab}`)
}
await go(win, `#/library/folders?path=${encodeURIComponent(library)}`)
await shot(win, '03-folder-browse')
const neon = album('Neon Coast')
await go(win, `#/album/${neon.id}`)
await shot(win, '04-album')
await go(win, `#/album/${album('Glass Gardens').id}`)
await shot(win, '05-album-multidisc')
const kito = lib.artists.find((a) => a.name === 'Kito & Mara')
await go(win, `#/artist/${kito.id}`)
await shot(win, '06-artist')
await go(win, '#/search?q=ebene')
await shot(win, '07-search-diacritics')
const searchHit = await win.getByText('Mireille Ébène').first().isVisible().catch(() => false)
check('search ignores diacritics ("ebene")', searchHit)
await go(win, `#/genre/${lib.genres[0].id}`)
await shot(win, '08-genre')
await go(win, '#/settings')
await shot(win, '09-settings')

/* Playback */
await go(win, `#/album/${neon.id}`)
await win.getByRole('button', { name: `Play ${neon.title}` }).first().click()
const playing = await until(() => win.evaluate(() => {
  const p = window.__resonanceDebug.player()
  return p.isPlaying && p.positionMs > 400 ? p : null
}), 8000)
check('plays an album', playing, playing ?? (await win.evaluate(() => window.__resonanceDebug.player())))
await shot(win, '10-playing')

// seek through the real slider (exercises HTTP Range on the media protocol)
// (role=slider is the thumb; click the track/root instead)
const slider = win.locator('span[aria-label="Seek"]:not([role="slider"])').first()
const box = await slider.boundingBox()
if (box) {
  await win.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2)
  const sought = await until(() => win.evaluate(() => {
    const p = window.__resonanceDebug.player()
    return p.positionMs > 15000 ? p : null
  }), 5000)
  check('seek to 60% via slider', sought, sought ?? (await win.evaluate(() => window.__resonanceDebug.player())))
} else check('seek slider present', false)

const before = await win.evaluate(() => window.__resonanceDebug.player().currentId)
await win.getByRole('button', { name: 'Next' }).click()
const skipped = await until(() => win.evaluate((b) => {
  const p = window.__resonanceDebug.player()
  return p.currentId !== b && p.isPlaying ? p : null
}, before), 5000)
check('next track', skipped, skipped)

await win.keyboard.press('Space')
await sleep(400)
check('space pauses', !(await win.evaluate(() => window.__resonanceDebug.player().isPlaying)))

// formats: play one of each container directly
for (const title of ['Moss', 'Static Bloom', 'Harbour Fog', 'Café Noir', 'Sketch One']) {
  const tr = byTitle(title)
  const ok = await win.evaluate(async (id) => {
    const a = new Audio(`resonance://media/${id}`)
    a.muted = true
    try {
      await a.play()
      await new Promise((r) => setTimeout(r, 600))
      const t = a.currentTime
      a.pause()
      return t > 0.2
    } catch (e) {
      return String(e)
    }
  }, tr.id)
  check(`decodes ${tr.codec} (${title})`, ok === true, ok === true ? undefined : ok)
}

/* Watcher: add then remove a file */
const watchDir = join(library, 'Watcher Test')
mkdirSync(watchDir, { recursive: true })
const newFile = join(watchDir, 'Lumen - Watcher Song.mp3')
copyFileSync(join(library, 'Loose', 'Lumen - Afterglow.mp3'), newFile)
const added = await until(() => win.evaluate(async () => {
  const p = await window.resonance.library.getTracks(0, 5000)
  return p.rows.find((t) => t.title === 'Watcher Song') ?? null
}), 20000, 500)
check('watcher picks up a new file', added, added ? 'indexed' : 'not seen within 20 s')
const uiSaw = await until(() => win.evaluate(() => document.body.innerText.includes('Watcher Song') || null), 6000).catch(() => null)
await go(win, '#/library/songs')
await shot(win, '11-after-watch-add')
unlinkSync(newFile)
rmSync(watchDir, { recursive: true, force: true })
const removed = await until(() => win.evaluate(async () => {
  const p = await window.resonance.library.getTracks(0, 5000)
  return !p.rows.some((t) => t.title === 'Watcher Song')
}), 20000, 500)
check('watcher removes a deleted file', removed)
report.data.uiSawWatcherSong = !!uiSaw

/* Theme */
await win.evaluate(() => window.resonance.settings.set({ theme: 'light' }))
await go(win, `#/album/${neon.id}`)
await shot(win, '12-light-theme')
await win.evaluate(() => window.resonance.settings.set({ theme: 'dark' }))

/* ───────── 3. M2: queue, shuffle, repeat, gapless, Windows integration ───────── */
const P = () => win.evaluate(() => window.__resonanceDebug.player())
const store = (fn, ...args) => win.evaluate(([f, a]) => new Function('s', 'args', `return (${f})(s, args)`)(window.__resonanceDebug.store.getState(), a), [fn.toString(), args])
const desktop = () => app.evaluate(() => globalThis.__resonance.desktop.debug())
const glass = album('Glass Gardens')
const glassTracks = lib.tracks.filter((t) => t.album === 'Glass Gardens').sort((a, b) => (a.discNo - b.discNo) || (a.trackNo - b.trackNo))

// double-click a row → that track plays in album order
await go(win, `#/album/${glass.id}`)
await win.locator(`[role="row"][data-track-id="${glassTracks[1].id}"]`).dblclick()
const dbl = await until(async () => { const p = await P(); return p.currentId === glassTracks[1].id && p.isPlaying ? p : null }, 6000)
check('double-click plays that row', dbl, dbl ?? (await P()))

// shuffle on keeps the current track and puts it first; off restores album order from it
await win.getByRole('button', { name: 'Enable shuffle' }).click()
await sleep(200)
let p1 = await P()
const curIdx = glassTracks.findIndex((t) => t.id === p1.currentId)
check('shuffle on keeps the current track first', p1.shuffle && p1.currentId === glassTracks[1].id && p1.order[0] === curIdx && p1.cursor === 0 && new Set(p1.order).size === glassTracks.length, { order: p1.order, cursor: p1.cursor })
await win.getByRole('button', { name: 'Disable shuffle' }).click()
await sleep(200)
p1 = await P()
check('shuffle off returns to album order from the current track', !p1.shuffle && p1.order.join() === '0,1,2,3' && p1.cursor === 1 && p1.currentId === glassTracks[1].id, { order: p1.order, cursor: p1.cursor })

// repeat cycles off → all → one → off
const repeats = []
for (const label of ['Enable repeat', 'Enable repeat one', 'Disable repeat']) {
  await win.getByRole('button', { name: label }).click()
  await sleep(120)
  repeats.push((await P()).repeat)
}
check('repeat cycles all → one → off', repeats.join() === 'all,one,off', repeats)

// prev: restarts after 3 s, goes back before
await store((s) => s.seek(8000))
await sleep(300)
await win.getByRole('button', { name: 'Previous' }).click()
await sleep(400)
p1 = await P()
check('previous after 3 s restarts the track', p1.currentId === glassTracks[1].id && p1.positionMs < 2500, { id: p1.currentId, pos: Math.round(p1.positionMs) })
await win.getByRole('button', { name: 'Previous' }).click()
await sleep(400)
p1 = await P()
check('previous within 3 s goes to the previous track', p1.currentId === glassTracks[0].id, { id: p1.currentId })

// right-click → Add to queue / Play next, with a toast
const neonTracks = lib.tracks.filter((t) => t.album === 'Neon Coast').sort((a, b) => a.trackNo - b.trackNo)
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[2].id}"]`).click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Add to queue' }).click()
const toastSeen = await win.getByText('Added to queue').first().isVisible().catch(() => false)
await win.locator(`[role="row"][data-track-id="${neonTracks[3].id}"]`).click({ button: 'right' })
await sleep(350)
await shot(win, '13-context-menu')
await win.getByRole('menuitem', { name: 'Play next' }).click()
await sleep(200)
p1 = await P()
check('context menu: play next goes first, add to queue goes last', p1.priority.join() === `${neonTracks[3].id},${neonTracks[2].id}`, p1.priority)
check('toast confirms "Added to queue"', toastSeen)

// queue panel shows both layers; drag the second queued song above the first
await win.getByRole('button', { name: 'Queue', exact: true }).click()
await win.getByText('Next in queue').waitFor({ timeout: 4000 }).catch(() => {})
await sleep(400)
await shot(win, '14-queue-panel')
const panelText = await win.locator('aside[aria-label="Queue"]').innerText().catch(() => '')
check('queue panel shows now playing, next in queue and next from the album', panelText.includes('Now playing') && panelText.includes('Next in queue') && panelText.includes('Next from: Glass Gardens'), panelText.slice(0, 200))
const grips = win.locator('aside[aria-label="Queue"] [data-uid]')
const g2 = await grips.nth(1).boundingBox()
const g1 = await grips.nth(0).boundingBox()
if (g1 && g2) {
  await win.mouse.move(g2.x + 120, g2.y + g2.height / 2)
  await win.mouse.down()
  for (let i = 1; i <= 12; i++) await win.mouse.move(g2.x + 120, g2.y + g2.height / 2 - (i * (g2.y - g1.y + 20)) / 12)
  await win.mouse.up()
  await sleep(500)
}
p1 = await P()
check('drag to reorder the queue', p1.priority.join() === `${neonTracks[2].id},${neonTracks[3].id}`, p1.priority)
// remove one with its ✕, then clear
await win.locator('aside[aria-label="Queue"] [aria-label="Remove from queue"]').first().click({ force: true })
await sleep(200)
const afterRemove = (await P()).priority
await store((s) => s.addToQueue([1, 2]))
await win.getByRole('button', { name: 'Clear queue' }).click()
await sleep(200)
check('remove from queue, then clear queue', afterRemove.length === 1 && (await P()).priority.length === 0, { afterRemove })

// unplayable files in the queue are skipped
const alac = byTitle('Quiet Room')
await store((s, [a, b]) => s.addToQueue([a, b]), alac.id, neonTracks[0].id)
await win.getByRole('button', { name: 'Next' }).click()
await sleep(500)
p1 = await P()
check('unplayable (ALAC) queue item is skipped', p1.currentId === neonTracks[0].id, { current: p1.currentId })

// keyboard: → seeks +5 s, Ctrl+S toggles shuffle
await store((s) => s.seek(4000))
await sleep(300)
const posA = (await P()).positionMs
await win.locator('body').press('ArrowRight')
await sleep(300)
const posB = (await P()).positionMs
await win.keyboard.press('Control+s')
await sleep(150)
const shufKey = (await P()).shuffle
await win.keyboard.press('Control+s')
check('→ seeks 5 s forward, Ctrl+S toggles shuffle', posB - posA > 4000 && posB - posA < 6500 && shufKey === true, { delta: Math.round(posB - posA), shufKey })

// gapless: the next track is pre-loaded on the standby deck and takes over without a load
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).dblclick()
// (it may already be playing: double-click restarts it, so wait for the reload to finish)
await until(async () => { const p = await P(); return p.isPlaying && p.engine.activeTrack === neonTracks[0].id && p.durationMs > 0 && p.positionMs < 3000 }, 5000)
const dur = (await P()).durationMs
await store((s, [d]) => s.seek(d - 3000), dur)
const armed = await until(async () => { const p = await P(); return p.engine.standbyTrack === neonTracks[1].id && p.engine.standbyReady >= 3 ? p.engine : null }, 3000, 100)
const deckBefore = (await P()).engine.active
const handed = await until(async () => { const p = await P(); return p.currentId === neonTracks[1].id && p.isPlaying ? p : null }, 6000, 50)
check('gapless: next track pre-armed on the standby deck', armed, armed ?? (await P()).engine)
check('gapless: standby deck takes over at the end', handed && handed.engine.active !== deckBefore && handed.history.at(-1) === neonTracks[0].id, handed?.engine)

// Windows media flyout metadata + taskbar buttons + tray (state reported to main)
await sleep(800)
const media = await win.evaluate(() => window.__resonanceDebug.media())
check('media session metadata and artwork', media.title === neonTracks[1].title && media.state === 'playing' && media.artwork?.startsWith('data:image/'), media)
const d1 = await until(async () => { const d = await desktop(); return d.snapshot.trackId === neonTracks[1].id ? d : null }, 3000)
check('taskbar buttons and tray follow the player', d1 && d1.tray && d1.thumbar.map((b) => b.tooltip).join() === 'Previous,Pause,Next' && d1.thumbar.every((b) => !b.disabled), d1)
await app.evaluate(() => globalThis.__resonance.desktop.pressThumbar('Next'))
const viaThumb = await until(async () => { const p = await P(); return p.currentId === neonTracks[2].id ? p : null }, 3000)
check('taskbar "Next" button skips', viaThumb, (await P()).currentId)
await app.evaluate(() => globalThis.__resonance.desktop.pressThumbar('Pause'))
await until(async () => !(await P()).isPlaying, 3000)
const d2 = await until(async () => { const d = await desktop(); return d.thumbar[1]?.tooltip === 'Play' ? d : null }, 3000)
check('taskbar "Pause" pauses and the button turns into Play', d2 && !(await P()).isPlaying, d2?.thumbar)

// state to restore: shuffled album, one queued song, paused at ~12 s
await go(win, `#/album/${glass.id}`)
await win.locator(`[role="row"][data-track-id="${glassTracks[2].id}"]`).dblclick()
await until(async () => (await P()).isPlaying, 4000)
await win.getByRole('button', { name: 'Enable shuffle' }).click()
await store((s, [id]) => s.addToQueue([id]), neonTracks[3].id)
await store((s) => s.seek(12000))
await sleep(400)
await win.keyboard.press('Space')
await sleep(400)
// changes made just before closing (inside the 1 s save debounce, no pause event): only the close-time save carries them
await store((s, [id]) => s.addToQueue([id]), neonTracks[0].id)
await store((s) => s.seek(15000))
await sleep(150)
const savedState = await P()

/* Close the window like a user (✕): the renderer gets a final save before it goes away */
const closed = new Promise((r) => app.once('close', r))
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
await Promise.race([closed, sleep(10000)])

/* ───────── 4. Restart: state comes back, paused ───────── */
{
  const { app: app2, win: win2 } = await launch({ RESONANCE_USER_DATA: profile, RESONANCE_TEST_FOLDERS: library })
  const P2 = () => win2.evaluate(() => window.__resonanceDebug.player())
  const restored = await until(async () => { const p = await P2(); return p.currentId != null && p.durationMs > 0 ? p : null }, 15000, 200)
  await sleep(800)
  const r = await P2()
  check('restores the current track, paused', r.currentId === savedState.currentId && !r.isPlaying, { saved: savedState.currentId, restored: r.currentId, playing: r.isPlaying })
  check('restores the position', Math.abs(r.positionMs - savedState.positionMs) < 1500, { saved: Math.round(savedState.positionMs), restored: Math.round(r.positionMs) })
  check('restores the queue, shuffle order and settings', r.shuffle && r.order.join() === savedState.order.join() && r.cursor === savedState.cursor && r.priority.join() === savedState.priority.join() && r.history.length === savedState.history.length, { order: [savedState.order, r.order], priority: [savedState.priority, r.priority] })
  void restored
  await shot(win2, '15-restored')

  // close to tray: the window hides, the app keeps running
  await win2.evaluate(() => window.resonance.settings.set({ ui: { closeToTray: true } }))
  await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await sleep(500)
  const hidden = await app2.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return w && !w.isDestroyed() && !w.isVisible()
  })
  check('close to tray hides the window instead of quitting', hidden)
  await win2.evaluate(() => window.resonance.settings.set({ ui: { closeToTray: false } }))

  const errors = report.console.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'))
  check('no renderer errors', errors.length === 0, errors.slice(0, 5))
  report.durationMs = Date.now() - t0
  await app2.close()
}

writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed — screenshots in .test-data/smoke`)
process.exit(failed ? 1 : 0)
