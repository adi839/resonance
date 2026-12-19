#!/usr/bin/env node
/**
 * End-to-end smoke test of the built app (run `npm run build` and `npm run fixtures` first).
 * Launches Electron with an isolated profile pointed at fixtures/library, waits for the scan,
 * screenshots every main view, plays/seeks/skips, and exercises the folder watcher.
 * Screenshots and a JSON report land in .test-data/smoke/.
 */
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const electronPath = require('electron')
// SMOKE_EXE=<path to a packaged Resonance.exe> runs every check against that build instead of out/
const packagedExe = process.env.SMOKE_EXE ? resolve(process.env.SMOKE_EXE) : null
const library = join(root, 'fixtures', 'library')
const outDir = join(root, '.test-data', 'smoke')
const profile = join(root, '.test-data', 'profile')
const onboardingProfile = join(root, '.test-data', 'profile-onboarding')
// free downloads (D186) go here instead of the Music folder; the song comes from fixtures/online
const downloadsDir = join(root, '.test-data', 'free-downloads')
const freeSong = join(root, 'fixtures', 'online', 'Free Signal - Open Road.mp3')
// the updater keeps its downloads under %LOCALAPPDATA%: tests point that here (D218)
const localAppData = join(root, '.test-data', 'localappdata')

if (packagedExe ? !existsSync(packagedExe) : !existsSync(join(root, 'out', 'main', 'index.js'))) throw new Error(packagedExe ? `No such file: ${packagedExe}` : 'Run `npm run build` first')
if (!existsSync(library)) throw new Error('Run `npm run fixtures` first')
if (!existsSync(freeSong)) throw new Error('Run `npm run fixtures` again: it now also makes fixtures/online')

rmSync(outDir, { recursive: true, force: true })
rmSync(join(library, 'Tag Edit Test'), { recursive: true, force: true }) // left by an interrupted run
rmSync(profile, { recursive: true, force: true })
rmSync(onboardingProfile, { recursive: true, force: true })
rmSync(downloadsDir, { recursive: true, force: true })
rmSync(localAppData, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const report = { checks: [], console: [], data: {} }
let failed = 0
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail })
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* Mock LRCLIB on localhost (the app never reaches the real one in tests): answers for a few fixture songs only */
const lrclibHits = []
const mockDurations = {}
const LRC_HEATWAVE = '[00:01.00]Sunlight on the water\n[00:04.00]Dancing in the heat\n[00:07.00]Summer never ending\n[00:10.00]\n[00:13.00]Barefoot on the street'
const lrclib = createServer((req, res) => {
  const u = new URL(req.url, 'http://mock')
  const name = u.searchParams.get('track_name') ?? ''
  lrclibHits.push({ path: u.pathname, name, ua: req.headers['user-agent'] })
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const rec = (o) => ({ id: 500, trackName: name, artistName: u.searchParams.get('artist_name'), albumName: 'Summer Selection', duration: mockDurations[name] ?? 30, instrumental: false, plainLyrics: null, syncedLyrics: null, ...o })
  if (u.pathname === '/api/get') {
    if (name === 'Heatwave') return send(200, rec({ id: 501, plainLyrics: 'Sunlight on the water\nDancing in the heat', syncedLyrics: LRC_HEATWAVE }))
    if (name === 'Golden Hour') return send(200, rec({ id: 502, plainLyrics: 'Golden hour, golden light\nHold the evening tight' }))
    if (name === 'Café Noir') return send(200, rec({ id: 503, instrumental: true }))
    return send(404, { code: 404, name: 'TrackNotFound', message: 'Failed to find specified track' })
  }
  if (u.pathname === '/api/search') {
    if (name === 'Pine Needles') return send(200, [rec({ id: 504, trackName: 'Pine Needles', artistName: 'Oslo Rain', syncedLyrics: '[00:02.00]Needles in the snow\n[00:06.00]Footsteps soft and slow' })])
    return send(200, [])
  }
  send(404, {})
})
await new Promise((r) => lrclib.listen(0, '127.0.0.1', r))
const lrclibUrl = `http://127.0.0.1:${lrclib.address().port}`

/* Mock MusicBrainz, Cover Art Archive and Last.fm on localhost (M7): the app never reaches the real ones in tests */
const onlineHits = []
const MOCK_RG = '6a0cd3a2-0000-4000-8000-00000000d3e0'
const MOCK_RG_NEAR = '6a0cd3a2-0000-4000-8000-0000000000aa'
const LASTFM_GOOD = '0123456789abcdef0123456789abcdef'
// an image no fixture uses, so it is stored as a cover of its own
const coverPng = readFileSync(join(root, 'build', 'icon.png'))
const onlineMock = createServer((req, res) => {
  const u = new URL(req.url, 'http://mock')
  onlineHits.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), ua: req.headers['user-agent'], at: Date.now() })
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (u.pathname === '/mb/ws/2/release-group/') {
    const q = u.searchParams.get('query') ?? ''
    if (q.includes('Untitled Demos')) return json(200, { 'release-groups': [{ id: MOCK_RG, title: 'Untitled Demos', score: 100, 'artist-credit': [{ name: 'Lumen' }] }] })
    // a different record with a similar name: must not be taken
    if (q.includes('Quiet Room')) return json(200, { 'release-groups': [{ id: MOCK_RG_NEAR, title: 'Quiet Rooms (Live at the Barbican)', score: 95, 'artist-credit': [{ name: 'Aurelia Vance' }] }] })
    return json(200, { 'release-groups': [] })
  }
  if (u.pathname === `/caa/release-group/${MOCK_RG}/front-500`) {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': coverPng.length })
    return res.end(coverPng)
  }
  if (u.pathname.startsWith('/caa/')) return json(404, {})
  if (u.pathname === '/lastfm/2.0/') {
    if (u.searchParams.get('api_key') !== LASTFM_GOOD) return json(403, { error: 10, message: 'Invalid API key - You must be granted a valid key by last.fm' })
    const artist = u.searchParams.get('artist')
    const similar = { 'Kito & Mara': [['Lumen', '0.81'], ['Somebody Elsewhere', '0.92']], Lumen: [['Kito & Mara', '0.81'], ['Aurelia Vance', '0.42']] }
    const tags = { 'Kito & Mara': [['synthwave', 100], ['seen live', 60]], Lumen: [['synthwave', 100], ['ambient', 70]] }
    if (u.searchParams.get('method') === 'artist.getsimilar') return json(200, { similarartists: { artist: (similar[artist] ?? []).map(([name, match]) => ({ name, match })), '@attr': { artist } } })
    if (u.searchParams.get('method') === 'artist.gettoptags') return json(200, { toptags: { tag: (tags[artist] ?? []).map(([name, count]) => ({ name, count })), '@attr': { artist } } })
  }
  json(404, {})
})
await new Promise((r) => onlineMock.listen(0, '127.0.0.1', r))
const onlineUrl = `http://127.0.0.1:${onlineMock.address().port}`
/* Mock Internet Archive and ccMixter (free downloads, D186): a netlabel release by Free Signal, nothing else */
const freeHits = []
const freeMock = createServer((req, res) => {
  const u = new URL(req.url, 'http://mock')
  freeHits.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), ua: req.headers['user-agent'] })
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (u.pathname === '/ia/advancedsearch.php') {
    const q = u.searchParams.get('q') ?? ''
    const docs = q.includes('creator:(free AND signal)')
      ? [
          { identifier: 'fs-sampler', title: 'Netlabel Sampler', creator: 'Free Signal', collection: ['netlabels'], licenseurl: 'http://creativecommons.org/licenses/by/4.0/' },
          // stream-only: never offered
          { identifier: 'fs-stream', title: 'Free Signal Live', creator: 'Free Signal', collection: ['etree', 'stream_only'] }
        ]
      : []
    return json(200, { responseHeader: { status: 0 }, response: { numFound: docs.length, start: 0, docs } })
  }
  if (u.pathname === '/ia/metadata/fs-sampler/files') {
    const size = readFileSync(freeSong).length
    return json(200, {
      result: [
        { name: 'Free_Signal_-_Open_Road.mp3', source: 'original', format: 'VBR MP3', title: 'Open Road', creator: 'Free Signal', album: 'Netlabel Sampler', length: '30.0', size: String(size) },
        { name: 'fs-sampler.png', source: 'original', format: 'PNG' }
      ]
    })
  }
  if (u.pathname === '/ia/download/fs-sampler/Free_Signal_-_Open_Road.mp3') {
    const data = readFileSync(freeSong)
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': data.length })
    return res.end(data)
  }
  if (u.pathname === '/cc/api/query') {
    // ccMixter answers JSON as text/plain
    res.writeHead(200, { 'content-type': 'text/plain' })
    return res.end('[]')
  }
  json(404, {})
})
await new Promise((r) => freeMock.listen(0, '127.0.0.1', r))
const freeUrl = `http://127.0.0.1:${freeMock.address().port}`
/* Mock music service for Listen online (D196): a home page and a search page, each with a song to play and
   a stand-in for YouTube Music's top bar (the panel hides it, D200); the search page's filters show a moment
   later, as YouTube Music's do (the view presses Songs, D210), beside a result that doesn't play; home has a
   shelf of cards and one of song rows. The search page's song gives the page's media session its title, artist
   and album when it plays, as YouTube Music does (Get this song reads them, D220). Tests never reach the real one. */
const ytmPage = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="background:#111;color:#eee;font:16px sans-serif;margin:0"><ytmusic-nav-bar style="display:flex;height:64px">Top bar</ytmusic-nav-bar>
<div style="padding:24px">${body}</div></body></html>`
/* …and a stand-in for Spotify's narrow layout (D204): its top bar, bottom tabs, search box and filters, a play
   button, and home's banner, shelves (songs, artists) and footer (D211) */
const spotifyPage = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="background:#121212;color:#eee;font:16px sans-serif;margin:0"><div data-testid="entity-view-top-bar" style="height:56px">Spotify top bar</div>
<div style="padding:24px">${body}</div>
<div style="position:fixed;bottom:0;left:0;right:0"><div data-testid="bottom-tab-navigation" style="height:70px">Home Search Your Library Premium</div></div></body></html>`
/* …and a stand-in for YouTube itself (D223, D224): its top bar and side menu; on its results page, its filters, a
   video (with YouTube's wide thumbnail), a Shorts shelf, a film for sale and the muted preview it plays under the
   mouse; on a video's page, its player (play and full-screen buttons), title, channel and Subscribe, the buttons
   under it, description, shop, comments and what to watch next. The video gives the media session a video's
   title and channel when it plays, as YouTube does (Get this song makes a song of them, D226). */
const ytPage = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="background:#0f0f0f;color:#eee;font:16px sans-serif;margin:0"><ytd-app style="display:block"><div id="masthead-container"><ytd-masthead style="display:flex;height:56px">YouTube top bar</ytd-masthead></div>
<tp-yt-app-drawer id="guide" style="display:block">Home Shorts Subscriptions</tp-yt-app-drawer>
<ytd-page-manager id="page-manager" style="display:block;margin-top:56px;padding:12px">${body}</ytd-page-manager></ytd-app></body></html>`
const ytmMock = createServer((req, res) => {
  const u = new URL(req.url, 'http://mock')
  if (u.pathname === '/ytm/song.mp3') {
    const data = readFileSync(freeSong)
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': data.length })
    return res.end(data)
  }
  res.writeHead(u.pathname.startsWith('/ytm') || u.pathname.startsWith('/spotify') || u.pathname.startsWith('/yt/') ? 200 : 404, { 'content-type': 'text/html' })
  if (u.pathname === '/yt/results') {
    const q = (u.searchParams.get('search_query') ?? '').replace(/[<>&]/g, '')
    return res.end(ytPage('Search', `<ytd-search style="display:block"><ytd-search-header-renderer style="display:flex">Filters</ytd-search-header-renderer><h1 id="q">Results for ${q}</h1>
      <ytd-video-renderer id="video" style="display:flex"><ytd-thumbnail class="ytd-video-renderer" style="display:block;min-width:240px;max-width:500px;flex:1">Thumbnail</ytd-thumbnail><a id="video-title" href="watch?v=nd1">Free Signal - Night Drive (Official Video)</a></ytd-video-renderer>
      <grid-shelf-view-model id="shorts" style="display:flex">Shorts</grid-shelf-view-model>
      <ytd-movie-renderer id="film" style="display:block">A film to buy</ytd-movie-renderer>
      <ytd-video-preview id="preview" style="display:flex"><video id="pv" src="/ytm/song.mp3" muted></video></ytd-video-preview></ytd-search>`))
  }
  if (u.pathname === '/yt/watch') {
    return res.end(ytPage('Night Drive', `<ytd-watch-flexy style="display:block"><div id="primary"><div id="player"><div id="movie_player" class="html5-video-player">
        <video id="v" src="/ytm/song.mp3" style="width:100%;height:120px;background:#000"></video>
        <button class="ytp-play-button" onclick="window.clicks = (window.clicks || 0) + 1; const v = document.getElementById('v'); v.paused ? v.play() : v.pause()">Play</button>
        <button class="ytp-fullscreen-button" onclick="document.getElementById('movie_player').requestFullscreen()">Full screen</button></div></div>
      <ytd-watch-metadata style="display:block"><h1 id="title">Free Signal - Night Drive (Official Video)</h1><div id="owner">FreeSignalVEVO <span id="subscribe-button">Subscribe</span></div>
        <div id="actions">Like Share Save</div><div id="description">About this video</div></ytd-watch-metadata>
      <ytd-merch-shelf-renderer id="merch" style="display:block">Shop</ytd-merch-shelf-renderer><div id="comments">Comments</div></div>
      <div id="secondary"><div id="related">Up next</div></div></ytd-watch-flexy>
      <script>
        document.getElementById('v').addEventListener('play', () => {
          navigator.mediaSession.metadata = new MediaMetadata({ title: 'Free Signal - Night Drive (Official Video)', artist: 'FreeSignalVEVO' })
        })
      </script>`))
  }
  if (u.pathname === '/yt/') return res.end(ytPage('Mock YouTube', '<ytd-browse style="display:block"><h1>Mock YouTube home</h1></ytd-browse>'))
  const spotifySearch = /^\/spotify\/search\/song\/([^/]+)$/.exec(u.pathname)
  if (spotifySearch) {
    const q = decodeURIComponent(spotifySearch[1]).replace(/[<>&"]/g, '')
    return res.end(spotifyPage('Search', `<div data-testid="search-page"><div id="sticky"><div><div><input data-testid="search-input" value="${q}"></div></div>
      <div data-testid="filter-chips-container"><button>Songs</button><button>Albums</button></div></div><div><h1 id="q">Results for ${q}</h1></div></div>`))
  }
  if (u.pathname === '/spotify/') {
    return res.end(spotifyPage('Mock Spotify', `<h1>Mock Spotify home</h1><audio id="a" src="/ytm/song.mp3"></audio>
      <button data-testid="control-button-playpause" onclick="window.clicks = (window.clicks || 0) + 1; const a = document.getElementById('a'); a.paused ? a.play() : a.pause()">Play</button>
      <div data-testid="home-banner">Premium, for less</div>
      <div><div id="songs"><h2>Trending songs</h2><div data-testid="carousel-mwp"><div data-testid="home-card"><a href="/track/abc">A song</a></div></div></div>
      <div id="artists"><h2>Popular artists</h2><div data-testid="carousel-mwp"><div data-testid="home-card"><a href="/artist/abc">An artist</a></div></div></div></div>
      <div data-testid="masthead-footer">Company, Communities, Useful links</div>`))
  }
  if (u.pathname === '/ytm/search') {
    return res.end(ytmPage('Search', `<h1 id="q">Results for ${(u.searchParams.get('q') ?? '').replace(/[<>&]/g, '')}</h1><audio id="a" src="/ytm/song.mp3" controls></audio>
      <ytmusic-tabbed-search-results-renderer><div id="filters"></div>
        <ytmusic-item-section-renderer id="artist"><a href="channel/x">An artist</a></ytmusic-item-section-renderer>
        <ytmusic-item-section-renderer id="song"><a href="watch?v=x">A song</a></ytmusic-item-section-renderer>
      </ytmusic-tabbed-search-results-renderer>
      <ytmusic-player-page><div id="side-panel">Up next, Lyrics, Related</div></ytmusic-player-page>
      <script>
        document.getElementById('a').addEventListener('play', () => {
          navigator.mediaSession.metadata = new MediaMetadata({ title: 'Night Drive', artist: 'Free Signal', album: 'Netlabel Sampler' })
        })
        setTimeout(() => {
          const cloud = document.createElement('ytmusic-chip-cloud-renderer')
          for (const [name, params] of [['Artists', 'EgWKAQIgAWoQ'], ['Songs', 'EgWKAQIIAWoQ']]) {
            const chip = document.createElement('ytmusic-chip-cloud-chip-renderer')
            chip.textContent = name
            chip.data = { navigationEndpoint: { searchEndpoint: { params } } }
            chip.addEventListener('click', () => { window.pressed = (window.pressed || []).concat(name); chip.toggleAttribute('is-selected') })
            cloud.append(chip)
          }
          document.getElementById('filters').append(cloud)
        }, 600)
      </script>`))
  }
  if (u.pathname === '/ytm/' || u.pathname === '/ytm') {
    return res.end(ytmPage('Mock music', `<h1>Mock music home</h1><audio id="a" src="/ytm/song.mp3" controls></audio>
      <p><a id="out" href="https://example.org/elsewhere">elsewhere</a> <a id="tab" href="https://example.org/tab" target="_blank">tab</a></p>
      <ytmusic-browse-response><ytmusic-carousel-shelf-renderer id="cards"><ytmusic-two-row-item-renderer>A playlist</ytmusic-two-row-item-renderer></ytmusic-carousel-shelf-renderer>
        <ytmusic-carousel-shelf-renderer id="rows"><ytmusic-responsive-list-item-renderer><a href="watch?v=y">A song</a></ytmusic-responsive-list-item-renderer></ytmusic-carousel-shelf-renderer></ytmusic-browse-response>`))
  }
  res.end()
})
await new Promise((r) => ytmMock.listen(0, '127.0.0.1', r))
const ytmHome = `http://127.0.0.1:${ytmMock.address().port}/ytm/`
const spotifyHome = `http://127.0.0.1:${ytmMock.address().port}/spotify/`
const videosHome = `http://127.0.0.1:${ytmMock.address().port}/yt/`

/* Mock update feed (D218): latest.yml and an "installer" on localhost, laid out like a GitHub release. The app
   never reaches GitHub in tests and never runs what it downloads: it writes update-install.json instead.
   mode: 'none' offers this version, 'bad' 9.9.8 whose file doesn't match its SHA-512, 'good' 9.9.9. */
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const installerBytes = randomBytes(1_536_000)
const installerSha = createHash('sha512').update(installerBytes).digest('base64')
const damagedBytes = Buffer.from(installerBytes)
damagedBytes[1000] ^= 0xff
const updateMock = { mode: 'none', hits: 0, installerHits: 0 }
const updateServer = createServer((req, res) => {
  updateMock.hits++
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/updates/latest.yml') {
    const version = updateMock.mode === 'good' ? '9.9.9' : updateMock.mode === 'bad' ? '9.9.8' : appVersion
    const file = `Resonance-Setup-${version}.exe`
    res.setHeader('content-type', 'text/yaml')
    return res.end(`version: ${version}\nfiles:\n  - url: ${file}\n    sha512: ${installerSha}\n    size: ${installerBytes.length}\npath: ${file}\nsha512: ${installerSha}\nreleaseDate: '2026-12-13T10:00:00.000Z'\n`)
  }
  const m = /^\/updates\/Resonance-Setup-(9\.9\.[89])\.exe$/.exec(u.pathname)
  if (m) {
    updateMock.installerHits++
    const data = m[1] === '9.9.9' ? installerBytes : damagedBytes
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length })
    // slowly, so the download can be seen
    let at = 0
    const send = () => {
      if (at >= data.length) return res.end()
      res.write(data.subarray(at, at + 96 * 1024))
      at += 96 * 1024
      setTimeout(send, 80)
    }
    return send()
  }
  res.statusCode = 404
  res.end()
})
await new Promise((r) => updateServer.listen(0, '127.0.0.1', r))
const updateUrl = `http://127.0.0.1:${updateServer.address().port}/updates/`
const installRecord = join(profile, 'update-install.json')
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

