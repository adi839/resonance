#!/usr/bin/env node
/**
 * Scale check against fixtures/bulk (make it with `npm run fixtures -- --bulk 3000`):
 * scan throughput, time until the UI shows the library, renderer long tasks (main-thread blocking)
 * during the scan and while scrolling the full song list, plus a rescan with nothing changed.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const bulk = join(root, 'fixtures', 'bulk')
const profile = join(root, '.test-data', 'profile-scale')
const outDir = join(root, '.test-data', 'scale')
if (!existsSync(bulk)) throw new Error('Run `npm run fixtures -- --bulk 3000` first')
rmSync(profile, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const t0 = Date.now()
const app = await electron.launch({
  executablePath: require('electron'),
  args: [root],
  cwd: root,
  // lyrics lookups (if a view asks) go to a closed local port, never the real LRCLIB
  env: { ...process.env, ELECTRON_RENDERER_URL: '', RESONANCE_TEST_INACTIVE: '1', RESONANCE_TEST_HOOKS: '1', RESONANCE_LRCLIB_URL: 'http://127.0.0.1:9', RESONANCE_USER_DATA: profile, RESONANCE_TEST_FOLDERS: bulk }
})
app.process().stdout.on('data', (d) => {
  for (const line of String(d).split(/\r?\n/)) if (line.includes('[scanner]')) console.log(line.trim())
})
const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')
if (process.env.SCAN_ONLY) {
  for (;;) {
    const s = await win.evaluate(() => window.resonance.library.getScanStatus())
    if (!s.running && s.finishedAt) break
    await sleep(250)
  }
  await sleep(300)
  await app.close()
  process.exit(0)
}
await win.evaluate(() => {
  window.__longTasks = []
  window.__blocking = []
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__longTasks.push({ at: e.startTime, ms: Math.round(e.duration) }))).observe({ type: 'longtask', buffered: true })
  // long animation frames say which script blocked (long tasks carry no attribution)
  new PerformanceObserver((l) =>
    l.getEntries().forEach((e) => {
      if (e.blockingDuration < 1) return
      window.__blocking.push({ at: e.startTime, ms: Math.round(e.duration), scripts: e.scripts.map((s) => `${Math.round(s.duration)}ms ${s.invoker} ${(s.sourceURL || '').split('/').pop()}:${s.sourceCharPosition}`) })
    })
  ).observe({ type: 'long-animation-frame', buffered: true })
})
/** Long tasks since the last call, split at the first contentful paint: before it is app start-up (the first render), not the scan. */
const takeLongTasks = () =>
  win.evaluate(() => {
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0
    const all = window.__longTasks.splice(0)
    const blocking = window.__blocking.splice(0).filter((f) => f.at >= fcp)
    return { startup: all.filter((t) => t.at < fcp).map((t) => t.ms), after: all.filter((t) => t.at >= fcp).map((t) => t.ms), blocking }
  })

let scan
for (;;) {
  scan = await win.evaluate(() => window.resonance.library.getScanStatus())
  if (!scan.running && scan.finishedAt) break
  await sleep(250)
}
const scanMs = scan.finishedAt - scan.startedAt
const firstTasks = await takeLongTasks()
const startupTasks = firstTasks.startup
const duringScan = firstTasks.after
if (firstTasks.blocking.length) console.log('blocking frames during scan', JSON.stringify(firstTasks.blocking, null, 1))

// time until the songs count is visible in the sidebar
const tUi = Date.now()
await win.waitForFunction((n) => document.body.innerText.replace(/\s+/g, '').includes(`Songs${n}Albums`), scan.added, { timeout: 30000 })
const uiMs = Date.now() - tUi

await win.evaluate(() => (location.hash = '#/library/songs'))
await sleep(800)
const rows = await win.evaluate(() => document.querySelectorAll('[role=row][aria-rowindex]').length)
// scroll the whole list in steps
const scrollStats = await win.evaluate(async () => {
  const el = document.querySelector('main .scroll-overlay')
  const frames = []
  let last = performance.now()
  for (let y = 0; y < el.scrollHeight; y += 900) {
    el.scrollTop = y
    await new Promise((r) => requestAnimationFrame(r))
    const now = performance.now()
    frames.push(now - last)
    last = now
  }
  frames.sort((a, b) => a - b)
  return { steps: frames.length, p50: Math.round(frames[Math.floor(frames.length / 2)]), p95: Math.round(frames[Math.floor(frames.length * 0.95)]), max: Math.round(frames[frames.length - 1]) }
})
await win.screenshot({ path: join(outDir, 'songs-scrolled.png') })
const duringScroll = (await takeLongTasks()).after

await win.evaluate(() => (location.hash = '#/library/albums'))
await sleep(800)
await win.screenshot({ path: join(outDir, 'albums.png') })

// incremental rescan: nothing changed
const prevFinished = scan.finishedAt
await win.evaluate(() => window.resonance.library.rescan(false))
let re
for (;;) {
  re = await win.evaluate(() => window.resonance.library.getScanStatus())
  if (!re.running && re.finishedAt && re.finishedAt !== prevFinished) break
  await sleep(50)
}
const rescanMs = re.finishedAt - re.startedAt

