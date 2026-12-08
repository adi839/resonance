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
    env: { ...process.env, ELECTRON_RENDERER_URL: '', RESONANCE_TEST_INACTIVE: '1', ...env }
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

const errors = report.console.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'))
check('no renderer errors', errors.length === 0, errors.slice(0, 5))

report.durationMs = Date.now() - t0
await app.close()
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed — screenshots in .test-data/smoke`)
process.exit(failed ? 1 : 0)