// The test window opens without focus (RESONANCE_TEST_INACTIVE) so you can keep working, but Chromium stops
// painting a window it finds covered by others: no frames, no screenshots. Keep it painting regardless.
// --mute-audio: the tests play real songs through the real pipeline, but nothing comes out of the speakers.
const chromiumArgs = ['--disable-features=CalculateNativeWinOcclusion', '--mute-audio']

async function launch(env) {
  const app = await electron.launch({
    executablePath: packagedExe ?? electronPath,
    args: packagedExe ? chromiumArgs : [root, ...chromiumArgs],
    cwd: root,
    env: { ...process.env, ELECTRON_RENDERER_URL: '', RESONANCE_TEST_INACTIVE: '1', RESONANCE_TEST_HOOKS: '1', RESONANCE_LRCLIB_URL: lrclibUrl, RESONANCE_ANALYSIS_DELAY_MS: '1500', RESONANCE_MB_URL: `${onlineUrl}/mb/ws/2/`, RESONANCE_CAA_URL: `${onlineUrl}/caa/`, RESONANCE_LASTFM_URL: `${onlineUrl}/lastfm/2.0/`, RESONANCE_ONLINE_DELAY_MS: '3000', RESONANCE_IA_URL: `${freeUrl}/ia`, RESONANCE_CCMIXTER_URL: `${freeUrl}/cc`, RESONANCE_DOWNLOADS_DIR: downloadsDir, RESONANCE_LISTEN_URL: ytmHome, RESONANCE_LISTEN_SPOTIFY_URL: spotifyHome, RESONANCE_LISTEN_VIDEOS_URL: videosHome, RESONANCE_UPDATE_URL: updateUrl, RESONANCE_UPDATE_DELAY_MS: '2500', LOCALAPPDATA: localAppData, ...env }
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

// Screenshots are for looking at, not checks: one that can't be taken (the window minimized or hidden while
// someone works at this machine) is retried once, then noted in the report instead of ending the run (D185).
const shot = async (win, name) => {
  for (let i = 0; i < 2; i++) {
    try {
      return await win.screenshot({ path: join(outDir, `${name}.png`), timeout: 15000 })
    } catch (e) {
      if (i === 1) report.console.push(`[warning] screenshot ${name} not taken: ${String(e.message).split('\n')[0]}`)
    }
  }
}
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
// M3: FTS5 + trigram search in main
const typo = await win.evaluate(() => window.resonance.search.query('kito nigth drvie'))
check('search forgives typos ("kito nigth drvie" finds Night Drive)', typo.tracks.length > 0, `${typo.tracks.length} tracks, trigram ${typo.usedTrigram}`)
const timed = await win.evaluate(async () => {
  const qs = ['ki', 'kito', 'neon', 'glass gardens', 'mireille', 'zzzq']
  const out = []
  for (const q of qs) out.push((await window.resonance.search.query(q)).tookMs)
  return out
})
check('search answers in < 30 ms', Math.max(...timed) < 30, timed.join(' / ') + ' ms')
await go(win, '#/search?q=neon%20coas')
await win.waitForSelector('[data-testid="search-results"]', { timeout: 5000 }).catch(() => {})
const topAlbum = await win.getByText('Neon Coast').first().isVisible().catch(() => false)
check('search page shows the album as top result while typing ("neon coas")', topAlbum)
await shot(win, '07b-search-prefix')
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
// autoplay has its own checks (3g); until then a queue ends where it ends
await win.evaluate(() => window.resonance.settings.set({ autoplay: false }))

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
// the second press is Smart Shuffle, the third turns shuffle off
await win.getByRole('button', { name: 'Enable Smart Shuffle' }).click()
await sleep(200)
p1 = await P()
const smartState = await win.locator('footer [data-testid="shuffle-button"]').getAttribute('data-state')
check('the second press turns on Smart Shuffle (shuffle stays on, ✨ on the button)', p1.shuffle && p1.smart && smartState === 'smart', { shuffle: p1.shuffle, smart: p1.smart, smartState })
await win.getByRole('button', { name: 'Disable Smart Shuffle' }).click()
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
// remove one with its ✕ (shown while the row is hovered: hover it again, in case the pointer moved), then clear
const removeX = win.locator('aside[aria-label="Queue"] [aria-label="Remove from queue"]').first()
await removeX.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " group ")][1]').hover()
await removeX.click({ force: true })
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
const shufKeys = []
for (let i = 0; i < 3; i++) {
  await win.keyboard.press('Control+s')
  await sleep(150)
  const p = await P()
  shufKeys.push(p.smart ? 'smart' : p.shuffle ? 'on' : 'off')
}
check('→ seeks 5 s forward, Ctrl+S cycles shuffle → Smart Shuffle → off', posB - posA > 4000 && posB - posA < 6500 && shufKeys.join() === 'on,smart,off', { delta: Math.round(posB - posA), shufKeys })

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

// Headset buttons (D232): a press of the media keys is noted for Settings; with "Headset with one button" on,
// two quick play/pause presses skip, three go back. Sent through the same hook as the media keys, never real keys.
{
  const press = (cmd) => app.evaluate((_e, c) => globalThis.__resonance.desktop.opts.send(c), cmd)
  const lastButton = () => win.evaluate(() => window.__resonanceDebug.button())
  const trackById = (p) => lib.tracks.find((x) => x.id === p.currentId)
  await press({ type: 'toggle', key: true })
  const single = await until(async () => { const p = await P(); return p.isPlaying ? p : null }, 3000)
  const b1 = await lastButton()
  check('a media key press plays, and Settings notes it', single && b1?.type === 'toggle' && b1.via === 'keys' && b1.presses === 1, { b1, playing: single?.isPlaying })
  await win.evaluate(() => window.resonance.settings.set({ ui: { headsetPresses: true } }))
  await sleep(300)
  const before = (await P()).currentId
  await press({ type: 'toggle', key: true })
  await press({ type: 'toggle', key: true })
  const skipped = await until(async () => { const p = await P(); return p.currentId !== before ? p : null }, 3000)
  const b2 = await lastButton()
  check('headset on: two quick play/pause presses skip to the next song, and it stays playing', skipped && skipped.isPlaying && b2?.type === 'next' && b2.presses === 2, { b2, before, now: skipped?.currentId, playing: skipped?.isPlaying })
  const mid = (await P()).currentId
  await press({ type: 'toggle', key: true })
  await press({ type: 'toggle', key: true })
  await press({ type: 'toggle', key: true })
  const back = await until(async () => { const p = await P(); return p.currentId !== mid ? p : null }, 3000)
  const b3 = await lastButton()
  check('…three presses go back, and it stays playing', back && back.isPlaying && b3?.type === 'prev' && b3.presses === 3, { b3, mid, now: back?.currentId })
  await press({ type: 'toggle', key: true })
  await sleep(150)
  const waiting = (await P()).isPlaying
  const paused = await until(async () => !(await P()).isPlaying, 3000)
  check('…one press waits a moment for a second one, then pauses', waiting && paused)
  await win.evaluate(() => window.resonance.settings.set({ ui: { headsetPresses: false } }))
  await sleep(300)
  await press({ type: 'toggle', key: true })
  const instant = await until(async () => (await P()).isPlaying, 250, 25)
  check('headset off: a press acts at once', !!instant)
  await press({ type: 'toggle', key: true })
  await until(async () => !(await P()).isPlaying, 3000)

  // The real path of headphone buttons: Windows' media controls (SMTC). Sent to this app's own session only
  // (title and artist matched exactly), never to another app's.
  if (process.platform === 'win32') {
    let t = trackById(await P())
    const smtc = (mode, repeat = 1) => {
      try {
        return JSON.parse(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'smtc.ps1'), '-Mode', mode, '-Title', t.title, '-Artist', t.artist, '-Repeat', String(repeat)], { encoding: 'utf8', timeout: 30000 }))
      } catch (e) { return { error: String(e).slice(0, 160) } }
    }
    const listed = smtc('list')
    const mine = Array.isArray(listed) ? listed.find((s) => s.title === t.title && s.artist === t.artist) : null
    if (!mine) {
      report.console.push(`[warning] Windows media controls didn't list this song, so headphone buttons weren't tried: ${JSON.stringify(listed).slice(0, 160)}`)
    } else {
      const s1 = smtc('toggle')
      const viaWin = await until(async () => (await P()).isPlaying, 3000)
      const w1 = await lastButton()
      check('Windows media controls: a headphone play/pause press plays', Array.isArray(s1) && s1.some((s) => s.sent?.endsWith('True')) && viaWin && w1?.via === 'windows', { s1, w1 })
      const idNow = (await P()).currentId
      smtc('next')
      const winNext = await until(async () => { const p = await P(); return p.currentId !== idNow ? p : null }, 3000)
      check('Windows media controls: a headphone "next" press skips', !!winNext && winNext.isPlaying)
      const id2 = (await P()).currentId
      t = trackById(await P()) // the media session names the song now playing
      await win.evaluate(() => window.__resonanceDebug.store.getState().seek(20000))
      await sleep(300)
      smtc('prev')
      // past the first seconds "previous" restarts the song, like every player; either way the press arrived
      const winPrev = await until(async () => { const p = await P(); return p.currentId !== id2 || p.positionMs < 15000 ? p : null }, 3000)
      check('Windows media controls: a headphone "previous" press goes back', !!winPrev)
      await win.evaluate(() => window.resonance.settings.set({ ui: { headsetPresses: true } }))
      await sleep(300)
      const t2 = trackById(await P())
      const id3 = (await P()).currentId
      try { execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'smtc.ps1'), '-Mode', 'toggle', '-Title', t2.title, '-Artist', t2.artist, '-Repeat', '2'], { encoding: 'utf8', timeout: 30000 }) } catch {}
      const twice = await until(async () => { const p = await P(); return p.currentId !== id3 ? p : null }, 3000)
      check('Windows media controls, headset on: two quick presses skip', !!twice)
      await win.evaluate(() => window.resonance.settings.set({ ui: { headsetPresses: false } }))
      await win.evaluate(() => window.__resonanceDebug.store.getState().pause())
    }
  }
  await sleep(300)
}

/* ───────── 3b. M3: dynamic colour, Now Playing, visualizer, shortcuts ───────── */
const colors = () =>
  win.evaluate(() => {
    const el = document.documentElement
    const cs = getComputedStyle(el)
    const parse = (c) => {
      const m = /^#([0-9a-f]{6})$/i.exec(c) ?? null
      if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))
      const r = /rgba?\(([^)]+)\)/.exec(c)
      return r ? r[1].split(/[ ,/]+/).slice(0, 3).map(Number) : null
    }
    const lum = (c) => {
      const v = parse(c)
      if (!v) return NaN
      const [r, g, b] = v.map((x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const contrast = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100
    }
    const hero = el.style.getPropertyValue('--np-hero')
    const accent = el.style.getPropertyValue('--accent')
    return {
      hero,
      accent,
      computedHero: cs.getPropertyValue('--np-hero').trim(),
      heroVsDarkText: hero ? contrast(hero, '#fafafa') : null,
      heroVsLightText: hero ? contrast(hero, '#111114') : null,
      accentVsDarkBg: accent ? contrast(accent, '#0f0f12') : null,
      accentVsLightBg: accent ? contrast(accent, '#ffffff') : null
    }
  })

await go(win, `#/album/${glass.id}`)
await win.locator(`[role="row"][data-track-id="${glassTracks[0].id}"]`).dblclick()
await until(async () => (await P()).currentId === glassTracks[0].id, 4000)
await sleep(800)
const cGlass = await colors()
check('dynamic colour follows the playing cover (dark theme, WCAG AA)', cGlass.hero && cGlass.heroVsDarkText >= 4.5 && cGlass.accent && cGlass.accentVsDarkBg >= 4.5, cGlass)

// switch to a differently coloured album and watch the colour morph through in-between values
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).dblclick()
const seen = new Set()
for (let i = 0; i < 18; i++) {
  seen.add((await colors()).computedHero)
  await sleep(50)
}
await sleep(400)
const cNeon = await colors()
check('colours morph between covers (600 ms transition)', cNeon.hero !== cGlass.hero && seen.size >= 4, { from: cGlass.hero, to: cNeon.hero, distinctSamples: seen.size })
await shot(win, '20-dynamic-colour-bar')

await win.evaluate(() => window.resonance.settings.set({ theme: 'light' }))
await sleep(500)
const cLight = await colors()
check('light theme recomputes the colours for dark text (WCAG AA)', cLight.heroVsLightText >= 4.5 && (!cLight.accent || cLight.accentVsLightBg >= 4.5), cLight)
await shot(win, '21-dynamic-colour-light')
await win.evaluate(() => window.resonance.settings.set({ theme: 'dark' }))
await win.evaluate(() => window.resonance.settings.set({ ui: { dynamicColor: false } }))
await sleep(300)
const cOff = await colors()
check('turning dynamic colour off restores the theme colours', !cOff.hero && !cOff.accent, cOff)
await win.evaluate(() => window.resonance.settings.set({ ui: { dynamicColor: true } }))

// full-screen Now Playing: F opens, visualizer runs while playing and stops when paused, Esc closes
await win.evaluate(() => {
  window.__longTasks = []
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__longTasks.push(Math.round(e.duration)))).observe({ type: 'longtask' })
})
await win.locator('body').click({ position: { x: 700, y: 300 } }).catch(() => {})
if (!(await P()).isPlaying) await win.keyboard.press('Space')
await win.keyboard.press('f')
const npOpen = await win.locator('[data-np]').waitFor({ timeout: 3000 }).then(() => true, () => false)
await sleep(1200)
const vis = () => win.evaluate(() => ({ ...window.__resonanceVisualizer, canvas: !!document.querySelector('[data-testid="visualizer"]') }))
const f0 = (await vis()).frames
await sleep(600)
const v1 = await vis()
check('F opens full-screen Now Playing with a running visualizer (≤ 60 fps)', npOpen && v1.canvas && v1.running && v1.frames - f0 > 15 && v1.frames - f0 <= 40, { open: npOpen, ...v1, framesIn600ms: v1.frames - f0 })
const npTitle = await win.locator('[data-np] h2').textContent().catch(() => '')
check('Now Playing shows the playing song', npTitle === neonTracks[0].title, npTitle)
await shot(win, '22-now-playing')
const longTasks = await win.evaluate(() => window.__longTasks)
check('no long tasks while Now Playing opens', longTasks.filter((d) => d > 50).length === 0, longTasks)
await win.keyboard.press('Space')
await sleep(1800)
const v2 = { ...(await vis()), playing: (await P()).isPlaying, npOpen: (await win.locator('[data-np]').count()) === 1 }
check('Space pauses inside Now Playing; the visualizer stops once the bars settle', v2.npOpen && !v2.playing && v2.canvas && !v2.running, v2)
await win.keyboard.press('Space')
const resumed = await until(async () => (await P()).isPlaying, 2000)
await sleep(500)
const v3 = await vis()
check('visualizer starts again on resume', resumed && v3.running, { resumed, ...v3 })
await win.keyboard.press('Escape')
const npClosed = await until(async () => (await win.locator('[data-np]').count()) === 0, 2000)
check('Esc closes Now Playing', npClosed)

await win.getByRole('button', { name: 'Full-screen Now Playing (F)' }).first().click()
const viaCover = await win.locator('[data-np]').waitFor({ timeout: 3000 }).then(() => true, () => false)
await win.getByRole('button', { name: 'Close Now Playing' }).click()
const closedViaButton = await until(async () => (await win.locator('[data-np]').count()) === 0, 2000)
check('player-bar cover opens Now Playing; the close button closes it', viaCover && closedViaButton)

// reduced motion or the setting turns the visualizer off
await win.emulateMedia({ reducedMotion: 'reduce' })
await win.keyboard.press('f')
await sleep(600)
const vReduced = await vis()
await win.keyboard.press('Escape')
await win.emulateMedia({ reducedMotion: 'no-preference' })
await win.evaluate(() => window.resonance.settings.set({ ui: { visualizer: false } }))
await sleep(200)
await win.keyboard.press('f')
await sleep(600)
const vSetting = await vis()
await win.keyboard.press('Escape')
await win.evaluate(() => window.resonance.settings.set({ ui: { visualizer: true } }))
check('visualizer is off with reduced motion and when turned off in settings', !vReduced.canvas && !vSetting.canvas, { reduced: vReduced, setting: vSetting })
await until(async () => (await win.locator('[data-np]').count()) === 0, 2000)

// shortcuts sheet and the new keys
await win.keyboard.press('?')
const sheet = await win.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor({ timeout: 2000 }).then(() => true, () => false)
await sleep(250)
await shot(win, '23-shortcuts')
await win.keyboard.press('Escape')
const sheetClosed = await until(async () => !(await win.getByRole('dialog', { name: 'Keyboard shortcuts' }).isVisible().catch(() => false)), 2000)
check('? opens the shortcuts sheet; Esc closes it', sheet && sheetClosed)
const vol0 = await store((s) => s.volume)
await win.keyboard.press('Control+ArrowDown')
await win.keyboard.press('Control+ArrowDown')
const vol1 = await store((s) => s.volume)
await win.keyboard.press('Control+ArrowUp')
await win.keyboard.press('Control+ArrowUp')
await win.keyboard.press('m')
const muted1 = await store((s) => s.muted)
await win.keyboard.press('m')
const muted2 = await store((s) => s.muted)
check('Ctrl+↑/↓ change volume by 5 %; M toggles mute', Math.abs(vol0 - vol1 - 0.1) < 0.011 && muted1 && !muted2, { vol0, vol1, muted1, muted2 })

/* ───────── 3c. M4: listening history, stats, Wrapped ───────── */
const mainDb = (sql, ...args) => app.evaluate(({}, [q, a]) => globalThis.__resonance.db.prepare(q).all(...a), [sql, args])
const lastEvent = async () => (await mainDb('SELECT * FROM play_events ORDER BY id DESC LIMIT 1'))[0]
const eventCount = async () => (await mainDb('SELECT COUNT(*) AS n FROM play_events'))[0].n
check('earlier playback was logged through the real player', (await eventCount()) > 0, { events: await eventCount(), recent: (await win.evaluate(() => window.__resonanceDebug.tracker())).sent.slice(-3).map((e) => [e.endReason, e.msListened]) })