// M3 search at full scale: round-trip timings through IPC, then typing on the search page
const measureSearch = () => win.evaluate(async () => {
  const queries = ['a', 'th', 'bulk', 'bulk album 12', 'track 1', 'bulk artsit 07', 'zzqx', 'album 0042', 'artist 3 track', 'trak 99', 'mxyzptlk']
  const server = []
  const roundTrip = []
  for (let round = 0; round < 3; round++) {
    for (const q of queries) {
      const t = performance.now()
      const r = await window.resonance.search.query(q)
      roundTrip.push(performance.now() - t)
      server.push(r.tookMs)
    }
  }
  // the index survived the forced rescan (deferred rebuild): known names are found, typos too
  const exact = await window.resonance.search.query('bulk album 0042')
  const typo = await window.resonance.search.query('bulk artsit 07')
  const found = { exactAlbums: exact.albums.length, exactTracks: exact.tracks.length, typoArtists: typo.artists.length }
  const pct = (xs, p) => Math.round([...xs].sort((x, y) => x - y)[Math.floor(xs.length * p)] * 10) / 10
  return { found, queries: server.length, serverP50: pct(server, 0.5), serverP95: pct(server, 0.95), serverMax: Math.max(...server), roundTripP95: pct(roundTrip, 0.95) }
})
await sleep(1000)
const searchSteady = await measureSearch()

// forced full rescan: every row is rewritten and streamed back to the renderer
await takeLongTasks()
const prevRe = re.finishedAt
await win.evaluate(() => window.resonance.library.rescan(true))
let full
for (;;) {
  full = await win.evaluate(() => window.resonance.library.getScanStatus())
  if (!full.running && full.finishedAt && full.finishedAt !== prevRe) break
  await sleep(100)
}
await sleep(2500) // let the trailing reload land
const duringFull = (await takeLongTasks()).after
const reloadMs = await win.evaluate(async () => {
  const t = performance.now()
  let cursor = 0
  let n = 0
  while (cursor != null) {
    const page = await window.resonance.library.getTracks(cursor, 5000)
    n += page.rows.length
    cursor = page.next
  }
  return Math.round(performance.now() - t)
})

const searchStats = { steady: searchSteady, afterForcedRescan: await measureSearch() }
await takeLongTasks()
await win.evaluate(() => (location.hash = '#/search'))
await sleep(600)
const input = win.getByRole('textbox', { name: 'Search' }).last()
await input.click()
await input.pressSequentially('the night drive', { delay: 60 })
await sleep(800)
await win.screenshot({ path: join(outDir, 'search-typing.png') })
const duringTyping = (await takeLongTasks()).after

// M6 recommendations at full scale (they run in the analytics worker): synthetic history, then
// mixes (first build and cached), song radio and Smart Shuffle picks, timed through IPC
const seededPlays = await app.evaluate(({}, n) => {
  const h = globalThis.__resonance.history
  const ids = globalThis.__resonance.db.prepare('SELECT id FROM tracks WHERE playable = 1 ORDER BY id LIMIT ?').all(n).map((r) => r.id)
  const now = Date.now()
  let count = 0
  for (let day = 90; day >= 1; day--) {
    let t = now - day * 86400000
    for (let k = 0; k < 12; k++) {
      const id = ids[(k * 37 + day * 11) % ids.length]
      if (h.log({ trackId: id, startedAt: t, endedAt: t + 28000, msListened: 28000, durationMs: 30000, endReason: 'ended', contextType: 'album', contextId: null, source: 'user' }, now)) count++
      t += 29000
    }
  }
  return count
}, 400)
await takeLongTasks()
const recs = await win.evaluate(async () => {
  const time = async (fn) => {
    const t = performance.now()
    const r = await fn()
    return [Math.round(performance.now() - t), r]
  }
  const [homeFirstMs, mixes] = await time(() => window.resonance.recs.home())
  const [homeCachedMs] = await time(() => window.resonance.recs.home())
  const [mixMs, mix] = await time(() => window.resonance.recs.mix(mixes[0]?.key ?? 'daily-1'))
  const seed = mix?.trackIds[0] ?? 1
  const [radioFirstMs, radio] = await time(() => window.resonance.recs.radio({ type: 'track', id: seed }, { count: 30, exclude: [] }))
  const [radioAgainMs] = await time(() => window.resonance.recs.radio({ type: 'track', id: seed }, { count: 30, exclude: [] }))
  const page = await window.resonance.library.getTracks(0, 60)
  const [smartMs, picks] = await time(() => window.resonance.recs.smartShuffle({ trackIds: page.rows.map((r) => r.id), exclude: [], count: 6 }))
  return { homeFirstMs, homeCachedMs, mixes: mixes.map((m) => `${m.key}:${m.trackCount}`), mixMs, radioFirstMs, radioAgainMs, radioSongs: radio.start.length + radio.picks.length, smartMs, smartPicks: picks.length }
})
const duringRecs = (await takeLongTasks()).after