await win.evaluate(() => window.resonance.history.clear())
await store((s) => s.setRepeat('off'))
// an early skip: ~3.5 s heard, with a 5 s seek in the middle that must not count
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).dblclick()
await until(async () => { const p = await P(); return p.isPlaying && p.currentId === neonTracks[0].id && p.positionMs > 200 }, 5000, 50)
await sleep(2000)
await store((s) => s.seekBy(5000))
await sleep(1500)
await store((s) => s.next())
const skipEv = await until(async () => { const e = await lastEvent(); return e && e.track_id === neonTracks[0].id ? e : null }, 3000)
check('a skip is logged with the time actually heard (seeks excluded)', skipEv && skipEv.end_reason === 'next' && skipEv.outcome === 'skipped' && skipEv.early_skip === 1 && skipEv.counted === 0 && skipEv.ms_listened > 2700 && skipEv.ms_listened < 4600 && skipEv.context_type === 'album' && skipEv.context_id === String(neon.id), skipEv)

// a full play to the natural end (15 s demo): counted and completed
const demos = lib.tracks.filter((t) => t.album === 'Untitled Demos').sort((a, b) => a.trackNo - b.trackNo)
await store((s, [ids]) => s.playContext({ type: 'album', id: 'demo', name: 'Demos', trackIds: ids }, 1), demos.map((t) => t.id))
const fullEv = await until(async () => { const e = await lastEvent(); return e && e.track_id === demos[1].id ? e : null }, 24000, 300)
check('a song heard to the end is a counted, completed play', fullEv && fullEv.end_reason === 'ended' && fullEv.outcome === 'completed' && fullEv.counted === 1 && fullEv.ms_listened > 13500 && fullEv.ms_listened < 16500, fullEv)

// private session: nothing is logged while history is paused
await win.evaluate(() => window.resonance.settings.set({ history: { paused: true } }))
const beforePaused = await eventCount()
await store((s, [ids]) => s.playContext({ type: 'album', id: String(ids.album), name: 'x', trackIds: ids.t }, 0), { album: neon.id, t: neonTracks.map((t) => t.id) })
await sleep(1800)
await store((s) => s.next())
await sleep(700)
check('pause history (private session) logs nothing', (await eventCount()) === beforePaused, { before: beforePaused, after: await eventCount() })
await win.evaluate(() => window.resonance.settings.set({ history: { paused: false } }))
await store((s) => s.pause())

// synthetic history for the stats page: ~4 months of evenings
const seeded = await app.evaluate(({}, ids) => {
  const h = globalThis.__resonance.history
  const now = Date.now()
  let n = 0
  for (let day = 120; day >= 1; day--) {
    if (day % 4 === 0) continue
    let t = new Date(now - day * 86400000).setHours(20, 15, 0, 0)
    for (let k = 0; k < 6; k++) {
      const id = ids[(k * k + day) % ids.length]
      const skip = k === 5
      const ms = skip ? 3000 : 28000
      if (h.log({ trackId: id, startedAt: t, endedAt: t + ms, msListened: ms, durationMs: 30000, endReason: skip ? 'next' : 'ended', contextType: 'album', contextId: null, source: 'user' }, now)) n++
      t += ms + 1000
    }
  }
  return n
}, lib.tracks.filter((t) => t.playable && t.durationMs >= 29000).map((t) => t.id).slice(0, 9))
check('seeded synthetic history through the logging path', seeded > 400, seeded)

await go(win, '#/stats')
const ov = await win.evaluate(() => window.resonance.stats.overview('4w'))
await win.getByTestId('stats-minutes').waitFor({ timeout: 5000 })
const shownMinutes = (await win.getByTestId('stats-minutes').textContent()).replace(/\D/g, '')
const bars = await win.locator('[data-testid="listening-chart"] svg path').count()
const cells = await win.locator('[data-testid="heatmap"] rect').count()
const topTitle = lib.tracks.find((t) => t.id === ov.top.tracks[0]?.id)?.title
const listText = await win.getByTestId('top-lists').textContent()
check('stats page shows the overview (minutes, chart, heatmap, top songs)', shownMinutes === String(Math.round(ov.totalMs / 60000)) && bars >= 15 && cells === 168 && !!topTitle && listText.includes(topTitle), { shownMinutes, expected: Math.round(ov.totalMs / 60000), bars, cells, topTitle, took: ov.tookMs })
await shot(win, '24-stats')
await win.getByRole('button', { name: 'All time' }).click()
const allOv = await win.evaluate(() => window.resonance.stats.overview('all'))
const allShown = await until(async () => ((await win.getByTestId('stats-minutes').textContent()).replace(/\D/g, '') === String(Math.round(allOv.totalMs / 60000)) ? true : null), 3000)
check('switching to "All time" updates the numbers', allShown && allOv.totalMs > ov.totalMs && allOv.seriesUnit === 'month', { all: allOv.totalMs, w4: ov.totalMs })
await win.locator('[data-testid="listening-chart"]').focus()
await win.keyboard.press('ArrowLeft')
const tip = await win.locator('[data-testid="listening-chart"] [role="status"]').textContent().catch(() => null)
check('chart tooltip from the keyboard', !!tip && /min/.test(tip), tip)
await win.mouse.move(900, 500)
await win.mouse.wheel(0, 3000)
await sleep(500)
await shot(win, '25-stats-lower')

// Wrapped for this year: story, pause, next card, image export, close
const year = new Date().getFullYear()
await win.getByRole('button', { name: `Open Wrapped for ${year}` }).click()
const wcard = win.getByTestId('wrapped-card')
const opened = await until(async () => ((await wcard.getAttribute('data-card').catch(() => null)) === 'intro' ? true : null), 5000)
await win.keyboard.press('Space')
await sleep(300)
await win.keyboard.press('ArrowRight')
await sleep(2000)
const wd = await win.evaluate((y) => window.resonance.stats.wrapped({ year: y, month: null }), year)
const wMinutes = (await win.getByTestId('wrapped-minutes').textContent().catch(() => '')).replace(/\D/g, '')
check('Wrapped opens on the intro and steps to the minutes card', opened && (await wcard.getAttribute('data-card')) === 'minutes' && wMinutes === String(Math.round(wd.totalMs / 60000)), { wMinutes, expected: Math.round(wd.totalMs / 60000), took: wd.tookMs })
await shot(win, '26-wrapped')
const pausedStill = await wcard.getAttribute('data-card')
await sleep(1500)
check('Space pauses the story', (await wcard.getAttribute('data-card')) === pausedStill)
const exportDir = join(outDir, 'export')
mkdirSync(exportDir, { recursive: true })
await app.evaluate(({}, d) => (globalThis.__resonance.testHooks.exportDir = d), exportDir)
await win.getByTestId('wrapped-export').click()
const exported = await until(() => { const f = readdirSync(exportDir).filter((x) => x.endsWith('.png')); return f.length ? f : null }, 6000)
const cardBox = await wcard.boundingBox()
const png = exported ? readFileSync(join(exportDir, exported[0])) : null
const pngW = png ? png.readUInt32BE(16) : 0
const pngH = png ? png.readUInt32BE(20) : 0
check('a Wrapped card exports as a PNG of the card', exported && Math.abs(pngW / pngH - cardBox.width / cardBox.height) < 0.02 && pngW >= Math.floor(cardBox.width) - 1, { exported, pngW, pngH, card: [Math.round(cardBox.width), Math.round(cardBox.height)] })
await win.keyboard.press('Escape')
check('Esc closes Wrapped', await until(async () => ((await wcard.count()) === 0 ? true : null), 2000))
await sleep(3500) // let the "Image saved" toast go before the next screenshots

// Home: recently played
await go(win, '#/')
const recentShelf = await win.getByRole('heading', { name: 'Recently played' }).isVisible().catch(() => false)
check('Home shows "Recently played"', recentShelf)
await shot(win, '27-home-recent')

// clear history from Settings (confirmation dialog)
await go(win, '#/settings')
await win.getByRole('button', { name: 'Clear history' }).click()
const confirmDlg = win.getByRole('alertdialog', { name: 'Clear your listening history?' })
const asked = await confirmDlg.waitFor({ timeout: 2000 }).then(() => true, () => false)
await sleep(350) // let the dialog finish fading in
await shot(win, '28-clear-history')
await confirmDlg.getByRole('button', { name: 'Clear history' }).click()
const clearedAll = await until(async () => ((await eventCount()) === 0 ? true : null), 3000)
await go(win, '#/stats')
const emptyStats = await win.getByText('Your stats start here').isVisible().catch(() => false)
check('Clear history asks first, then empties history and stats', asked && clearedAll && emptyStats, { asked, clearedAll, emptyStats })

/* ───────── 3d. M5: synced lyrics ───────── */
for (const t of lib.tracks) mockDurations[t.title] = Math.round(t.durationMs / 1000)
const heatwaveLrc = join(library, 'Compilations', 'Summer Selection', '02. Kito & Mara - Heatwave.lrc')
if (existsSync(heatwaveLrc)) unlinkSync(heatwaveLrc) // left over by an interrupted run
const panelBefore = await win.evaluate(async () => (await window.resonance.settings.get()).ui.rightPanel)
const lyricsState = () =>
  win.evaluate(() => {
    const v = document.querySelector('[data-np] [data-testid="lyrics-view"]') ?? document.querySelector('[data-testid="lyrics-view"]')
    const box = v?.querySelector('[data-testid="lyrics-synced"]')
    return {
      state: v?.getAttribute('data-state') ?? null,
      line: box ? Number(box.getAttribute('data-active-line')) : null,
      source: v?.querySelector('[data-testid="lyrics-source"]')?.textContent ?? null,
      text: v?.textContent?.slice(0, 120) ?? ''
    }
  })
const lyricsUntil = async (want, timeout = 6000) => (await until(async () => { const s = await lyricsState(); return s.state === want ? s : null }, timeout)) ?? (await lyricsState())
const playOnly = (id) => store((s, [i]) => s.playContext({ type: 'album', id: `lyrics-${i}`, name: 'Lyrics test', trackIds: [i] }, 0), id)
const hitsFor = (name, path = '/api/get') => lrclibHits.filter((h) => h.name === name && h.path === path).length
const moss = byTitle('Moss')

const lyricSearch = await win.evaluate(() => window.resonance.search.query('hollow glass'))
check('search finds a song by the words of the .lrc next to it (indexed by the scan)', lyricSearch.lyrics?.[0]?.id === moss.id && lyricSearch.lyrics[0].line === 'Water in the hollow glass', lyricSearch.lyrics)

await store((s, [ids]) => s.playContext({ type: 'album', id: 'lyrics-glass', name: 'Glass Gardens', trackIds: ids }, 0), glassTracks.map((t) => t.id))
await until(async () => (await P()).isPlaying, 4000)
await store((s) => s.pause())
await store((s) => s.seek(1000))
await win.getByTestId('lyrics-toggle').click()
const side = await lyricsUntil('synced')
check('the lyrics button opens the panel with the .lrc lyrics, synced', side.state === 'synced' && side.source === 'Lyrics from a .lrc file', side)
check('before the first line, the intro is the active line', side.line === -1, side.line)
check('no online lookup for a song with a .lrc file', hitsFor('Moss') === 0, lrclibHits.length)

await store((s) => s.seek(9300))
await sleep(500)
const words = await win.evaluate(() => [...document.querySelectorAll('[data-line="1"] .lyric-word')].map((w) => Number(w.style.getPropertyValue('--p') || 0)))
const atWords = await lyricsState()
check('word-by-word highlight sweeps through the active line', atWords.line === 1 && words.length === 6 && words[0] === 1 && Math.abs(words[1] - 0.5) < 0.01 && words.slice(2).every((p) => p === 0), { line: atWords.line, words })

await win.locator('[data-line="4"]').click()
await sleep(400)
const clickedPos = (await P()).positionMs
check('clicking a line seeks to it', Math.abs(clickedPos - 18000) < 300 && (await lyricsState()).line === 4, Math.round(clickedPos))

await store((s) => s.seek(17850))
await sleep(450)
const beforeOffset = (await lyricsState()).line
await win.getByTestId('lyrics-earlier').click()
await win.getByTestId('lyrics-earlier').click()
await sleep(450)
const offsetLabel = await win.getByTestId('lyrics-offset').textContent()
const withOffset = (await lyricsState()).line
await sleep(700)
const savedOffset = await app.evaluate((_e, id) => globalThis.__resonance.db.prepare('SELECT user_offset_ms AS ms FROM lyrics WHERE track_id = ?').get(id)?.ms, moss.id)
check('sync offset: +0.2 s shows the next line sooner and is saved for the song', beforeOffset === 3 && withOffset === 4 && offsetLabel === '+0.2 s' && savedOffset === 200, { beforeOffset, withOffset, offsetLabel, savedOffset })
await win.getByTestId('lyrics-offset').click()
await sleep(900)
const resetOffset = await app.evaluate((_e, id) => globalThis.__resonance.db.prepare('SELECT user_offset_ms AS ms FROM lyrics WHERE track_id = ?').get(id)?.ms, moss.id)
check('clicking the offset resets it', resetOffset === 0 && (await win.getByTestId('lyrics-offset').textContent()) === '±0.0 s', resetOffset)

await store((s) => s.seek(25200))
await sleep(600)
await win.mouse.move(5, 400)
await shot(win, '30-lyrics-panel')

// Now Playing: lyrics beside the cover when the song has some; L toggles them
await win.keyboard.press('f')
await win.locator('[data-np]').waitFor({ timeout: 3000 }).catch(() => {})
const npLyrics = await win.getByTestId('np-lyrics-layout').waitFor({ timeout: 3000 }).then(() => true, () => false)
await sleep(700)
const npPanelGone = (await win.locator('aside [data-testid="lyrics-view"]').count()) === 0
await shot(win, '31-now-playing-lyrics')
await win.keyboard.press('Control+l')
const npHidden = await until(async () => (await win.getByTestId('np-lyrics-layout').count()) === 0, 2000)
await win.keyboard.press('Control+l')
const npBack = await win.getByTestId('np-lyrics-layout').waitFor({ timeout: 2000 }).then(() => true, () => false)
check('Now Playing shows lyrics beside the cover; Ctrl+L hides and shows them; the panel underneath pauses', npLyrics && npHidden && npBack && npPanelGone, { npLyrics, npHidden, npBack, npPanelGone })
await win.setViewportSize({ width: 820, height: 760 })
await sleep(600)
await shot(win, '32-now-playing-lyrics-narrow')
await win.setViewportSize({ width: 1360, height: 860 })
await win.keyboard.press('Escape')
await until(async () => (await win.locator('[data-np]').count()) === 0, 2000)

// LRCLIB (mock): synced, then the main-process cache, "Search again", plain, instrumental, search fallback, not found
const heatwave = byTitle('Heatwave')
await playOnly(heatwave.id)
const hw = await lyricsUntil('synced')
check('LRCLIB: synced lyrics for a song without local ones', hw.state === 'synced' && hw.source === 'Lyrics from LRCLIB' && hitsFor('Heatwave') === 1, { ...hw, hits: hitsFor('Heatwave') })
const ua = lrclibHits.find((h) => h.name === 'Heatwave')?.ua ?? ''
check('LRCLIB requests identify the app, nothing about the user', /^Resonance\/\S+ \(personal desktop music player\)$/.test(ua), ua)
const again = await win.evaluate((id) => window.resonance.lyrics.get(id), heatwave.id)
check('lyrics are cached: asking again makes no request', again.synced && hitsFor('Heatwave') === 1, hitsFor('Heatwave'))
await win.getByTestId('lyrics-refetch').click()
await until(async () => hitsFor('Heatwave') === 2, 3000)
check('"Search again" asks LRCLIB again', hitsFor('Heatwave') === 2, hitsFor('Heatwave'))
await playOnly(byTitle('Golden Hour').id)
const gh = await lyricsUntil('plain')
check('LRCLIB: plain lyrics are shown unsynced', gh.state === 'plain' && gh.text.includes('Hold the evening tight'), gh)
await playOnly(byTitle('Café Noir').id)
const cn = await lyricsUntil('instrumental')
check('LRCLIB: an instrumental says so', cn.state === 'instrumental', cn)
await playOnly(byTitle('Pine Needles').id)
const pn = await lyricsUntil('synced')
check('LRCLIB: falls back to search within ±2 s when the exact lookup misses', pn.state === 'synced' && hitsFor('Pine Needles', '/api/search') === 1, { ...pn, search: hitsFor('Pine Needles', '/api/search') })
await playOnly(byTitle('Harbour Fog').id)
const hf = await lyricsUntil('not_found')
await sleep(300)
await shot(win, '33-lyrics-not-found')
check('a song with no lyrics anywhere says so', hf.state === 'not_found', hf)

// offline: no request at all, a hint instead; turning lyrics back on looks them up without a click
await win.evaluate(() => window.resonance.settings.set({ online: { enabled: false } }))
const sketch = byTitle('Sketch Two')
await playOnly(sketch.id)
const off = await lyricsUntil('offline')
await sleep(500)
check('online switch off: no request, a hint to turn lyrics on', off.state === 'offline' && hitsFor('Sketch Two') === 0, { ...off, hits: hitsFor('Sketch Two') })
await shot(win, '34-lyrics-offline')
await win.evaluate(() => window.resonance.settings.set({ online: { enabled: true } }))
const backOn = await lyricsUntil('not_found')
check('turning online back on looks the song up by itself', backOn.state === 'not_found' && hitsFor('Sketch Two') === 1, { ...backOn, hits: hitsFor('Sketch Two') })

// opt-in: found lyrics saved as a .lrc next to the song (never overwriting)
await win.evaluate(() => window.resonance.settings.set({ lyrics: { saveLrcFiles: true } }))
await playOnly(heatwave.id)
await lyricsUntil('synced')
await win.getByTestId('lyrics-refetch').click()
const savedLrc = await until(() => (existsSync(heatwaveLrc) ? readFileSync(heatwaveLrc, 'utf8') : null), 3000)
check('with "save next to songs" on, LRCLIB lyrics are written as a .lrc', !!savedLrc && savedLrc.includes('[ti:Heatwave]') && savedLrc.includes('[00:01.00]Sunlight on the water'), savedLrc?.slice(0, 80))
if (existsSync(heatwaveLrc)) unlinkSync(heatwaveLrc)
await win.evaluate(() => window.resonance.settings.set({ lyrics: { saveLrcFiles: false } }))

const lrclibSearch = await win.evaluate(() => window.resonance.search.query('sunlight on the water'))
check('search finds lyrics looked up online once they are stored', lrclibSearch.lyrics?.[0]?.id === heatwave.id, lrclibSearch.lyrics)
await go(win, `#/search?q=${encodeURIComponent('hollow glass')}`)
await win.getByTestId('search-lyrics').waitFor({ timeout: 3000 }).catch(() => {})
await shot(win, '35-search-lyrics')
await go(win, '#/settings')
await win.getByText('Online features').scrollIntoViewIfNeeded()
await win.evaluate(() => document.querySelector('main .scroll-overlay, .scroll-overlay')?.scrollBy(0, 220))
await sleep(300)
await shot(win, '36-settings-online')
await win.evaluate((p) => window.resonance.settings.set({ ui: { rightPanel: p } }), panelBefore)
await sleep(300)

/* ───────── 3e. M6: likes, Liked Songs, hide ───────── */
const fbState = () => win.evaluate(() => window.resonance.feedback.state())
await go(win, `#/album/${neon.id}`)
const likeRow = win.locator(`[role="row"][data-track-id="${neonTracks[1].id}"]`)
await likeRow.hover()
await likeRow.getByTestId('like-button').click()
const likedOne = await until(async () => ((await fbState()).liked.some((l) => l.id === neonTracks[1].id) ? true : null), 3000)
const likeToast = await win.getByText('Added to Liked Songs').isVisible().catch(() => false)
check('the heart in a song row likes it (saved in main, toast shown)', !!likedOne && likeToast, { likedOne, likeToast })
await sleep(150)
await likeRow.hover()
await shot(win, '40-like-row')

await playOnly(neonTracks[2].id)
await win.locator('body').click({ position: { x: 700, y: 300 } }).catch(() => {})
await win.keyboard.press('l')
const likedByKey = await until(async () => ((await fbState()).liked.some((l) => l.id === neonTracks[2].id) ? true : null), 3000)
const barHeart = await win.locator('footer [data-testid="like-button"]').getAttribute('aria-pressed').catch(() => null)
check('L likes the playing song; the player-bar heart shows it', !!likedByKey && barHeart === 'true', { likedByKey, barHeart })

const sideCount = await win.getByTestId('sidebar-liked').textContent()
await win.getByTestId('sidebar-liked').click()
await win.getByTestId('liked-page').waitFor({ timeout: 3000 }).catch(() => {})
await sleep(400)
const likedRows = await win.locator('[data-testid="liked-page"] [role="row"][data-track-id]').evaluateAll((rows) => rows.map((r) => Number(r.getAttribute('data-track-id'))))
check('Liked Songs lists liked songs, newest first; the sidebar shows the count', likedRows.join() === [neonTracks[2].id, neonTracks[1].id].join() && /2 songs/.test(sideCount ?? ''), { likedRows, sideCount })
await shot(win, '41-liked-songs')
await win.getByRole('button', { name: 'Play Liked Songs' }).click()
const likedCtx = await until(async () => { const p = await P(); return p.isPlaying && (await store((s) => s.context?.type)) === 'liked' ? true : null }, 3000)
check('Liked Songs plays as its own context', !!likedCtx)

const rowInLiked = win.locator(`[data-testid="liked-page"] [role="row"][data-track-id="${neonTracks[1].id}"]`)
await rowInLiked.click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Hide from recommendations' }).click()
const hiddenOne = await until(async () => ((await fbState()).hidden.includes(neonTracks[1].id) ? true : null), 3000)
await rowInLiked.click({ button: 'right' })
const unhideShown = await win.getByRole('menuitem', { name: 'Show in recommendations' }).isVisible().catch(() => false)
await win.keyboard.press('Escape')
check('the song menu hides a song from recommendations, and offers to show it again', !!hiddenOne && unhideShown, { hiddenOne, unhideShown })
await store((s) => s.pause())

/* ───────── 3f. M6: background audio analysis ───────── */
const fStatus = () => win.evaluate(() => window.resonance.features.status())
const analysisDone = await until(async () => {
  const st = await fStatus()
  return st.total > 0 && (st.analyzed + st.failed >= st.total || st.paused === 'battery') ? st : null
}, 90000, 500)
const fRows = await mainDb("SELECT COUNT(*) AS n, SUM(error IS NULL) AS ok, SUM(key IS NOT NULL) AS keyed, MIN(spectral_centroid) AS cmin, MAX(spectral_centroid) AS cmax, SUM(length(vector) = 88) AS vectors FROM audio_features")
const fr = fRows[0]
const onBattery = analysisDone?.paused === 'battery'
check('background analysis covers the library (key, timbre, vector per song)', !!analysisDone && (onBattery || (analysisDone.analyzed >= analysisDone.total - 1 && fr.ok >= analysisDone.total - 1 && fr.keyed >= fr.ok - 1 && fr.vectors === fr.ok && fr.cmax > fr.cmin)), { analysisDone, fr })
const windowsAfter = await until(async () => {
  const w = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((x) => ({ visible: x.isVisible(), title: x.getTitle() })))
  return w.length === 1 ? w : null
}, 10000, 500)
check('the hidden analysis window never shows and closes when done', !!windowsAfter && windowsAfter[0].title !== 'Resonance analysis', windowsAfter)
const fDetail = await mainDb("SELECT t.title, f.bpm, f.key, f.scale, round(f.spectral_centroid) AS centroid, round(f.loudness_lufs, 1) AS loud FROM audio_features f JOIN tracks t ON t.id = f.track_id WHERE f.error IS NULL ORDER BY t.title LIMIT 4")
console.log('  analysed sample:', JSON.stringify(fDetail))

/* ───────── 3g. M6: Made for you, radio, autoplay, Smart Shuffle ───────── */
const mixesNow = await until(async () => {
  const m = await win.evaluate(() => window.resonance.recs.home()).catch(() => [])
  return m.length ? m : null
}, 20000, 500)
report.data.mixes = mixesNow?.map((m) => `${m.key}: ${m.trackCount}${m.coldStart ? ' (cold start)' : ''}`)
check('the recommender makes mixes from the library and listening history', !!mixesNow && mixesNow[0].key === 'daily-1' && mixesNow.every((m) => m.trackCount >= 5), report.data.mixes)
const mixRowsDb = await mainDb('SELECT (SELECT COUNT(*) FROM mixes) AS mixes, (SELECT COUNT(*) FROM mix_tracks) AS tracks')
check('mixes are kept in the database for the day', mixRowsDb[0].mixes === mixesNow?.length && mixRowsDb[0].tracks === mixesNow?.reduce((n, m) => n + m.trackCount, 0), mixRowsDb[0])
const hiddenId = neonTracks[1].id
const inMixes = await win.evaluate(async (keys) => (await Promise.all(keys.map((k) => window.resonance.recs.mix(k)))).flatMap((d) => d?.trackIds ?? []), mixesNow?.map((m) => m.key) ?? [])
check('a song hidden from recommendations is in no mix', inMixes.length > 0 && !inMixes.includes(hiddenId), { hiddenId, total: inMixes.length })

await go(win, '#/')
await win.getByTestId('made-for-you').waitFor({ timeout: 8000 }).catch(() => {})
await sleep(600)
const mixCards = await win.locator('[data-testid="mix-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-mix')))
check('Home shows a "Made for you" shelf', mixCards.length > 0 && mixCards.join() === (mixesNow ?? []).slice(0, mixCards.length).map((m) => m.key).join(), mixCards)
await shot(win, '42-home-mixes')

await win.locator('[data-testid="mix-card"]').first().click()
await win.getByTestId('mix-page').waitFor({ timeout: 5000 }).catch(() => {})
await sleep(600)
const mixTitle = (await win.locator('[data-testid="mix-page"] h1').textContent().catch(() => '')) ?? ''
const mixRows = await win.locator('[data-testid="mix-page"] [role="row"][data-track-id]').count()
check('a mix opens on its own page (title, songs, why it was made)', mixTitle === 'Daily Mix 1' && mixRows >= Math.min(8, mixesNow?.[0].trackCount ?? 0), { mixTitle, mixRows })
await win.getByRole('button', { name: `Play ${mixTitle}`, exact: true }).click()
const mixPlaying = await until(async () => { const p = await P(); return p.isPlaying && p.contextType === 'mix' ? p : null }, 4000)
check('a mix plays as its own context', !!mixPlaying, { contextType: (await P()).contextType })
await shot(win, '43-mix-page')

// song radio from the song menu: starts with that song, then similar ones, in order
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Go to song radio' }).click()
const radioP = await until(async () => { const p = await P(); return p.contextType === 'radio' && p.currentId === neonTracks[0].id && p.isPlaying ? p : null }, 6000)
const radioCtx = await store((s) => s.context && { id: s.context.id, name: s.context.name, n: s.context.trackIds.length, ids: s.context.trackIds })
const radioToast = await win.getByText(`Playing ${neonTracks[0].title} Radio`).first().isVisible().catch(() => false)
check('"Go to song radio" plays a station from that song, in order', !!radioP && !radioP.shuffle && radioCtx?.id === `track:${neonTracks[0].id}` && radioCtx.n >= 3 && !radioCtx.ids.includes(hiddenId) && radioToast, { radioCtx, radioToast })

// autoplay: as an album ends, similar songs are lined up after it
await win.evaluate(() => window.resonance.settings.set({ autoplay: true }))
await store((s) => s.clearQueue()) // songs queued by hand play before autoplay is needed
await go(win, `#/album/${glass.id}`)
await win.locator(`[role="row"][data-track-id="${glassTracks[glassTracks.length - 1].id}"]`).dblclick()
const auto = await until(async () => { const p = await P(); return p.contextType === 'album' && p.autoplay.length ? p : null }, 8000)
check('autoplay lines up similar songs when the album is about to end', !!auto && auto.autoplay.every((id) => !glassTracks.some((t) => t.id === id) && id !== hiddenId), auto?.autoplay)
if (!(await win.locator('aside[aria-label="Queue"]').isVisible().catch(() => false))) await win.getByRole('button', { name: 'Queue', exact: true }).click()
await win.locator('aside[aria-label="Queue"]').getByText('Autoplay: similar songs').waitFor({ timeout: 4000 }).catch(() => {})
const autoText = await win.locator('aside[aria-label="Queue"]').innerText().catch(() => '')
check('the queue panel lists the autoplay songs', autoText.includes('Autoplay: similar songs'), autoText.slice(0, 240))

// Smart Shuffle on a 12-song context: picks from outside it, marked ✨ in the queue and the player bar
const smartSet = lib.tracks.filter((t) => t.playable).slice(0, 12).map((t) => t.id)
await store((s, [ids]) => s.playContext({ type: 'album', id: 'smart-test', name: 'Smart test', trackIds: ids }, 0), smartSet)
await until(async () => (await P()).isPlaying, 4000)
const shuffleBtn = win.locator('footer [data-testid="shuffle-button"]')
await shuffleBtn.click()
await shuffleBtn.click()
const smartOn = await until(async () => { const p = await P(); return p.smart && p.smartQ.length ? p : null }, 8000)
check('Smart Shuffle adds songs from outside the context (never hidden ones)', !!smartOn && smartOn.smartQ.every((e) => !smartSet.includes(e.trackId) && e.trackId !== hiddenId), smartOn?.smartQ)
await sleep(400)
const sparkles = await win.locator('aside[aria-label="Queue"] [data-testid="smart-pick"]').count()
check('the queue panel marks the Smart Shuffle picks', sparkles >= 1, sparkles)
await shot(win, '44-smart-shuffle')
const pickUid = await store((s) => s.queue.smartQ[0]?.item.uid)
await store((s, [u]) => s.jumpToSmart(u), pickUid)
await sleep(400)
const onPick = await P()
const badge = await win.locator('footer [data-testid="smart-pick-badge"]').isVisible().catch(() => false)
check('a pick plays as a Smart Shuffle song, marked in the player bar', onPick.origin === 'smart' && badge, { origin: onPick.origin, badge })
await shuffleBtn.click()
await sleep(300)
const offAgain = await P()
check('the third press ends shuffle and drops the picks', !offAgain.shuffle && !offAgain.smart && offAgain.smartQ.length === 0, { shuffle: offAgain.shuffle, smart: offAgain.smart, n: offAgain.smartQ.length })
await win.getByRole('button', { name: 'Hide queue', exact: true }).click().catch(() => {})

// Settings: the Recommendations section, with live analysis progress
await go(win, '#/settings')
const recsSection = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Recommendations', exact: true }) })
await recsSection.getByTestId('analysis-status').waitFor({ timeout: 5000 }).catch(() => {})
const recsText = await recsSection.innerText().catch(() => '')
check('Settings has a Recommendations section (autoplay, Smart Shuffle, analysis progress)', recsText.includes('Autoplay') && recsText.includes('Offer Smart Shuffle') && /songs analysed/.test(recsText), recsText.slice(0, 300))
await recsSection.scrollIntoViewIfNeeded().catch(() => {})
await recsSection.screenshot({ path: join(outDir, '45-settings-recs.png') }).catch(() => {})
await store((s) => s.pause())

/* ───────── 3h. M7: playback settings (equalizer, normalisation, crossfade) ───────── */
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).dblclick()
await until(async () => (await P()).isPlaying, 4000)
await go(win, '#/settings')
const playbackSection = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Playback', exact: true }) })
await playbackSection.getByTestId('equalizer').waitFor({ timeout: 5000 }).catch(() => {})
await playbackSection.getByRole('button', { name: 'Bass boost', exact: true }).click()
const eqOn = await until(async () => {
  const e = (await P()).engine
  return e?.eq && e.eq[0] > 0 && e.preamp < 1 ? e : null
}, 4000)
const eqSaved = await win.evaluate(() => window.resonance.settings.get().then((s) => s.playback))
check('an equalizer preset shapes the sound at once, with headroom so boosts don’t clip', !!eqOn && eqSaved.eqEnabled && eqSaved.eqPreset === 'bassBoost', { eq: eqOn?.eq, preamp: eqOn?.preamp, preset: eqSaved.eqPreset })
await playbackSection.getByRole('group', { name: 'Normalize volume' }).getByRole('button', { name: 'Off', exact: true }).click()
const normOff = await until(async () => ((await P()).engine?.gainDb === 0 ? true : null), 3000)
await playbackSection.getByRole('group', { name: 'Normalize volume' }).getByRole('button', { name: 'Song', exact: true }).click()
const normTrack = await until(async () => {
  const s = await win.evaluate(() => window.resonance.settings.get().then((x) => x.playback.normalization))
  const g = (await P()).engine?.gainDb
  return s === 'track' && typeof g === 'number' && Number.isFinite(g) ? { s, g } : null
}, 4000)
check('loudness normalisation can be switched per song, and off', !!normOff && !!normTrack, normTrack)
const xfThumb = playbackSection.getByTestId('crossfade').getByRole('slider')
await xfThumb.focus()
for (let i = 0; i < 4; i++) await win.keyboard.press('ArrowRight')
const xfSaved = await until(async () => {
  const s = await win.evaluate(() => window.resonance.settings.get().then((x) => x.playback.crossfadeSec))
  return s === 4 ? s : null
}, 3000)
const xfLabel = await playbackSection.getByTestId('crossfade').innerText().catch(() => '')
check('the crossfade slider saves its length', xfSaved === 4 && /4 s/.test(xfLabel), { xfSaved, xfLabel })
// output devices (D228): tick several and the sound plays on all of them at once. The system's list is pretended
// (real ids when the machine has two, so the real devices open; none of it audible: the volume is turned down)
const prevVolume = await store((s) => s.volume)
await store((s) => s.setVolume(0.05))
const outputsBox = playbackSection.getByTestId('outputs')
const outRow = (id) => outputsBox.locator(`[data-testid="output-row"][data-device="${id}"]`)
const outState = async () => (await P()).engine.output
const outSaved = () => win.evaluate(() => window.resonance.settings.get().then((s) => s.playback.outputs))
const realOuts = await win.evaluate(() => window.__resonanceDebug.outputs.devices())
const canMulti = realOuts.length >= 2
const devA = canMulti ? { ...realOuts[0], groupId: 'test-A' } : { id: 'fake-a', label: 'Test speakers', groupId: 'test-A' }
const devB = canMulti ? { ...realOuts[1], groupId: 'test-B' } : { id: 'fake-b', label: 'Test headphones', groupId: 'test-B' }
const pretend = (list) => win.evaluate((l) => window.__resonanceDebug.outputs.pretend(l), list)
await pretend([devA, devB])
await outRow(devA.id).waitFor({ timeout: 4000 })
await outputsBox.scrollIntoViewIfNeeded().catch(() => {})
const outRows = await outputsBox.getByTestId('output-row').count()
const out0 = await outState()
const outStatus0 = await outputsBox.getByTestId('outputs-status').innerText()
check('Settings lists the audio devices; with none ticked the sound goes to the system’s default device', outRows === 2 && out0.mode === 'default' && out0.toDestination && out0.taps.length === 0 && /system’s default/.test(outStatus0), { outRows, mode: out0.mode, outStatus0 })
if (canMulti) {
  await outRow(devA.id).getByRole('switch').click()
  await outRow(devB.id).getByRole('switch').click()
  const multi = await until(async () => {
    const o = await outState()
    return o.mode === 'multi' && o.taps.length === 1 ? o : null
  }, 6000)
  const twoSaved = await outSaved()
  const outStatus1 = await outputsBox.getByTestId('outputs-status').innerText()
  const delaySliders = await outputsBox.getByTestId('output-delay').count()
  // one of the two has the context's own output (the clock), the other a stream on its own device
  const tapDevice = multi?.taps[0]?.id
  check('ticking two devices plays on both at once: one has the context’s own output, the other a stream on its own device, the music going on', !!multi && multi.taps.length === 1 && multi.taps[0].playing && multi.taps[0].sink === tapDevice && [multi.primary?.id, tapDevice].sort().join() === [devA.id, devB.id].sort().join() && multi.toDestination === false && twoSaved.length === 2 && /Playing on 2 devices at once/.test(outStatus1) && delaySliders === 2 && (await P()).isPlaying, { multi, twoSaved: twoSaved.map((c) => c.id), outStatus1, delaySliders })
  await outputsBox.screenshot({ path: join(outDir, '46b-settings-outputs.png') }).catch(() => {})
  const delaySlider = outputsBox.getByTestId('output-delay').nth(1).getByRole('slider')
  await delaySlider.focus()
  for (let i = 0; i < 5; i++) await win.keyboard.press('ArrowRight')
  const delayOf = (o, id) => o.taps.find((tp) => tp.id === id)?.delayMs ?? (o.primary?.id === id ? o.primary.delayMs : -1)
  const tapBefore = (await outState()).taps[0]?.uid
  const delayed = await until(async () => {
    const [s, o] = [await outSaved(), await outState()]
    return s[1]?.delayMs === 50 && delayOf(o, devB.id) === 50 && delayOf(o, devA.id) === 0 ? { saved: s[1].delayMs, applied: delayOf(o, devB.id) } : null
  }, 4000)
  const sameTaps = (await outState()).taps[0]?.uid === tapBefore
  check('a device’s delay lines it up with a slower one: saved, and applied to that device only, without restarting the streams', !!delayed && sameTaps, delayed)
  // one is unplugged: the other keeps playing, the unplugged one stays in the list and comes back when plugged in
  await pretend([devA])
  const unplugged = await until(async () => {
    const o = await outState()
    return o.mode === 'single' && o.missing.length === 1 && o.taps.length === 0 && o.primary === null ? o : null
  }, 5000)
  const absentRows = await outputsBox.getByTestId('output-row').filter({ hasText: 'Not connected' }).count()
  const stillOn = (await P()).isPlaying
  await pretend([devA, devB])
  const replugged = await until(async () => {
    const o = await outState()
    return o.mode === 'multi' && o.taps.length === 1 && delayOf(o, devB.id) === 50 ? o : null
  }, 6000)
  check('an unplugged device drops out while the music goes on, stays listed as not connected, and plays again when plugged back in, with its delay', !!unplugged && absentRows === 1 && stillOn && !!replugged, { unplugged: unplugged?.mode, absentRows, stillOn, replugged: replugged?.mode })
  // one device alone: the context's own output moves there; nothing ticked: back to the default
  await outRow(devB.id).getByRole('switch').click()
  const single = await until(async () => {
    const o = await outState()
    return o.mode === 'single' && o.taps.length === 0 && o.toDestination ? o : null
  }, 5000)
  await outRow(devA.id).getByRole('switch').click()
  const back = await until(async () => {
    const o = await outState()
    return o.mode === 'default' && o.taps.length === 0 && o.toDestination && o.contextSink === '' ? o : null
  }, 5000)
  const savedNone = await outSaved()
  check('one device ticked plays there alone; none ticked goes back to the system’s default', !!single && !!back && savedNone.length === 0 && (await P()).isPlaying, { single: single?.mode, back: back?.mode, savedNone: savedNone.length })
  // a device the system won't open: the others still play, and the row says so
  const ghost = { id: 'ghost-device', label: 'Speakers that won’t open', groupId: 'test-G' }
  await pretend([devA, ghost])
  await outRow(devA.id).getByRole('switch').click()
  await outRow(ghost.id).getByRole('switch').click()
  const refused = await until(async () => {
    const o = await outState()
    return o.mode === 'single' && o.failed.join() === 'ghost-device' && o.taps.length === 0 ? o : null
  }, 6000)
  const failedNote = await outRow(ghost.id).innerText()
  check('a device that won’t open is skipped and marked; the music plays on the others', !!refused && /Couldn’t play here/.test(failedNote) && (await P()).isPlaying, { mode: refused?.mode, failed: refused?.failed, failedNote })
} else {
  // no two real outputs here (a build machine): the devices the test pretends can't open, and playback goes on
  await outRow(devA.id).getByRole('switch').click()
  await outRow(devB.id).getByRole('switch').click()
  const refused = await until(async () => {
    const o = await outState()
    return o.mode === 'default' && o.failed.length === 2 && o.taps.length === 0 ? o : null
  }, 6000)
  check('fewer than two real outputs here: two pretended devices can’t open, and the music still plays on the default', !!refused && (await P()).isPlaying, refused)
}
await win.evaluate(() => window.resonance.settings.set({ playback: { outputs: [] } }))
await pretend(null)
await until(async () => ((await outState()).mode === 'default' ? true : null), 5000)
await store((s, [v]) => s.setVolume(v), prevVolume)
await playbackSection.scrollIntoViewIfNeeded().catch(() => {})
await playbackSection.screenshot({ path: join(outDir, '46-settings-playback.png') }).catch(() => {})
await win.evaluate(() => window.resonance.settings.set({ playback: { crossfadeSec: 0, eqEnabled: false, normalization: 'auto' } }))
await store((s) => s.pause())