// M7 playlists at full scale: a 5,000-song playlist (add, open, reorder, export), a smart playlist over the
// whole library, and a 2,000-song import (1,800 in the library, 200 not) matched in the analytics worker
const allRows = await win.evaluate(async () => {
  const out = []
  let cursor = 0
  while (cursor != null) {
    const page = await window.resonance.library.getTracks(cursor, 5000)
    for (const t of page.rows) out.push([t.id, t.title, t.artist, t.album, t.durationMs])
    cursor = page.next
  }
  return out
})
const importCsv = join(outDir, 'import-2000.csv')
{
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`
  const lines = ['Track Name,Artist Name(s),Album Name,Duration (ms)']
  for (const [, title, artist, album, ms] of allRows.filter((_, i) => i % 10 === 3).slice(0, 1800)) lines.push([q(title), q(artist), q(album), ms].join(','))
  for (let i = 0; i < 200; i++) lines.push([q(`Not In This Library ${i}`), q(`Nobody ${i % 17}`), q('Elsewhere'), 200000].join(','))
  writeFileSync(importCsv, lines.join('\n'))
}
await app.evaluate(({}, [files, dir]) => Object.assign(globalThis.__resonance.testHooks, { openFiles: files, exportDir: dir }), [[importCsv], outDir])
await takeLongTasks()
const playlists = await win.evaluate(async (ids) => {
  const time = async (fn) => {
    const t = performance.now()
    const r = await fn()
    return [Math.round(performance.now() - t), r]
  }
  const api = window.resonance.playlists
  const [, created] = await time(() => api.create({ name: 'Scale 5000' }))
  const [addMs, added] = await time(() => api.addTracks(created.id, ids.slice(0, 5000)))
  const [getMs, detail] = await time(() => api.get(created.id))
  const entryIds = detail.entries.map((e) => e.id)
  const [moveMs] = await time(() => api.moveEntries(created.id, entryIds.slice(4000, 4010), entryIds[0]))
  const [exportMs, exported] = await time(() => api.exportM3u(created.id))
  const rules = { match: 'all', rules: [{ field: 'added', op: 'inLast', value: 3650 }, { field: 'duration', op: 'gt', value: 5 }, { field: 'title', op: 'notContains', value: 'zzz' }], limit: null, sort: 'random', desc: false }
  const [previewMs, preview] = await time(() => api.previewRules(rules))
  const [, smart] = await time(() => api.create({ kind: 'smart', name: 'Scale smart', rules }))
  const [smartGetMs, smartDetail] = await time(() => api.get(smart.id))
  const [listMs, list] = await time(() => api.list())
  const [importMs, preview2] = await time(() => api.importFiles())
  const matches = preview2?.playlists[0]?.matches ?? []
  const count = (s) => matches.filter((m) => m.status === s).length
  return {
    addMs, added: added.added, getMs, entries: entryIds.length, moveMs, exportMs, exported: exported?.written ?? 0,
    smartPreviewMs: previewMs, smartSongs: preview.count, smartOpenMs: smartGetMs, smartEntries: smartDetail.entries.length,
    listMs, playlists: list.length,
    import: { items: matches.length, matchMs: importMs, matched: count('matched'), review: count('review'), missing: count('missing') },
    id: created.id
  }
}, allRows.map((r) => r[0]))
await win.evaluate((id) => (location.hash = `#/playlist/${id}`), playlists.id)
await sleep(1500)
await win.mouse.move(800, 500)
for (let i = 0; i < 20; i++) {
  await win.mouse.wheel(0, 2000)
  await sleep(50)
}
await sleep(500)
await win.screenshot({ path: join(outDir, 'playlist-5000.png') })
const duringPlaylists = (await takeLongTasks()).after
await app.evaluate(() => Object.assign(globalThis.__resonance.testHooks, { openFiles: null, exportDir: null }))

const mem = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round(m.memory.workingSetSize / 1024) })))
await app.close()

const report = {
  tracks: scan.added,
  scanMs,
  filesPerSec: Math.round(scan.added / (scanMs / 1000)),
  uiVisibleAfterScanMs: uiMs,
  renderedRows: rows,
  longTasksAtStartup: { count: startupTasks.length, max: Math.max(0, ...startupTasks), note: 'first render, before the first contentful paint' },
  longTasksDuringScan: { count: duringScan.length, max: Math.max(0, ...duringScan) },
  scroll: scrollStats,
  longTasksDuringScroll: { count: duringScroll.length, max: Math.max(0, ...duringScroll) },
  noopRescanMs: rescanMs,
  forcedRescanMs: full.finishedAt - full.startedAt,
  longTasksDuringForcedRescan: { count: duringFull.length, max: Math.max(0, ...duringFull), all: duringFull },
  fetchAllTracksMs: reloadMs,
  search: searchStats,
  longTasksWhileTypingSearch: { count: duringTyping.length, max: Math.max(0, ...duringTyping) },
  recommendations: { seededPlays, ...recs },
  longTasksDuringRecs: { count: duringRecs.length, max: Math.max(0, ...duringRecs) },
  playlists,
  longTasksDuringPlaylists: { count: duringPlaylists.length, max: Math.max(0, ...duringPlaylists) },
  memoryMB: mem,
  totalMs: Date.now() - t0
}
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