/* ───────── 3i. M7: playlists ───────── */
const plApi = (fn, ...args) => win.evaluate(([f, a]) => new Function('api', 'args', `return (${f})(api, args)`)(window.resonance.playlists, a), [fn.toString(), args])
const plEntries = (id) => mainDb('SELECT id, track_id AS trackId, title FROM playlist_entries WHERE playlist_id = ? ORDER BY pos, id', id)

// create from the sidebar "+"
await win.getByTestId('sidebar-create').click()
await win.getByTestId('create-playlist').click()
await win.getByTestId('playlist-page').waitFor({ timeout: 5000 }).catch(() => {})
const pl1Title = await win.locator('[data-testid="playlist-page"] h1').textContent().catch(() => '')
const pl1 = Number(await win.getByTestId('playlist-page').getAttribute('data-playlist-id').catch(() => 0))
check('"+" → New playlist creates "My playlist #1" and opens it', pl1 > 0 && pl1Title === 'My playlist #1', { pl1, pl1Title })

// add from a song's right-click menu
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[0].id}"]`).click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Add to playlist' }).hover()
await win.getByRole('menuitem', { name: 'My playlist #1' }).click()
const addedToast = await win.getByText('Added to My playlist #1').first().isVisible().catch(() => false)
const afterMenu = await until(async () => { const e = await plEntries(pl1); return e.length === 1 ? e : null }, 3000)
check('"Add to playlist" in the song menu adds it, with a confirmation', !!afterMenu && afterMenu[0].trackId === neonTracks[0].id && addedToast, { afterMenu, addedToast })

// drag a song onto the playlist in the sidebar (the app's own drag handlers, driven with DragEvents)
const dragTo = (src, dst) =>
  win.evaluate(([s, d]) => {
    const dt = new DataTransfer()
    const a = document.querySelector(s)
    const b = document.querySelector(d)
    if (!a || !b) return false
    const r = b.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 10, clientY: r.top + r.height / 2 }
    a.dispatchEvent(new DragEvent('dragstart', at))
    b.dispatchEvent(new DragEvent('dragenter', at))
    b.dispatchEvent(new DragEvent('dragover', at))
    b.dispatchEvent(new DragEvent('drop', at))
    a.dispatchEvent(new DragEvent('dragend', at))
    return true
  }, [src, dst])
const dragged = await dragTo(`[role="row"][data-track-id="${neonTracks[1].id}"]`, `[data-testid="sidebar-playlist"][data-playlist-id="${pl1}"]`)
const afterDrag = await until(async () => { const e = await plEntries(pl1); return e.length === 2 ? e : null }, 3000)
check('dragging a song onto a sidebar playlist adds it', dragged && afterDrag?.[1].trackId === neonTracks[1].id, afterDrag)

// a whole album from its card menu; songs already there are skipped
await go(win, '#/library/albums')
await win.locator('[role="link"]', { hasText: 'Neon Coast' }).first().click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Add to playlist' }).hover()
await win.getByRole('menuitem', { name: 'My playlist #1' }).click()
const afterAlbum = await until(async () => { const e = await plEntries(pl1); return e.length === neonTracks.filter((t) => t.playable).length ? e : null }, 3000)
const skipToast = await win.getByText(/already there/).first().isVisible().catch(() => false)
check('adding an album skips the songs already in the playlist', !!afterAlbum && skipToast && new Set(afterAlbum.map((e) => e.trackId)).size === afterAlbum.length, { n: afterAlbum?.length, skipToast })

// the playlist page: rows, reorder with Alt+↑ and by dragging, rename, play
await go(win, `#/playlist/${pl1}`)
await win.locator('[data-testid="playlist-rows"] [data-entry-id]').first().waitFor({ timeout: 4000 }).catch(() => {})
const rowsBefore = await plEntries(pl1)
await win.locator(`[data-entry-id="${rowsBefore[1].id}"]`).focus()
await win.keyboard.press('Alt+ArrowUp')
const afterKey = await until(async () => { const e = await plEntries(pl1); return e[0].id === rowsBefore[1].id ? e : null }, 3000)
check('Alt+↑ moves a song up in the playlist', !!afterKey, afterKey?.slice(0, 3).map((e) => e.id))
const order1 = (await plEntries(pl1)).map((e) => e.id)
const movedDrag = await win.evaluate(([fromId, toId]) => {
  const dt = new DataTransfer()
  const a = document.querySelector(`[data-entry-id="${fromId}"]`)
  const b = document.querySelector(`[data-entry-id="${toId}"]`)
  if (!a || !b) return false
  const r = b.getBoundingClientRect()
  const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 40, clientY: r.bottom - 4 }
  a.dispatchEvent(new DragEvent('dragstart', at))
  b.parentElement.dispatchEvent(new DragEvent('dragover', at))
  b.parentElement.dispatchEvent(new DragEvent('drop', at))
  a.dispatchEvent(new DragEvent('dragend', at))
  return true
}, [order1[0], order1[2]])
const afterDragMove = await until(async () => { const e = (await plEntries(pl1)).map((x) => x.id); return e[2] === order1[0] ? e : null }, 3000)
check('dragging a row below another reorders the playlist', movedDrag && !!afterDragMove, { before: order1.slice(0, 4), after: afterDragMove?.slice(0, 4) })

await win.getByTestId('playlist-more').click()
await win.getByTestId('menu-edit-details').click()
await win.getByTestId('details-name').fill('Road Trip')
await win.locator('[data-testid="details-editor"] textarea').fill('Windows down, volume up')
await win.getByTestId('details-save').click()
const renamed = await until(async () => {
  const h = await win.locator('[data-testid="playlist-page"] h1').textContent().catch(() => '')
  const side = await win.locator(`[data-testid="sidebar-playlist"][data-playlist-id="${pl1}"]`).innerText().catch(() => '')
  return h === 'Road Trip' && side.includes('Road Trip') ? { h, side } : null
}, 3000)
const desc = await win.locator('[data-testid="playlist-page"]').getByText('Windows down, volume up').isVisible().catch(() => false)
check('Edit details renames the playlist everywhere and sets its description', !!renamed && desc, { renamed, desc })
await shot(win, '47-playlist-page')
await win.getByRole('button', { name: 'Play Road Trip', exact: true }).click()
const plPlaying = await until(async () => { const p = await P(); return p.isPlaying && p.contextType === 'playlist' ? p : null }, 4000)
const firstEntry = (await plEntries(pl1))[0]
check('a playlist plays in its own order, as its own context', !!plPlaying && plPlaying.currentId === firstEntry.trackId, { current: plPlaying?.currentId, first: firstEntry.trackId })
await store((s) => s.pause())

// remove a song from the playlist via its menu
const lastEntry = (await plEntries(pl1)).at(-1)
await win.locator(`[data-entry-id="${lastEntry.id}"]`).click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Remove from this playlist' }).click()
const plAfterRemove = await until(async () => { const e = await plEntries(pl1); return e.every((x) => x.id !== lastEntry.id) ? e : null }, 3000)
check('"Remove from this playlist" removes just that entry', !!plAfterRemove && plAfterRemove.length === afterAlbum.length - 1, plAfterRemove?.length)

// export as M3U8 (no dialog in tests)
for (const f of readdirSync(exportDir)) if (f.endsWith('.m3u8')) unlinkSync(join(exportDir, f))
await win.getByTestId('playlist-more').click()
await win.getByTestId('menu-export').click()
const m3uFile = await until(() => { const f = readdirSync(exportDir).find((x) => x.endsWith('.m3u8')); return f ?? null }, 4000)
const m3u = m3uFile ? readFileSync(join(exportDir, m3uFile), 'utf8') : ''
check('"Export as M3U" writes an extended M3U with every song', m3uFile === 'Road Trip.m3u8' && m3u.includes('#EXTM3U') && m3u.includes('#PLAYLIST:Road Trip') && (m3u.match(/#EXTINF:/g) ?? []).length === plAfterRemove?.length, { m3uFile, lines: m3u.split('\n').length })

// smart playlist: album is "Neon Coast"
await win.getByTestId('sidebar-create').click()
await win.getByTestId('create-smart').click()
await win.getByTestId('smart-editor').waitFor({ timeout: 4000 }).catch(() => {})
await win.getByTestId('smart-name').fill('Neon only')
const rule = win.getByTestId('smart-rule').first()
await rule.locator('select').nth(0).selectOption('album')
await rule.locator('select').nth(1).selectOption('is')
await rule.locator('input').first().fill('neon coast')
await win.getByTestId('smart-sort').selectOption('title')
const previewText = await until(async () => { const tx = await win.getByTestId('smart-preview').innerText().catch(() => ''); return /^\d+ songs? right now/.test(tx) ? tx : null }, 4000)
await shot(win, '48-smart-editor')
await win.getByTestId('smart-save').click()
await win.getByTestId('playlist-page').waitFor({ timeout: 5000 }).catch(() => {})
await sleep(600)
const smartId = Number(await win.getByTestId('playlist-page').getAttribute('data-playlist-id').catch(() => 0))
const smartRows = await win.locator('[data-testid="playlist-rows"] [data-entry-id]').count()
const smartKind = await win.locator('[data-testid="playlist-page"]').getByText('Smart playlist', { exact: true }).first().isVisible().catch(() => false)
check('a smart playlist holds the songs its rules match (live preview in the editor)', smartId > 0 && smartKind && smartRows === neonTracks.length && previewText?.startsWith(`${neonTracks.length} `), { smartRows, previewText, neon: neonTracks.length })

// import: Spotify account data, an Exportify CSV and an M3U; one song isn't in the library
const importDir = join(outDir, 'import')
mkdirSync(importDir, { recursive: true })
const pick = (t) => ({ trackName: t.title, artistName: t.artist, albumName: t.album ?? '' })
writeFileSync(
  join(importDir, 'Playlist1.json'),
  JSON.stringify({
    playlists: [
      { name: 'Spotify Favourites', items: [{ track: pick(neonTracks[2]) }, { track: pick(glassTracks[0]) }, { track: { trackName: 'Night Bus', artistName: 'Lumen', albumName: 'City Lights' } }] },
      { name: 'Empty one', items: [] }
    ]
  })
)
const csvRow = (t) => [t.title, t.artist, t.album ?? '', String(t.durationMs)].map((v) => `"${v.replace(/"/g, '""')}"`).join(',')
writeFileSync(join(importDir, 'exportify.csv'), ['"Track Name","Artist Name(s)","Album Name","Track Duration (ms)"', csvRow(glassTracks[1]), csvRow(neonTracks[3])].join('\r\n'))
writeFileSync(join(importDir, 'old player.m3u8'), ['#EXTM3U', `#EXTINF:30,${neonTracks[0].artist} - ${neonTracks[0].title}`, neonTracks[0].path, 'https://radio.example/stream', glassTracks[2].path].join('\n'))
await app.evaluate(({}, files) => (globalThis.__resonance.testHooks.openFiles = files), ['Playlist1.json', 'exportify.csv', 'old player.m3u8'].map((f) => join(importDir, f)))
await go(win, '#/library/playlists')
await win.getByTestId('open-import').click()
await win.getByTestId('import-choose').click()
await win.getByTestId('import-preview').waitFor({ timeout: 15000 }).catch(() => {})
await sleep(400)
const cards = await win.locator('[data-testid="import-card"]').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')))
check('import reads Spotify data, CSV and M3U, and finds the songs in the library', cards.length === 3 && /2 found.*1 not in library/.test(cards[0]) && /2 found/.test(cards[1]) && /2 found/.test(cards[2]), cards)
await shot(win, '49-import-review')
await win.getByTestId('import-commit').click()
await win.getByTestId('playlist-page').waitFor({ timeout: 6000 }).catch(() => {})
await sleep(700)
await app.evaluate(() => (globalThis.__resonance.testHooks.openFiles = null))
const imported = await mainDb("SELECT p.id, p.name, p.source, COUNT(e.id) AS n, SUM(e.track_id IS NULL) AS missing FROM playlists p JOIN playlist_entries e ON e.playlist_id = p.id WHERE p.source IS NOT NULL GROUP BY p.id ORDER BY p.id")
check('imported playlists keep songs you don’t have as placeholders', imported.length === 3 && imported[0].name === 'Spotify Favourites' && imported[0].missing === 1 && imported.slice(1).every((p) => p.missing === 0 && p.n === 2), imported)
const missingRow = win.locator('[data-testid="playlist-rows"] [data-missing]').first()
const missingText = await missingRow.innerText().catch(() => '')
await missingRow.click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Find in store' }).hover()
await win.getByRole('menuitem', { name: 'Bandcamp' }).waitFor({ timeout: 3000 }).catch(() => {})
const storeItems = await win.getByRole('menuitem', { name: /Bandcamp|Qobuz|7digital|Apple Music|Amazon Music/ }).count()
await win.keyboard.press('Escape')
await win.keyboard.press('Escape')
check('a placeholder shows as "Not in your library", with store searches in its menu', missingText.includes('Night Bus') && missingText.includes('Not in your library') && storeItems === 5, { missingText: missingText.replace(/\s+/g, ' '), storeItems })
await shot(win, '50-playlist-placeholder')

// the song arrives in a music folder: the placeholder fills in
const nbDir = join(library, 'Placeholder Test')
mkdirSync(nbDir, { recursive: true })
copyFileSync(join(library, 'Loose', 'Lumen - Afterglow.mp3'), join(nbDir, 'Lumen - Night Bus.mp3'))
const filled = await until(async () => {
  const r = await mainDb("SELECT e.track_id AS trackId FROM playlist_entries e WHERE e.title = 'Night Bus'")
  return r[0]?.trackId ? r[0] : null
}, 30000, 500)
check('a placeholder fills in when a matching song is added to the library', !!filled, filled)
rmSync(nbDir, { recursive: true, force: true })
await until(() => win.evaluate(async () => !(await window.resonance.library.getTracks(0, 5000)).rows.some((t) => t.title === 'Night Bus')), 20000, 500)

// search finds playlists; delete from the sidebar
await go(win, '#/search?q=road')
await sleep(900)
const searchPl = await win.locator('[data-testid="search-results"]').getByText('Road Trip', { exact: true }).first().isVisible().catch(() => false)
check('search finds playlists by name', searchPl)
await win.locator(`[data-testid="sidebar-playlist"][data-playlist-id="${smartId}"]`).click({ button: 'right' })
await win.getByRole('menuitem', { name: 'Delete' }).click()
await win.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
const gone = await until(async () => ((await mainDb('SELECT COUNT(*) AS n FROM playlists WHERE id = ?', smartId))[0].n === 0 ? true : null), 3000)
const sideGone = (await win.locator(`[data-testid="sidebar-playlist"][data-playlist-id="${smartId}"]`).count()) === 0
check('a playlist is deleted after confirming, and leaves the sidebar', !!gone && sideGone)
await go(win, '#/library/playlists')
await sleep(500)
await shot(win, '51-library-playlists')
report.data.playlists = await plApi((api) => api.list().then((l) => l.map((p) => `${p.name}: ${p.trackCount}${p.missingCount ? ` +${p.missingCount} missing` : ''}`)))

/* ───────── 3i½. Free downloads for placeholders (D186–D195), from the mock Internet Archive ───────── */
{
  const [freePl] = await plApi(
    (api, [items]) => api.importCommit([{ name: 'Free finds', source: 'text', items, trackIds: items.map(() => null) }]),
    [
      { title: 'Open Road', artist: 'Free Signal', album: 'Netlabel Sampler', durationMs: 30_000, isrc: null },
      { title: 'Famous Hit', artist: 'Big Label Star', album: null, durationMs: 200_000, isrc: null }
    ]
  )
  await go(win, `#/playlist/${freePl}`)
  await win.getByTestId('find-free-downloads').click()
  await win.getByTestId('free-list').waitFor({ timeout: 15000 }).catch(() => {})
  await sleep(300)
  const rows = await win.locator('[data-testid="free-match"]').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')))
  const ticked = await win.locator('[data-testid="free-pick"]').evaluateAll((els) => els.map((e) => e.checked))
  const notFound = await win.getByTestId('free-not-found').innerText().catch(() => '')
  const downloads = () => freeHits.filter((h) => h.path.startsWith('/ia/download/')).length
  const asked = freeHits.filter((h) => h.path === '/ia/advancedsearch.php').map((h) => h.q.q)
  check(
    'free downloads find a placeholder’s song on a free source, with its licence; only artist and title are sent',
    rows.length === 1 && /Open Road/.test(rows[0]) && /CC BY 4\.0/.test(rows[0]) && /Internet Archive/.test(rows[0]) && ticked[0] === true && /1 more song/.test(notFound) && asked.length === 2 && asked.every((q) => /^collection:\(netlabels OR etree\) AND mediatype:audio AND creator:\(/.test(q)) && freeHits.every((h) => h.ua?.startsWith('Resonance/')),
    { rows, ticked, notFound, asked }
  )
  await shot(win, '51b-free-downloads')
  await win.getByTestId('free-review').click()
  await win.getByTestId('free-confirm').waitFor({ timeout: 3000 }).catch(() => {})
  const confirmItems = await win.locator('[data-testid="free-confirm-item"]').count()
  const folderShown = await win.getByTestId('free-folder').innerText().catch(() => '')
  check('nothing downloads before the confirmation, which lists each song and the folder', downloads() === 0 && confirmItems === 1 && folderShown === downloadsDir, { confirmItems, folderShown, downloads: downloads() })
  await win.getByTestId('free-download').click()
  await win.getByTestId('free-done').waitFor({ timeout: 20000 }).catch(() => {})
  const doneText = await win.getByTestId('free-done').innerText().catch(() => '')
  const freeFile = join(downloadsDir, 'Free Signal', 'Netlabel Sampler', 'Open Road.mp3')
  const freeFilled = await until(async () => {
    const r = await mainDb("SELECT t.path, t.title FROM playlist_entries e JOIN tracks t ON t.id = e.track_id WHERE e.playlist_id = ? AND e.title = 'Open Road' AND t.missing = 0", freePl)
    return r[0] ?? null
  }, 20000, 400)
  const dlFolder = await mainDb('SELECT id, path FROM folders WHERE enabled = 1 AND path = ?', downloadsDir)
  const left = existsSync(dirname(freeFile)) ? readdirSync(dirname(freeFile)) : []
  check(
    'a confirmed free download is checked, saved in the download folder (a music folder now) and fills the placeholder',
    /Downloaded 1 song/.test(doneText) && downloads() === 1 && freeFilled?.path === freeFile && freeFilled?.title === 'Open Road' && dlFolder.length === 1 && left.length === 1 && readFileSync(freeFile).equals(readFileSync(freeSong)),
    { doneText: doneText.replace(/\s+/g, ' '), freeFilled, dlFolder, left }
  )
  await shot(win, '51c-free-downloads-done')
  await win.getByTestId('free-close').click()
  // leave things as they were: later checks count playlists, folders and songs
  await plApi((api, [id]) => api.delete(id), freePl)
  if (dlFolder[0]) await win.evaluate((id) => window.resonance.folders.remove(id), dlFolder[0].id)
  try {
    rmSync(downloadsDir, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    // still watched for a moment: the next run removes it
  }
}

/* ───────── 3j. M7: online covers and Last.fm, storage, desktop settings ───────── */
const online = () => app.evaluate(async () => {
  await globalThis.__resonance.enrichment.whenIdle()
  return globalThis.__resonance.enrichment.status()
})
// covers: the job ran in the background since launch (mock MusicBrainz knows "Untitled Demos" only)
const coverDone = await until(async () => {
  const r = await mainDb("SELECT al.title, c.source FROM albums al LEFT JOIN covers c ON c.id = al.cover_id WHERE al.title IN ('Untitled Demos', 'Quiet Room') ORDER BY al.title")
  return r.find((x) => x.title === 'Untitled Demos')?.source === 'caa' ? r : null
}, 20000, 500)
const mbHits = onlineHits.filter((h) => h.path.startsWith('/mb/'))
const caaHits = onlineHits.filter((h) => h.path.startsWith('/caa/'))
check(
  'an album without a cover gets the one MusicBrainz has; a look-alike album is left alone',
  coverDone?.[0]?.source === null && caaHits.length === 1 && mbHits.length >= 2 && mbHits.every((h) => /^Resonance\//.test(h.ua)),
  { coverDone, mb: mbHits.map((h) => `${h.at - t0} ${h.q.query}`), caa: caaHits.map((h) => h.at - t0), events: await app.evaluate(() => globalThis.__resonance.enrichment.events) }
)
const demoTrack = await until(() => win.evaluate(async () => {
  const p = await window.resonance.library.getTracks(0, 5000)
  return p.rows.find((t) => t.title === 'Sketch One')?.coverHash ?? null
}), 5000)
check('the album’s songs show the cover found online', !!demoTrack)

await go(win, '#/settings')
const onlineSection = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Online features', exact: true }) })
const coverStatus = await onlineSection.getByTestId('covers-status').innerText().catch(() => '')
check('Settings tells how many covers were found', /Found a cover for 1 album/.test(coverStatus), coverStatus)

// Last.fm: a malformed key is refused, a wrong one is reported, a good one fills in similar artists
const keyField = onlineSection.getByTestId('lastfm-key')
await keyField.fill('not a key')
await onlineSection.getByTestId('lastfm-key-save').click()
const formatError = await onlineSection.getByRole('alert').innerText().catch(() => '')
const unsaved = await win.evaluate(() => window.resonance.settings.get().then((s) => s.online.lastfmApiKey))
check('a malformed Last.fm key is refused before anything is sent', /32 letters/.test(formatError) && unsaved === '' && !onlineHits.some((h) => h.path.startsWith('/lastfm')), formatError)
await keyField.fill('f'.repeat(32))
await onlineSection.getByTestId('lastfm-key-save').click()
const badKey = await until(async () => {
  const s = await onlineSection.getByTestId('lastfm-status').innerText().catch(() => '')
  return /didn’t accept/.test(s) ? s : null
}, 8000)
check('a key Last.fm turns down is reported in Settings', !!badKey, badKey)
await keyField.fill(LASTFM_GOOD)
await onlineSection.getByTestId('lastfm-key-save').click()
const goodStatus = await until(async () => {
  const s = await onlineSection.getByTestId('lastfm-status').innerText().catch(() => '')
  return /have similar artists/.test(s) ? s : null
}, 8000)
const lastfmStatus = await online()
const links = await mainDb('SELECT a.name AS fromName, b.name AS toName, e.match FROM external_similar e JOIN artists a ON a.id = e.from_id JOIN artists b ON b.id = e.to_id ORDER BY a.name, b.name')
const tags = await mainDb('SELECT a.name, t.tag FROM external_tags t JOIN artists a ON a.id = t.entity_id ORDER BY a.name, t.tag')
check(
  'with a good key, Last.fm adds similar artists from the library and their tags (not "seen live")',
  !!goodStatus && links.length === 3 && !links.some((l) => l.toName === 'Somebody Elsewhere') && tags.length === 3 && !tags.some((t) => t.tag === 'seen live') && lastfmStatus.lastfm.artists === 2,
  { goodStatus, links, tags, lastfm: lastfmStatus.lastfm }
)
await onlineSection.scrollIntoViewIfNeeded().catch(() => {})
await onlineSection.screenshot({ path: join(outDir, '52-settings-online.png') }).catch(() => {})

// desktop settings
const desktopSection = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Desktop', exact: true }) })
await desktopSection.getByRole('switch', { name: 'Close to the tray' }).click()
const trayOn = await until(() => win.evaluate(() => window.resonance.settings.get().then((s) => s.ui.closeToTray || null)), 2000)
await desktopSection.getByRole('switch', { name: 'Close to the tray' }).click()
const trayOff = await until(() => win.evaluate(() => window.resonance.settings.get().then((s) => !s.ui.closeToTray || null)), 2000)
check('Settings has the tray and media-key switches', !!trayOn && !!trayOff && (await desktopSection.getByRole('switch').count()) === 3)

// storage: sizes, then clear the cache
const storageSection = win.locator('section').filter({ has: win.getByRole('heading', { name: 'Storage', exact: true }) })
const usageText = await until(async () => {
  const s = await storageSection.getByTestId('storage').innerText().catch(() => '')
  return /images/.test(s) && /\d+(\.\d)? (KB|MB)/.test(s) ? s.replace(/\s+/g, ' ') : null
}, 4000)
check('Storage shows the space covers, online data and the database take', !!usageText, usageText)
const lrclibLyricsBefore = (await mainDb("SELECT COUNT(*) AS n FROM lyrics WHERE source = 'lrclib'"))[0].n
const albumCoversBefore = (await mainDb('SELECT COUNT(*) AS n FROM albums WHERE cover_id IS NOT NULL'))[0].n
await storageSection.scrollIntoViewIfNeeded().catch(() => {})
await storageSection.screenshot({ path: join(outDir, '53-settings-storage.png') }).catch(() => {})
await storageSection.getByTestId('clear-cache').click()
await win.getByRole('alertdialog').getByRole('button', { name: 'Clear cache' }).click()
const clearedToast = await until(() => win.getByText(/^Cache cleared · /).first().isVisible().catch(() => false), 4000)
const lrclibLyricsAfter = (await mainDb("SELECT COUNT(*) AS n FROM lyrics WHERE source = 'lrclib'"))[0].n
const albumCoversAfter = (await mainDb('SELECT COUNT(*) AS n FROM albums WHERE cover_id IS NOT NULL'))[0].n
const coverFilesOk = await win.evaluate(async () => {
  const p = await window.resonance.library.getTracks(0, 5000)
  const hash = p.rows.find((t) => t.title === 'Arrival')?.coverHash
  return hash ? (await fetch(`resonance://cover/${hash}/256`)).ok : false
})
check(
  'Clear cache removes online data (lyrics found online too) but keeps every cover in use',
  !!clearedToast && lrclibLyricsBefore > 0 && lrclibLyricsAfter === 0 && albumCoversAfter === albumCoversBefore && coverFilesOk,
  { lrclibLyricsBefore, lrclibLyricsAfter, albumCoversBefore, albumCoversAfter, coverFilesOk }
)
await online()

/* ───────── 3k. M7: mini player ───────── */
const miniState = () => app.evaluate(() => globalThis.__resonance.mini.debug())
await go(win, `#/album/${neon.id}`)
await win.locator(`[role="row"][data-track-id="${neonTracks[1].id}"]`).dblclick()
await until(async () => (await P()).isPlaying, 4000)
await win.getByTestId('mini-open').click()
await win.getByTestId('mini-player').waitFor({ timeout: 4000 }).catch(() => {})
const miniOn = await until(async () => {
  const m = await miniState()
  return m.active && m.onTop && m.bounds && m.bounds.width <= 640 && m.bounds.height <= 640 ? m : null
}, 4000)
const miniTitle = await win.getByTestId('mini-title').innerText().catch(() => '')
check('the mini player is a small window that stays on top, showing the song', !!miniOn && miniTitle === neonTracks[1].title, { miniOn, miniTitle })
await win.setViewportSize({ width: miniOn?.bounds.width ?? 320, height: (miniOn?.bounds.height ?? 320) - 32 }).catch(() => {})
await sleep(400)
await shot(win, '54-mini-player')
await win.getByTestId('mini-play').click()
const miniPaused = await until(async () => ((await P()).isPlaying ? null : true), 3000)
await win.getByTestId('mini-play').click()
const miniResumed = await until(async () => ((await P()).isPlaying ? true : null), 3000)
check('the mini player’s controls drive playback', !!miniPaused && !!miniResumed)
// the caption close button: back to the full window, nothing stops
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.close())
const backFull = await until(async () => {
  const m = await miniState()
  const sidebar = await win.locator('aside').first().isVisible().catch(() => false)
  return !m.active && !m.onTop && sidebar && m.bounds.width >= 960 ? m : null
}, 4000)
check('closing the mini player brings the full window back, still playing', !!backFull && (await P()).isPlaying, backFull)
await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
await win.locator('body').click({ position: { x: 700, y: 20 } }).catch(() => {})
await win.keyboard.press('Control+Shift+M')
const viaKey = await until(async () => ((await miniState()).active ? true : null), 3000)
await sleep(300)
await win.getByTestId('mini-back').click()
const viaButton = await until(async () => ((await miniState()).active ? null : true), 3000)
const remembered = await app.evaluate(() => globalThis.__resonance.playerState.getKv('ui.miniBounds'))
check('Ctrl+Shift+M opens the mini player, its button goes back, and its place is remembered', !!viaKey && !!viaButton && !!remembered?.width, remembered)
await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
await store((s) => s.pause())

/* ───────── 3l. Edit tags: nothing is written before the user confirms; then the library follows ───────── */
// on a copy of a fixture song, in a folder of its own (the fixture itself must never change)
const tagDir = join(library, 'Tag Edit Test')
const tagSource = join(library, 'Kito & Mara', 'Neon Coast (2021)', '04 Coastline.mp3')
const tagFile = join(tagDir, 'Coastline copy.mp3')
const fileHash = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const sourceHash = fileHash(tagSource)
mkdirSync(tagDir, { recursive: true })
copyFileSync(tagSource, tagFile)
const rowOf = (id) => win.evaluate(async (i) => (await window.resonance.library.getTracks(0, 5000)).rows.find((t) => t.id === i) ?? null, id)
const tagRow = await until(() => win.evaluate(async (p) => (await window.resonance.library.getTracks(0, 5000)).rows.find((t) => t.path.toLowerCase() === p.toLowerCase()) ?? null, tagFile), 20000, 400)
check('a copy of a fixture song is indexed for the tag editor', !!tagRow, tagRow ? undefined : 'not seen within 20 s')
if (tagRow) {
  await go(win, `#/library/folders?path=${encodeURIComponent(tagDir)}`)
  const tagRowEl = win.locator(`[role="row"][data-track-id="${tagRow.id}"]`)
  await tagRowEl.waitFor({ timeout: 5000 }).catch(() => {})
  const editor = win.getByTestId('tag-editor')
  const openEditor = async () => {
    await tagRowEl.click({ button: 'right' })
    await win.getByRole('menuitem', { name: 'Edit tags…' }).click()
    await win.getByTestId('tag-title').waitFor({ timeout: 8000 }).catch(() => {})
  }
  const fill = async () => {
    await win.getByTestId('tag-title').fill('Coastline (Tag Test)')
    await win.getByTestId('tag-album').fill('Tag Test Album')
    await win.getByTestId('tag-year').fill('2024')
    await win.getByTestId('tag-trackNo').fill('1')
  }
  const fieldValues = () =>
    win.evaluate(() => Object.fromEntries(['title', 'artist', 'album', 'albumArtist', 'genre', 'year', 'trackNo', 'trackTotal', 'discNo'].map((f) => [f, document.querySelector(`[data-testid="tag-${f}"]`)?.value ?? null])))

  await openEditor()
  const shown = await fieldValues()
  check('Edit tags (song menu) shows what the file holds', shown.title === 'Coastline' && shown.artist === 'Kito & Mara' && shown.album === 'Neon Coast' && shown.albumArtist === 'Kito & Mara' && shown.genre === 'Synthwave' && shown.year === '2021' && shown.trackNo === '4' && shown.trackTotal === '4' && shown.discNo === '', shown)
  await fill()
  const reviewState = () =>
    win.evaluate(() => {
      const b = document.querySelector('[data-testid="tag-review"]')
      return b ? { disabled: b.disabled, opacity: getComputedStyle(b).opacity } : null
    })
  const reviewOn = await until(async () => { const r = await reviewState(); return r && !r.disabled && r.opacity === '1' ? r : null }, 3000, 50)
  check('Review changes turns on once a field changes', !!reviewOn, reviewOn ?? (await reviewState()))
  await shot(win, '55-tag-editor')
  await win.getByTestId('tag-review').click()
  await win.getByTestId('tag-confirm').waitFor({ timeout: 3000 }).catch(() => {})
  const listed = await win.getByTestId('tag-confirm').innerText().catch(() => '')
  const changes = await win.getByTestId('tag-change').count()
  const writeLabel = await win.getByTestId('tag-write').innerText().catch(() => '')
  check('before writing, a confirmation lists the file and every change', listed.includes('Coastline copy.mp3') && listed.includes('Tag Test Album') && changes === 4 && writeLabel.includes('Change 1 file') && fileHash(tagFile) === sourceHash, { changes, writeLabel, listed: listed.slice(0, 160) })
  await shot(win, '56-tag-confirm')
  await win.getByTestId('tag-back').click()
  const kept = await win.getByTestId('tag-title').inputValue().catch(() => '')
  await win.getByTestId('tag-cancel').click()
  await editor.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
  await sleep(600)
  check('Back keeps the edits; Cancel closes and the file is untouched', kept === 'Coastline (Tag Test)' && !(await editor.isVisible().catch(() => false)) && fileHash(tagFile) === sourceHash, { kept })

  // now for real, while the song plays (Windows can't replace an open file: it is moved aside, D179)
  await tagRowEl.dblclick()
  await until(async () => { const p = await P(); return p.currentId === tagRow.id && p.isPlaying && p.positionMs > 300 ? p : null }, 6000)
  await store((s) => s.seek(4000))
  await sleep(300)
  await openEditor()
  await fill()
  await win.getByTestId('tag-review').click()
  await win.getByTestId('tag-write').click()
  const closedAfterWrite = await until(async () => ((await editor.isVisible().catch(() => false)) ? null : true), 15000)
  const edited = await until(async () => { const r = await rowOf(tagRow.id); return r?.title === 'Coastline (Tag Test)' ? r : null }, 15000, 300)
  check('confirming writes the tags, and the same song in the library shows them', !!closedAfterWrite && !!edited && edited.album === 'Tag Test Album' && edited.year === 2024 && edited.trackNo === 1 && edited.artist === 'Kito & Mara' && edited.albumId !== tagRow.albumId, edited && { title: edited.title, album: edited.album, year: edited.year, no: edited.trackNo })
  check('the edit keeps the cover and ReplayGain, and leaves no temp files', !!edited && edited.coverHash === tagRow.coverHash && edited.rgTrackGain === tagRow.rgTrackGain && readdirSync(tagDir).join() === 'Coastline copy.mp3', { files: readdirSync(tagDir), rg: [tagRow.rgTrackGain, edited?.rgTrackGain] })
  const goesOn = await until(async () => { const p = await P(); return p.currentId === tagRow.id && p.isPlaying && p.positionMs > 4000 ? p : null }, 5000)
  check('the song playing goes on from where it was after its tags change', !!goesOn, goesOn ? Math.round(goesOn.positionMs) : await P())
  await shot(win, '57-tag-edited')
  await store((s) => s.pause())

  // the album card menu edits the shared fields of all its songs
  await go(win, '#/library/albums')
  await win.locator('[role="link"]', { hasText: 'Tag Test Album' }).first().click({ button: 'right' })
  await win.getByRole('menuitem', { name: 'Edit album tags…' }).click()
  await win.getByTestId('tag-album').waitFor({ timeout: 8000 }).catch(() => {})
  const albumShown = await fieldValues()
  await win.getByTestId('tag-year').fill('2025')
  await win.getByTestId('tag-review').click()
  await win.getByTestId('tag-write').click()
  const albumEdited = await until(async () => { const r = await rowOf(tagRow.id); return r?.year === 2025 ? r : null }, 15000, 300)
  check('Edit album tags (album menu) shows the shared fields and writes them', albumShown.album === 'Tag Test Album' && albumShown.title === null && !!albumEdited && albumEdited.title === 'Coastline (Tag Test)', albumShown)

  rmSync(tagDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  const tagGone = await until(async () => !(await rowOf(tagRow.id)), 20000, 500)
  check('the copy goes away again, and the fixture song never changed', !!tagGone && fileHash(tagSource) === sourceHash)
}

/* ───────── 3m. Listen online (D196–D200): YouTube Music's pages in a side panel (here, a local mock) ───────── */
{
  const viewUrl = () => win.evaluate(() => document.querySelector('webview')?.getURL() ?? null)
  const guest = (code) => win.evaluate(([c]) => document.querySelector('webview').executeJavaScript(c, true), [code])
  // the view's sound only (Resonance's own player is left as it is)
  const muteView = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().forEach((w) => w.getType() === 'webview' && w.setAudioMuted(true)))
  const external = () => app.evaluate(() => globalThis.__resonance.testHooks.external.slice())
  const urlHas = (part, timeout = 8000) => win.waitForFunction((p) => document.querySelector('webview')?.getURL?.().includes(p), part, { timeout }).then(() => true, () => false)

  await go(win, '#/')
  await win.getByTestId('sidebar-listen').click()
  await win.getByTestId('listen-panel').waitFor({ timeout: 5000 })
  await sleep(500)
  const start = await win.evaluate(() => ({ start: !!document.querySelector('[data-testid="listen-start"]'), view: !!document.querySelector('webview'), focus: document.activeElement?.getAttribute('data-testid') }))
  check('Listen online opens beside the page at its own search box; nothing loads before a search', start.start && !start.view && start.focus === 'listen-search', start)
  await win.getByTestId('listen-search').fill('Ian  Amuly')
  await win.keyboard.press('Enter')
  const searched = await urlHas('/ytm/search?q=Ian+Amuly')
  await muteView()
  await sleep(800)
  check('its search box searches the service, in the panel', searched, await viewUrl())
  const box = await win.evaluate(() => {
    const h = document.querySelector('[data-testid="listen-host"]').getBoundingClientRect()
    const a = document.querySelector('[data-testid="listen-area"]').getBoundingClientRect()
    const main = document.querySelector('main').getBoundingClientRect()
    return { h: [h.left, h.top, h.width, h.height].map(Math.round), a: [a.left, a.top, a.width, a.height].map(Math.round), mainRight: Math.round(main.right) }
  })
  check('the view sits over the panel, beside the page', JSON.stringify(box.h) === JSON.stringify(box.a) && box.h[0] >= box.mainRight && box.h[2] >= 370, box)
  const inside = await guest('JSON.stringify({ node: typeof require + typeof process, api: typeof window.resonance, bar: getComputedStyle(document.querySelector("ytmusic-nav-bar")).display })')
  check('the page runs without Node or the app’s API, and the service’s own top bar is hidden (just the music)', inside === JSON.stringify({ node: 'undefinedundefined', api: 'undefined', bar: 'none' }), inside)
  const songsPressed = await until(async () => (await guest('JSON.stringify(window.pressed || [])')) === '["Songs"]', 5000)
  await sleep(600)
  const ytParts = await guest(`JSON.stringify({ pressed: window.pressed || [], selected: document.querySelector('ytmusic-chip-cloud-chip-renderer[is-selected]')?.textContent ?? null,
    filters: getComputedStyle(document.querySelector('ytmusic-chip-cloud-renderer')).display, artist: getComputedStyle(document.getElementById('artist')).display,
    song: getComputedStyle(document.getElementById('song')).display !== 'none', tabs: getComputedStyle(document.getElementById('side-panel')).display })`)
  check('only the songs (D210): the view presses YouTube Music’s own Songs filter once, by its code; the filters, results that don’t play and the player’s tabs are hidden', !!songsPressed && ytParts === JSON.stringify({ pressed: ['Songs'], selected: 'Songs', filters: 'none', artist: 'none', song: true, tabs: 'none' }), ytParts)
  await shot(win, '58-listen-online')

  // one player at a time (D198)
  await store((s, [ids]) => s.playContext({ type: 'album', id: 'listen-test', name: 'Glass Gardens', trackIds: ids }, 0), glassTracks.map((t) => t.id))
  const resPlays = await until(async () => (await P()).isPlaying, 4000)
  await guest('document.getElementById("a").play()')
  const resPaused = await until(async () => !(await P()).isPlaying, 5000)
  check('music in the view pauses Resonance’s', !!resPlays && !!resPaused)
  const send = (cmd) => app.evaluate((_e, c) => globalThis.__resonance.desktop.opts.send(c), cmd)
  await sleep(400)
  await send({ type: 'toggle', key: true })
  await sleep(700)
  const keyPaused = await guest('document.getElementById("a").paused')
  check('the play/pause media key goes to the view while its music was the last to start', keyPaused === true && !(await P()).isPlaying, keyPaused)
  await guest('document.getElementById("a").play()')
  await sleep(500)
  await store((s) => s.play())
  const viewPaused = await until(async () => (await guest('document.getElementById("a").paused')) === true, 4000)
  await send({ type: 'toggle', key: true })
  await sleep(600)
  check('Resonance playing pauses the view, and takes the media keys back', !!viewPaused && !(await P()).isPlaying)

  // Get this song (D219–D221): the song the panel played goes into a playlist, then to a free download or a store
  const getSongForm = () =>
    win.evaluate(() => ({
      title: document.querySelector('[data-testid="get-song-title"]')?.value,
      artist: document.querySelector('[data-testid="get-song-artist"]')?.value,
      playlist: document.querySelector('[data-testid="get-song-playlist"]')?.selectedOptions[0]?.textContent,
      from: document.querySelector('[data-testid="get-song-from"]')?.textContent ?? ''
    }))
  // while an ad plays, the media session describes the ad (YouTube marks its player "ad-showing"): not filled in
  await guest(`(() => {
    const p = document.createElement('div')
    p.id = 'movie_player'
    p.className = 'html5-video-player ad-showing'
    document.body.append(p)
    window.__song = navigator.mediaSession.metadata
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Buy this car', artist: 'An advertiser' })
    return true
  })()`)
  await win.getByTestId('listen-get-song').click()
  await win.getByTestId('get-song').waitFor({ timeout: 3000 })
  const adForm = await getSongForm()
  check('Get this song during an ad doesn’t take the ad for the song: it starts from the search and says why', adForm.title === 'Ian Amuly' && adForm.artist === '' && adForm.from.startsWith('An ad is playing'), adForm)
  await win.keyboard.press('Escape')
  await win.getByTestId('get-song').waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
  await guest(`(() => {
    document.getElementById('movie_player').classList.remove('ad-showing')
    navigator.mediaSession.metadata = window.__song
    return true
  })()`)
  await win.getByTestId('listen-get-song').click()
  await win.getByTestId('get-song').waitFor({ timeout: 3000 })
  const songForm = await getSongForm()
  check('Get this song starts from the song the panel played (its media session), for a new playlist “Songs to get”', songForm.title === 'Night Drive' && songForm.artist === 'Free Signal' && songForm.playlist === 'New playlist: Songs to get' && songForm.from.startsWith('Filled in from the song playing'), songForm)
  await sleep(400)
  await shot(win, '58b-get-song')
  await win.getByTestId('get-song-add').click()
  await win.getByTestId('get-song-added').waitFor({ timeout: 5000 })
  const toGet = await win.evaluate(() => window.resonance.playlists.list().then((l) => l.find((p) => p.name === 'Songs to get') ?? null))
  const toGetEntries = toGet ? (await win.evaluate((id) => window.resonance.playlists.get(id), toGet.id)).entries : []
  const addedText = await win.getByTestId('get-song-result').textContent()
  const offers = await win.evaluate(() => ({ free: !!document.querySelector('[data-testid="get-song-free"]'), stores: document.querySelectorAll('[data-testid^="get-song-store-"]').length }))
  check('…Add keeps it there as a song you don’t have yet, then offers a free download and five stores', toGetEntries.length === 1 && toGetEntries[0].trackId === null && toGetEntries[0].title === 'Night Drive' && toGetEntries[0].artist === 'Free Signal' && toGetEntries[0].album === 'Netlabel Sampler' && addedText === 'Night Drive is in Songs to get' && offers.free && offers.stores === 5, { addedText, offers, toGetEntries })
  await sleep(300)
  await shot(win, '58c-get-song-added')
  const storeFrom = (await external()).length
  await win.getByTestId('get-song-store-bandcamp').click()
  const storeSent = await until(async () => {
    const sent = (await external()).slice(storeFrom)
    return sent.length ? sent : null
  }, 3000)
  check('…a store opens its own search for the song in the browser', JSON.stringify(storeSent) === JSON.stringify(['https://bandcamp.com/search?q=Free%20Signal%20Night%20Drive&item_type=t']), storeSent)
  await win.getByTestId('get-song-free').click()
  const freeDialog = await win.getByTestId('free-downloads').waitFor({ timeout: 3000 }).then(() => true, () => false)
  const freeNone = await win.getByText('No free download found for this song').waitFor({ timeout: 10000 }).then(() => true, () => false)
  check('…Find a free download looks for that one song, in the free downloads dialog', freeDialog && freeNone && !(await win.getByTestId('get-song').isVisible().catch(() => false)), { freeDialog, freeNone })
  await win.keyboard.press('Escape')
  await win.getByTestId('free-downloads').waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})

  // a song the library has takes its place at once; the playlist used last is offered first
  const known = (await mainDb('SELECT id, title, artist_display AS artist FROM tracks WHERE id = ? AND missing = 0', glassTracks[0].id))[0]
  await win.getByTestId('listen-get-song').click()
  await win.getByTestId('get-song').waitFor({ timeout: 3000 })
  const again = await getSongForm()
  await win.getByTestId('get-song-title').fill(` ${known?.title ?? ''} `)
  await win.getByTestId('get-song-artist').fill(`${known?.artist ?? ''}  `)
  await win.getByTestId('get-song-add').click()
  await win.getByTestId('get-song-added').waitFor({ timeout: 5000 })
  const haveState = await win.evaluate(() => document.querySelector('[data-testid="get-song-added"]')?.getAttribute('data-have'))
  const haveText = await win.getByTestId('get-song-result').textContent()
  const haveEntries = toGet ? (await win.evaluate((id) => window.resonance.playlists.get(id), toGet.id)).entries : []
  check('…a song the library has fills its place at once and the dialog says so; the playlist used last comes first', !!known && again.playlist === 'Songs to get' && haveState === 'true' && haveText === 'You already have this song' && haveEntries.length === 2 && haveEntries[1].trackId === known.id && !(await win.getByTestId('get-song-free').isVisible().catch(() => false)), { again, haveState, haveText, haveEntries, known })
  await win.getByTestId('get-song-open').click()
  const openedPlaylist = await win.waitForFunction((id) => location.hash === `#/playlist/${id}`, toGet?.id, { timeout: 3000 }).then(() => true, () => false)
  check('…Go to playlist shows it', openedPlaylist && !(await win.getByTestId('get-song').isVisible().catch(() => false)))
  if (toGet) await win.evaluate((id) => window.resonance.playlists.delete(id), toGet.id)
  await go(win, '#/')
  await sleep(300)

  // a page that asks to stay, as YouTube Music does while a song plays, can't stop the panel's buttons (D208)
  await app.evaluate(({ webContents }) => {
    globalThis.__unloadAsked = 0
    for (const w of webContents.getAllWebContents()) if (w.getType() === 'webview') w.on('will-prevent-unload', () => { globalThis.__unloadAsked++ })
  })
  await guest('addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = "" }); true')
  await win.getByTestId('listen-home').click()
  const leftAnyway = await until(async () => (await viewUrl()) === ytmHome, 5000)
  const asked = await app.evaluate(() => globalThis.__unloadAsked)
  check('a page that asks to stay (YouTube Music while a song plays) still lets the panel’s Home go (D208)', !!leftAnyway && asked >= 1, { url: await viewUrl(), asked })
  await sleep(500)
  const homeParts = await guest(`JSON.stringify({ cards: getComputedStyle(document.getElementById('cards')).display, rows: getComputedStyle(document.getElementById('rows')).display !== 'none',
    html: getComputedStyle(document.documentElement).overflowX, body: getComputedStyle(document.body).overflowX })`)
  check('home keeps only its rows of songs (D210), and only html stops sideways scrolling, so the page still scrolls (D209)', homeParts === JSON.stringify({ cards: 'none', rows: true, html: 'hidden', body: 'visible' }), homeParts)

  // pages elsewhere go to the browser (recorded in tests), never into the view; files go nowhere
  await guest('document.getElementById("out").click()')
  await sleep(700)
  await guest('document.getElementById("tab").click()')
  await sleep(700)
  await guest('for (let i = 0; i < 6; i++) window.open("https://example.org/flood" + i)')
  await sleep(700)
  await guest('location.href = "file:///C:/Windows/win.ini"')
  await sleep(700)
  const ext = await external()
  const stillHome = (await viewUrl()).startsWith(ytmHome)
  check('links elsewhere open in the browser, not in the view (at most a few at once); file links go nowhere', ext.includes('https://example.org/elsewhere') && ext.includes('https://example.org/tab') && ext.filter((u) => u.includes('/flood')).length <= 1 && !ext.some((u) => u.startsWith('file:')) && stillHome, ext)

  // closed, the panel hides the view; its music goes on and the player bar says so
  await guest('document.getElementById("a").play()')
  await sleep(500)
  await win.getByTestId('listen-close').click()
  await sleep(900)
  const closed = await win.evaluate(() => ({ vis: getComputedStyle(document.querySelector('[data-testid="listen-host"]')).visibility, tint: document.querySelector('[data-testid="listen-toggle"]')?.className.includes('text-accent') }))
  const goesOn = await guest('!document.getElementById("a").paused')
  check('closing the panel hides the view; its music goes on, and the player bar’s button shows it', closed.vis === 'hidden' && closed.tint && goesOn === true, { ...closed, goesOn })
  await guest('document.getElementById("a").pause()')

  // Search: the same words online
  await go(win, '#/search?q=aurelia')
  await win.getByTestId('search-online').click()
  const fromSearch = await urlHas('/ytm/search?q=aurelia', 5000)
  check('Search → Search online: the same words in the panel', fromSearch && (await win.getByTestId('listen-search').inputValue()) === 'aurelia', await viewUrl())
  await go(win, '#/search?q=zzqqxx')
  check('no results in the library: a Search online button', await win.getByTestId('search-online-empty').isVisible().catch(() => false))

  // the switch (D204): Spotify's pages in the same panel (here, a second local mock), the same words searched there
  const pressed = () => win.evaluate(() => ['youtube', 'videos', 'spotify'].map((s) => document.querySelector(`[data-testid="listen-service-${s}"]`)?.getAttribute('aria-pressed')))
  const firstPressed = await pressed()
  await win.getByTestId('listen-service-spotify').click()
  const onSpotify = await urlHas('/spotify/search/song/aurelia', 6000)
  await sleep(600)
  const chosen = await win.evaluate(async () => (await window.resonance.settings.get()).online.listenService)
  const nowPressed = await pressed()
  check('the switch: YouTube Music first; Spotify searches the same words on Spotify, in the same panel, and is remembered', firstPressed.join() === 'true,false,false' && onSpotify && chosen === 'spotify' && nowPressed.join() === 'false,false,true', { firstPressed, nowPressed, url: await viewUrl(), chosen })
  const spInside = await guest("JSON.stringify({ tabs: getComputedStyle(document.querySelector('[data-testid=bottom-tab-navigation]')).display, box: document.querySelector('[data-testid=search-input]').offsetParent === null, filters: getComputedStyle(document.getElementById('sticky')).display, top: getComputedStyle(document.querySelector('[data-testid=entity-view-top-bar]')).display, songs: document.getElementById('q').offsetParent !== null })")
  check('Spotify’s own Songs page, just the songs (D211): its tabs, search box, filters and top bar are hidden', spInside === JSON.stringify({ tabs: 'none', box: true, filters: 'none', top: 'none', songs: true }), spInside)
  const spNote = await win.getByTestId('listen-note').textContent()
  const sentBefore = (await external()).length
  await win.getByTestId('listen-play-browser').click()
  await sleep(500)
  const spSent = (await external()).slice(sentBefore)
  check('Spotify’s note says its songs play in the browser, and its link opens the same search there', /browser/.test(spNote) && spSent.length === 1 && spSent[0] === `${spotifyHome}search/song/aurelia`, { spNote, spSent })
  await win.getByTestId('listen-home').click()
  const spHome = await until(async () => (await viewUrl()) === spotifyHome, 5000)
  await sleep(500)
  await muteView()
  await guest('document.getElementById("a").play()')
  await sleep(700)
  await send({ type: 'toggle', key: true })
  await sleep(700)
  const spKey = await guest('JSON.stringify({ clicks: window.clicks || 0, paused: document.getElementById("a").paused })')
  check('Home shows Spotify’s home page; a media key presses Spotify’s own play button', !!spHome && spKey === JSON.stringify({ clicks: 1, paused: true }), { url: await viewUrl(), spKey })
  const spHomeParts = await guest("JSON.stringify(['[data-testid=home-banner]', '#songs', '#artists', '[data-testid=masthead-footer]', '[data-testid=entity-view-top-bar]'].map((s) => getComputedStyle(document.querySelector(s)).display))")
  check('Spotify’s home keeps its shelves of songs and its banner (an ad); other shelves, the footer and the top bar are hidden (D211)', spHomeParts === JSON.stringify(['block', 'block', 'none', 'none', 'none']), spHomeParts)
  // YouTube itself (D223): the same words on its results page, just the videos (D224)
  await win.getByTestId('listen-service-videos').click()
  const onVideos = await urlHas('/yt/results?search_query=aurelia', 6000)
  await sleep(700)
  const vChosen = await win.evaluate(async () => (await window.resonance.settings.get()).online.listenService)
  const vPressed = await pressed()
  const vNote = await win.getByTestId('listen-note').textContent()
  const vPh = await win.getByTestId('listen-search').getAttribute('placeholder')
  check('YouTube searches the same words on its own results page, in the same panel; it is remembered, and the box and note name it', onVideos && vChosen === 'videos' && vPressed.join() === 'false,true,false' && vPh === 'Search YouTube' && /^YouTube’s own pages, just the videos/.test(vNote), { url: await viewUrl(), vChosen, vPressed, vPh, vNote })
  const vParts = await guest(`JSON.stringify({ bar: getComputedStyle(document.querySelector('ytd-masthead')).display, menu: getComputedStyle(document.getElementById('guide')).display, top: getComputedStyle(document.getElementById('page-manager')).marginTop,
    filters: getComputedStyle(document.querySelector('ytd-search-header-renderer')).display, shorts: getComputedStyle(document.getElementById('shorts')).display, film: getComputedStyle(document.getElementById('film')).display,
    preview: getComputedStyle(document.getElementById('preview')).display, video: getComputedStyle(document.getElementById('video')).display !== 'none', thumb: Math.round(document.querySelector('ytd-thumbnail').getBoundingClientRect().width) })`)
  check('just the videos (D224): YouTube’s top bar, side menu, filters, Shorts, films and hover preview are hidden; its videos stay, with smaller thumbnails', vParts === JSON.stringify({ bar: 'none', menu: 'none', top: '0px', filters: 'none', shorts: 'none', film: 'none', preview: 'none', video: true, thumb: 168 }), vParts)
  await shot(win, '58d-listen-youtube')
  // the muted preview YouTube plays under the mouse doesn't stop Resonance's music (D225)
  await store((s) => s.play())
  const resAgain = await until(async () => (await P()).isPlaying, 4000)
  await guest('(() => { const v = document.getElementById("pv"); v.muted = true; return v.play().then(() => true, () => false) })()')
  await sleep(1500)
  const previewPlays = await guest('!document.getElementById("pv").paused')
  const stillPlaying = (await P()).isPlaying
  check('a muted preview playing in the view leaves Resonance’s music on (D225)', !!resAgain && previewPlays === true && stillPlaying, { resAgain: !!resAgain, previewPlays, stillPlaying })
  await guest('document.getElementById("pv").pause()')
  // a video's page: its player, title and channel; the rest is hidden (D224)
  await guest('document.getElementById("video-title").click()')
  const onWatch = await urlHas('/yt/watch?v=nd1', 6000)
  await sleep(700)
  const wParts = await guest(`JSON.stringify(['#title', '#owner', '#subscribe-button', '#actions', '#description', '#merch', '#comments', '#related', '#secondary'].map((s) => getComputedStyle(document.querySelector(s)).display))`)
  check('a video’s page keeps the player, its title and channel; Subscribe, the buttons under it, the description, shop, comments and what’s next are hidden', onWatch && wParts === JSON.stringify(['block', 'block', 'none', 'none', 'none', 'none', 'none', 'none', 'none']), { url: await viewUrl(), wParts })
  await guest('document.getElementById("v").play()')
  const videoPausedRes = await until(async () => !(await P()).isPlaying, 5000)
  await sleep(400)
  await send({ type: 'toggle', key: true })
  await sleep(700)
  const vKey = await guest('JSON.stringify({ clicks: window.clicks || 0, paused: document.getElementById("v").paused })')
  check('a video with sound pauses Resonance’s music; the play/pause key presses YouTube’s own play button', !!videoPausedRes && vKey === JSON.stringify({ clicks: 1, paused: true }), { videoPausedRes: !!videoPausedRes, vKey })
  await shot(win, '58e-listen-youtube-video')
  // Get this song from a video (D226): its title and channel make the song's title and artist
  await win.getByTestId('listen-get-song').click()
  await win.getByTestId('get-song').waitFor({ timeout: 3000 })
  const vForm = await getSongForm()
  check('Get this song on YouTube: “Free Signal - Night Drive (Official Video)” by FreeSignalVEVO is Night Drive by Free Signal', vForm.title === 'Night Drive' && vForm.artist === 'Free Signal' && vForm.from.startsWith('Filled in from the song playing'), vForm)
  await win.keyboard.press('Escape')
  await win.getByTestId('get-song').waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
  // a video's own full-screen button fills the screen (D225); leaving it brings the window back. The window is the
  // view's host (found whether or not it shows: a minimized one is shown again first, as full screen needs it)
  const winState = () => app.evaluate(({ BrowserWindow, webContents }) => {
    const host = webContents.getAllWebContents().find((x) => x.getType() === 'webview')?.hostWebContents
    const w = host && BrowserWindow.fromWebContents(host)
    return w ? { fs: w.isFullScreen(), size: w.getContentSize(), minimized: w.isMinimized() } : null
  })
  if ((await winState())?.minimized) {
    await app.evaluate(({ BrowserWindow, webContents }) => BrowserWindow.fromWebContents(webContents.getAllWebContents().find((x) => x.getType() === 'webview').hostWebContents).restore())
    await sleep(800)
  }
  const beforeFs = await winState()
  await guest('document.querySelector(".ytp-fullscreen-button").click()')
  const fsOn = await until(async () => (await winState())?.fs && (await guest('!!document.fullscreenElement')), 6000)
  await guest('document.exitFullscreen().then(() => true, () => false)')
  const fsOff = await until(async () => (await winState())?.fs === false && !(await guest('!!document.fullscreenElement')), 6000)
  await sleep(800)
  const afterFs = await winState()
  check('a video’s full-screen button fills the screen (D225); leaving it brings the window back as it was', !!beforeFs && !!fsOn && !!fsOff && JSON.stringify(afterFs?.size) === JSON.stringify(beforeFs.size), { beforeFs, afterFs, fsOn: !!fsOn, fsOff: !!fsOff })
  await win.getByTestId('listen-service-youtube').click()
  check('back to YouTube Music: the same search there', await urlHas('/ytm/search?q=aurelia', 6000), await viewUrl())

  // dialogs and menus sit above the view
  await win.locator('[data-testid="listen-panel"] h2').click()
  await win.keyboard.press('?')
  await sleep(600)
  const topEl = await win.evaluate(() => {
    const a = document.querySelector('[data-testid="listen-area"]').getBoundingClientRect()
    const el = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)
    return el?.closest('[data-testid="listen-host"]') ? 'view' : el?.tagName ?? null
  })
  check('a dialog covers the view', topEl !== 'view' && !!(await win.$('[role="dialog"]')), topEl)
  await win.keyboard.press('Escape')
  await sleep(300)

  // its own switch, and online services: off, the view and its buttons go
  await win.evaluate(() => window.resonance.settings.set({ online: { listenOnline: false } }))
  const listenParts = () => win.evaluate(() => ['webview', '[data-testid="sidebar-listen"]', '[data-testid="listen-panel"]', '[data-testid="listen-toggle"]'].filter((s) => !!document.querySelector(s)))
  await until(async () => (await listenParts()).length === 0, 4000)
  const left = await listenParts()
  const gone = left.length === 0
  await win.evaluate(() => window.resonance.settings.set({ online: { listenOnline: true } }))
  await sleep(800)
  const backAtStart = await win.evaluate(() => !!document.querySelector('[data-testid="listen-start"]') && !document.querySelector('webview'))
  await win.evaluate(() => window.resonance.settings.set({ online: { enabled: false } }))
  await sleep(800)
  const offline = await win.evaluate(() => !document.querySelector('webview') && !document.querySelector('[data-testid="listen-toggle"]'))
  await win.evaluate(() => window.resonance.settings.set({ online: { enabled: true } }))
  check('switched off (or online services off): no view, no panel, no buttons; on again: the search box', gone && backAtStart && offline, { left, backAtStart, offline })
  await win.getByTestId('listen-service-spotify').click()
  await sleep(600)
  const quiet = await win.evaluate(() => ({ view: !!document.querySelector('webview'), start: !!document.querySelector('[data-testid="listen-start"]'), ph: document.querySelector('[data-testid="listen-search"]')?.getAttribute('placeholder') }))
  check('at its search box (nothing shown yet) the switch loads nothing; the box names the service', !quiet.view && quiet.start && quiet.ph === 'Search Spotify', quiet)
  await win.evaluate(() => window.resonance.settings.set({ ui: { rightPanel: null } }))
  await sleep(300)
}

/* ───────── 3n. A playlist from a folder (D201): all its songs, and later ones join by themselves ───────── */
{
  const lowHum = join(library, 'The Low Hum - Paper Satellites')
  await go(win, `#/library/folders?path=${encodeURIComponent(lowHum)}`)
  await win.getByTestId('folder-playlist').click()
  await win.getByTestId('playlist-folder').waitFor({ timeout: 8000 }).catch(() => {})
  const made = await plApi((api) => api.list())
  const lowPl = made.find((p) => p.folder && p.name === 'The Low Hum - Paper Satellites')
  const lowDetail = lowPl ? await plApi((api, [id]) => api.get(id), lowPl.id) : null
  const lowOrder = lowDetail?.entries.map((e) => e.title) ?? []
  check('Folders → Make a playlist: every song of the folder, in its order, named after it, following it', !!lowPl && lowPl.trackCount === 3 && lowOrder.join() === 'Static Bloom,Orbit Lines,Low Signal' && (await win.getByTestId('playlist-folder').textContent())?.includes('The Low Hum'), { lowPl: lowPl && { name: lowPl.name, n: lowPl.trackCount, folder: lowPl.folder }, lowOrder })
  await shot(win, '59-folder-playlist')
  await go(win, `#/library/folders?path=${encodeURIComponent(lowHum)}`)
  const again = await win.getByTestId('folder-playlist').textContent()
  check('the folder’s button opens its playlist after that (one per folder)', again?.includes('Open its playlist'), again)

  // a folder outside the library: picked in the dialog, it becomes a music folder; its songs join as they're found
  const roadDir = join(root, '.test-data', 'folder-playlist', 'Road Songs')
  rmSync(join(root, '.test-data', 'folder-playlist'), { recursive: true, force: true })
  mkdirSync(roadDir, { recursive: true })
  copyFileSync(join(library, 'Loose', 'Lumen - Afterglow.mp3'), join(roadDir, '01 Afterglow.mp3'))
  await app.evaluate((_e, dir) => { globalThis.__resonance.testHooks.pickFolder = dir }, roadDir)
  await win.getByTestId('sidebar-create').click()
  await win.getByTestId('create-from-folder').click()
  const toastSeen = await win.getByText('is now one of your music folders').first().waitFor({ timeout: 5000 }).then(() => true, () => false)
  const roadOf = () => plApi((api) => api.list()).then((l) => l.find((p) => p.name === 'Road Songs' && p.folder) ?? null)
  const road1 = await until(async () => { const p = await roadOf(); return p && p.trackCount === 1 ? p : null }, 30000, 400)
  const folders1 = await win.evaluate(() => window.resonance.folders.list())
  check('+ → Playlist from a folder: a folder outside the library becomes a music folder, and its songs fill the playlist', toastSeen && !!road1 && folders1.some((f) => f.path === roadDir), { toastSeen, road1: road1 && road1.trackCount, folders: folders1.map((f) => f.path) })
  copyFileSync(join(library, 'Loose', '03 - Ghost Artist - Midnight Static.mp3'), join(roadDir, '02 Midnight Static.mp3'))
  const road2 = await until(async () => { const p = await roadOf(); return p && p.trackCount === 2 ? p : null }, 30000, 400)
  check('a song saved into the folder later joins its playlist by itself', !!road2, road2 ?? (await roadOf()))

  // stop following: the songs stay, new ones don't join
  await go(win, `#/playlist/${road2?.id ?? road1?.id}`)
  await win.getByTestId('playlist-more').click()
  await win.getByTestId('menu-unfollow-folder').click()
  await sleep(500)
  copyFileSync(join(library, 'Loose', 'Lumen - Afterglow.mp3'), join(roadDir, '03 Afterglow Again.mp3'))
  const third = await until(async () => (await win.evaluate(async () => (await window.resonance.library.getTracks(0, 5000)).rows.map((t) => t.path))).find((p) => p.endsWith('03 Afterglow Again.mp3')), 30000, 400)
  await sleep(1500)
  const unfollowed = await plApi((api) => api.list()).then((l) => l.find((p) => p.name === 'Road Songs'))
  check('Stop following the folder: its songs stay, songs added later don’t join', !!third && unfollowed?.folder === null && unfollowed?.trackCount === 2, unfollowed && { folder: unfollowed.folder, n: unfollowed.trackCount })

  // put things back for the restart checks
  await app.evaluate(() => { globalThis.__resonance.testHooks.pickFolder = null })
  for (const p of [lowPl, unfollowed]) if (p) await plApi((api, [id]) => api.delete(id), p.id)
  const roadFolder = (await win.evaluate(() => window.resonance.folders.list())).find((f) => f.path === roadDir)
  if (roadFolder) await win.evaluate((id) => window.resonance.folders.remove(id), roadFolder.id)
  rmSync(join(root, '.test-data', 'folder-playlist'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

/* ───────── 3o. Updates (D213–D218): from the mock feed; nothing is ever installed in tests ───────── */
{
  const U = () => win.evaluate(() => window.resonance.updates.status())
  const statusText = () => win.getByTestId('update-status').textContent()
  const first = await U()
  await go(win, '#/settings')
  await win.getByTestId('update-status').scrollIntoViewIfNeeded()
  const upText = await statusText()
  check('the automatic check after launch finds the app up to date, and Settings → Updates says so', first.state === 'upToDate' && first.current === appVersion && first.checkedAt > 0 && /is up to date/.test(upText) && upText.includes(appVersion), { first, upText })

  // online features off: Check now sends nothing and says why
  await win.evaluate(() => window.resonance.settings.set({ online: { enabled: false } }))
  await sleep(300)
  const hits0 = updateMock.hits
  const buttonOff = await win.getByTestId('update-check').isDisabled()
  await win.evaluate(() => window.resonance.updates.check())
  await sleep(600)
  const off = await U()
  const offText = await statusText()
  check('with online features off, nothing is sent: Check now is off and says why', updateMock.hits === hits0 && buttonOff && off.error === 'offline' && /Turn on online features/.test(offText), { off, offText, sent: updateMock.hits - hits0 })
  await win.evaluate(() => window.resonance.settings.set({ online: { enabled: true } }))
  await sleep(300)

  // a download that doesn't match its SHA-512 is dropped
  updateMock.mode = 'bad'
  await win.getByTestId('update-check').click()
  const bad = await until(async () => { const s = await U(); return s.state === 'error' ? s : null }, 20000, 200)
  const badText = await statusText()
  check('a download that doesn’t match its SHA-512 is dropped, and the line says so', bad?.error === 'damaged' && /damaged, so it won’t be installed/.test(badText) && (await win.getByTestId('update-ready').count()) === 0, { bad, badText })

  // a good one downloads in the background, then waits for the app to close
  updateMock.mode = 'good'
  const fetched0 = updateMock.installerHits
  await win.getByTestId('update-check').click()
  const downloading = await until(async () => { const s = await U(); return s.state === 'downloading' && s.version === '9.9.9' ? s : null }, 10000, 100)
  await sleep(400)
  await shot(win, '50-update-downloading')
  const ready = await until(async () => { const s = await U(); return s.state === 'ready' ? s : null }, 30000, 200)
  const readyText = await statusText()
  const toastSeen = await win.getByText('Resonance 9.9.9 is ready: it installs when you close the app').isVisible().catch(() => false)
  check('a newer version downloads in the background (its progress shown), then waits for the app to close', !!downloading && ready?.version === '9.9.9' && /Resonance 9\.9\.9 is ready\. It installs when you close the app\./.test(readyText) && updateMock.installerHits === fetched0 + 1, { downloading: !!downloading, ready, readyText })
  const pill = await win.getByTestId('update-ready').isVisible().catch(() => false)
  check('…a toast says it once, and the sidebar offers Restart', toastSeen && pill && (await win.getByTestId('update-restart').isVisible().catch(() => false)), { toastSeen, pill })
  await shot(win, '51-update-ready')
  check('…kept in the updater’s cache, nothing installed yet', existsSync(join(localAppData, 'resonance-updater-test', 'pending', 'Resonance-Setup-9.9.9.exe')) && !existsSync(installRecord))

  // What's new: the release's page on GitHub, in the browser
  await win.getByTestId('update-notes').click()
  await sleep(300)
  const notes = await app.evaluate(() => globalThis.__resonance.testHooks.external.slice(-1)[0])
  check('What’s new opens the release’s page on GitHub', notes === 'https://github.com/adi839/resonance/releases/tag/v9.9.9', notes)

  // Update automatically off forgets it; on again it is ready at once, from the cache
  const autoSwitch = win.getByRole('switch', { name: 'Update automatically' })
  await autoSwitch.click()
  const forgot = await until(async () => { const s = await U(); return s.state === 'idle' ? s : null }, 5000, 100)
  await sleep(500)
  const pillGone = (await win.getByTestId('update-ready').count()) === 0
  await autoSwitch.click()
  const back = await until(async () => { const s = await U(); return s.state === 'ready' ? s : null }, 15000, 200)
  check('Update automatically off forgets the download; on again it is ready at once, from the cache', !!forgot && pillGone && back?.version === '9.9.9' && updateMock.installerHits === fetched0 + 1, { forgot: !!forgot, pillGone, back, fetched: updateMock.installerHits - fetched0 })
  // the next launch finds an older version recorded as the one that ran last: the notice after an update (D217)
  await app.evaluate(() => {
    const db = globalThis.__resonance.db
    const m = JSON.parse(db.prepare("SELECT value_json FROM kv WHERE key = 'updates'").get().value_json)
    db.prepare("UPDATE kv SET value_json = ? WHERE key = 'updates'").run(JSON.stringify({ ...m, ranVersion: '1.0.0' }))
  })
  await go(win, '#/')
}

// state to restore: shuffled album, one queued song, paused at ~12 s
await go(win, `#/album/${glass.id}`)
await win.locator(`[role="row"][data-track-id="${glassTracks[2].id}"]`).dblclick()
await until(async () => (await P()).isPlaying, 4000)
await sleep(1500) // heard long enough to be logged when the app quits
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

// the update downloaded in 3o installed when the app closed (recorded only, D215)
const closeInstall = existsSync(installRecord) ? JSON.parse(readFileSync(installRecord, 'utf8')) : null
check('closing the app installs a downloaded update silently, without opening the app again', closeInstall?.silent === true && closeInstall?.relaunch === false, closeInstall)
rmSync(installRecord, { force: true })

/* ───────── 4. Restart: state comes back, paused ───────── */
{
  const { app: app2, win: win2 } = await launch({ RESONANCE_USER_DATA: profile, RESONANCE_TEST_FOLDERS: library })
  const updatedToast = await until(() => win2.getByText(`Resonance was updated to ${appVersion}`).isVisible().catch(() => false), 8000, 100)
  check('the first launch after an update says so once', updatedToast)
  const P2 = () => win2.evaluate(() => window.__resonanceDebug.player())
  const restored = await until(async () => { const p = await P2(); return p.currentId != null && p.durationMs > 0 ? p : null }, 15000, 200)
  await sleep(800)
  const r = await P2()
  check('restores the current track, paused', r.currentId === savedState.currentId && !r.isPlaying, { saved: savedState.currentId, restored: r.currentId, playing: r.isPlaying })
  check('restores the position', Math.abs(r.positionMs - savedState.positionMs) < 1500, { saved: Math.round(savedState.positionMs), restored: Math.round(r.positionMs) })
  const fb2 = await win2.evaluate(() => window.resonance.feedback.state())
  check('likes and hidden songs survive a restart', fb2.liked.length === 2 && fb2.hidden.length === 1, fb2)
  const caa2 = await win2.evaluate(async () => (await window.resonance.library.getTracks(0, 5000)).rows.find((t) => t.title === 'Sketch One')?.coverHash ?? null)
  check('a cover found online survives a restart', !!caa2)
  const pl2 = await win2.evaluate(() => window.resonance.playlists.list())
  check('playlists survive a restart', pl2.length === (report.data.playlists?.length ?? -1) && pl2.some((p) => p.name === 'Road Trip'), pl2.map((p) => p.name))
  check('restores the queue, shuffle order and settings', r.shuffle && r.order.join() === savedState.order.join() && r.cursor === savedState.cursor && r.priority.join() === savedState.priority.join() && r.history.length === savedState.history.length, { order: [savedState.order, r.order], priority: [savedState.priority, r.priority] })
  void restored
  // Listen online starts at its search box again, with the last searches (kept on this computer only)
  await win2.getByTestId('listen-toggle').click()
  await win2.getByTestId('listen-start').waitFor({ timeout: 5000 }).catch(() => {})
  const recent2 = await win2.getByTestId('listen-recent').allTextContents().catch(() => [])
  check('Listen online starts at its search box after a restart, with the last searches', !(await win2.$('webview')) && recent2.join('|') === 'aurelia|Ian Amuly', recent2)
  const service2 = await win2.evaluate(() => document.querySelector('[data-testid="listen-service-spotify"]')?.getAttribute('aria-pressed'))
  check('…on the service picked last (Spotify)', service2 === 'true', service2)
  await win2.getByTestId('listen-close').click()
  await shot(win2, '15-restored')
  const quitEv = await app2.evaluate(() => globalThis.__resonance.db.prepare('SELECT * FROM play_events ORDER BY id DESC LIMIT 1').get())
  check('the song playing at quit is logged before the app closes', quitEv && quitEv.end_reason === 'quit' && quitEv.track_id === savedState.currentId && quitEv.ms_listened >= 1000, quitEv)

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

  // the update downloaded before the restart is ready again, from the cache, without being fetched again
  const again = await until(() => win2.evaluate(async () => { const s = await window.resonance.updates.status(); return s.state === 'ready' ? s : null }), 15000, 200)
  check('after a restart the downloaded update is ready again without being downloaded twice', again?.version === '9.9.9' && updateMock.installerHits === 2, { again, fetched: updateMock.installerHits })

  const errors = report.console.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'))
  check('no renderer errors', errors.length === 0, errors.slice(0, 5))
  report.durationMs = Date.now() - t0

  // Restart now (D215): the app closes itself, everything saved, and the update installs and opens it again
  const exited = new Promise((r) => app2.once('close', r))
  await win2.getByTestId('update-restart').click()
  await Promise.race([exited, sleep(15000)])
  const restartInstall = existsSync(installRecord) ? JSON.parse(readFileSync(installRecord, 'utf8')) : null
  check('Restart now closes the app and installs the update silently, opening the app again after', restartInstall?.silent === true && restartInstall?.relaunch === true, restartInstall)
  await app2.close().catch(() => {})
}

lrclib.close()
freeMock.close()
ytmMock.close()
updateServer.close()
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(`\n${report.checks.length - failed}/${report.checks.length} checks passed — screenshots in .test-data/smoke`)
process.exit(failed ? 1 : 0)
