#!/usr/bin/env node
/**
 * Generates a small, synthetic test library in fixtures/library using ffmpeg (must be on PATH).
 * Covers every case the scanner has to handle: each container/codec, embedded vs folder art,
 * multi-disc, compilations without an album artist, "feat." credits, band names with "&",
 * diacritics, ReplayGain tags, WAV RIFF INFO, untagged files (filename fallback), ALAC (unplayable)
 * and a sidecar .lrc with word timing (lyrics). Also fixtures/online: a song the smoke test's mock Internet
 * Archive serves as a free download (outside the library).
 *
 *   node scripts/make-fixtures.mjs            # build fixtures/library (skips files that exist)
 *   node scripts/make-fixtures.mjs --clean    # rebuild from scratch
 *   node scripts/make-fixtures.mjs --bulk 2000  # also make N tagged MP3 copies in fixtures/bulk (perf testing)
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'fixtures', 'library')
const cacheDir = join(root, 'fixtures', '.cache')
const args = process.argv.slice(2)
const bulkIdx = args.indexOf('--bulk')
const bulk = bulkIdx >= 0 ? Number(args[bulkIdx + 1] ?? 500) : 0

if (args.includes('--clean')) {
  rmSync(outDir, { recursive: true, force: true })
  rmSync(join(root, 'fixtures', 'bulk'), { recursive: true, force: true })
  rmSync(join(root, 'fixtures', 'online'), { recursive: true, force: true })
}
mkdirSync(outDir, { recursive: true })
mkdirSync(cacheDir, { recursive: true })

function ffmpeg(argv) {
  return new Promise((ok, fail) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', fail)
    p.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg ${argv.join(' ')}\n${err}`))))
  })
}

async function pool(items, n, fn) {
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++])
    })
  )
}

/** Square gradient cover art. */
async function cover(name, c0, c1, size = 600) {
  const file = join(cacheDir, `${name}.jpg`)
  if (!existsSync(file)) {
    await ffmpeg([
      '-f', 'lavfi',
      '-i', `gradients=s=${size}x${size}:c0=${c0}:c1=${c1}:x0=0:y0=0:x1=${size}:y1=${size}:nb_colors=2`,
      '-frames:v', '1', '-q:v', '3', file
    ])
  }
  return file
}

/** A short two-tone "song" so tracks differ audibly. */
function tone(seed, seconds) {
  const f1 = 180 + ((seed * 47) % 320)
  const f2 = f1 * 1.5
  return ['-f', 'lavfi', '-i', `aevalsrc=0.18*sin(2*PI*${f1}*t)+0.12*sin(2*PI*${f2}*t)*(0.6+0.4*sin(2*PI*0.5*t)):s=44100:c=stereo:d=${seconds}`]
}

function meta(tags) {
  const out = []
  for (const [k, v] of Object.entries(tags)) if (v != null) out.push('-metadata', `${k}=${v}`)
  return out
}

const CODECS = {
  mp3: { ext: 'mp3', a: ['-c:a', 'libmp3lame', '-b:a', '192k', '-id3v2_version', '3'], art: true },
  flac: { ext: 'flac', a: ['-c:a', 'flac'], art: true },
  m4a: { ext: 'm4a', a: ['-c:a', 'aac', '-b:a', '160k'], art: true },
  alac: { ext: 'm4a', a: ['-c:a', 'alac'], art: false },
  ogg: { ext: 'ogg', a: ['-c:a', 'libvorbis', '-q:a', '4'], art: false },
  opus: { ext: 'opus', a: ['-c:a', 'libopus', '-b:a', '128k'], art: false },
  wav: { ext: 'wav', a: ['-c:a', 'pcm_s16le'], art: false }
}

let seed = 1
const jobs = []

/** Queue one file. `art` = path to embed (when the container supports it). `tags: null` strips all metadata. */
function track({ path, codec, tags, art, seconds = 30 }) {
  const c = CODECS[codec]
  const file = join(outDir, path)
  const s = seed++
  jobs.push(async () => {
    if (existsSync(file)) return
    mkdirSync(dirname(file), { recursive: true })
    const argv = [...tone(s, seconds)]
    if (art && c.art) argv.push('-i', art, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic')
    if (codec === 'mp3' && art) argv.push('-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)')
    argv.push(...c.a)
    argv.push(...(tags ? meta(tags) : ['-map_metadata', '-1']))
    argv.push(file)
    await ffmpeg(argv)
  })
}

async function main() {
  const covers = {
    neon: await cover('neon-coast', '0xff2bd6', '0x2b1cff'),
    glass: await cover('glass-gardens', '0x34d399', '0x0f3d3e'),
    paper: await cover('paper-satellites', '0xfbbf24', '0x7c2d12'),
    field: await cover('field-recordings', '0x93c5fd', '0x1e3a8a'),
    opus: await cover('opus-nights', '0x1f2937', '0xd4a373'),
    summer: await cover('summer-selection', '0xfb7185', '0xfde047'),
    lumen: await cover('lumen-single', '0xa78bfa', '0x111827')
  }

  // 1. MP3, embedded art, band name with "&", a feat. credit, ReplayGain
  const neon = ['Arrival', 'Night Drive (feat. Lumen)', 'Chrome Hearts', 'Coastline']
  neon.forEach((title, i) =>
    track({
      path: `Kito & Mara/Neon Coast (2021)/${String(i + 1).padStart(2, '0')} ${title.replace(/[()]/g, '')}.mp3`,
      codec: 'mp3',
      art: covers.neon,
      tags: {
        title, artist: 'Kito & Mara', album_artist: 'Kito & Mara', album: 'Neon Coast', track: `${i + 1}/${neon.length}`,
        date: '2021', genre: 'Synthwave',
        REPLAYGAIN_TRACK_GAIN: `${(-6.2 - i * 0.4).toFixed(2)} dB`, REPLAYGAIN_TRACK_PEAK: '0.988', REPLAYGAIN_ALBUM_GAIN: '-6.80 dB', REPLAYGAIN_ALBUM_PEAK: '0.995'
      }
    })
  )

  // 2. FLAC, embedded art, two discs, multi-genre
  const glass = [
    [1, 1, 'Moss'], [1, 2, 'Greenhouse Light'], [2, 1, 'Condensation'], [2, 2, 'Bloom Cycle']
  ]
  glass.forEach(([disc, no, title]) =>
    track({
      path: `Aurelia Vance/Glass Gardens/CD${disc}/${no}-${title}.flac`,
      codec: 'flac',
      art: covers.glass,
      tags: { title, artist: 'Aurelia Vance', album_artist: 'Aurelia Vance', album: 'Glass Gardens', track: `${no}/2`, disc: `${disc}/2`, date: '2019', genre: 'Ambient;Electronic' }
    })
  )

  // 3. AAC in M4A, embedded art, "The" prefix (sort name)
  ;['Static Bloom', 'Orbit Lines', 'Low Signal'].forEach((title, i) =>
    track({
      path: `The Low Hum - Paper Satellites/${i + 1}. ${title}.m4a`,
      codec: 'm4a',
      art: covers.paper,
      tags: { title, artist: 'The Low Hum', album_artist: 'The Low Hum', album: 'Paper Satellites', track: `${i + 1}/3`, date: '2016', genre: 'Indie Rock' }
    })
  )

  // 4. OGG Vorbis, folder.jpg art
  ;['Harbour Fog', 'Pine Needles', 'Ferry at Dawn'].forEach((title, i) =>
    track({
      path: `Oslo Rain/Field Recordings/${String(i + 1).padStart(2, '0')} - ${title}.ogg`,
      codec: 'ogg',
      tags: { title, artist: 'Oslo Rain', album_artist: 'Oslo Rain', album: 'Field Recordings', track: `${i + 1}`, date: '2022', genre: 'Folk' }
    })
  )
  jobs.push(() => copyArt(covers.field, 'Oslo Rain/Field Recordings/folder.jpg'))

  // 5. Opus, cover.jpg art, diacritics
  ;['Café Noir', 'Été Indien'].forEach((title, i) =>
    track({
      path: `Mireille Ébène/Opus Nights/${i + 1} ${title}.opus`,
      codec: 'opus',
      tags: { title, artist: 'Mireille Ébène', album_artist: 'Mireille Ébène', album: 'Opus Nights', track: `${i + 1}`, date: '2020', genre: 'Jazz' }
    })
  )
  jobs.push(() => copyArt(covers.opus, 'Mireille Ébène/Opus Nights/cover.jpg'))

  // 6. Compilation: one folder, different artists, no album artist tag
  ;[['Solenne', 'Golden Hour'], ['Kito & Mara', 'Heatwave'], ['Rafa Duarte', 'Brisa']].forEach(([artist, title], i) =>
    track({
      path: `Compilations/Summer Selection/${String(i + 1).padStart(2, '0')}. ${artist} - ${title}.mp3`,
      codec: 'mp3',
      art: covers.summer,
      tags: { title, artist, album: 'Summer Selection', track: `${i + 1}/3`, date: '2023', genre: 'Pop' }
    })
  )

  // 7. WAV with RIFF INFO tags
  ;['Sketch One', 'Sketch Two'].forEach((title, i) =>
    track({
      path: `Demos/${title}.wav`,
      codec: 'wav',
      seconds: 15,
      tags: { title, artist: 'Lumen', album: 'Untitled Demos', track: `${i + 1}` }
    })
  )

  // 8. Untagged files: filename fallback
  track({ path: 'Loose/03 - Ghost Artist - Midnight Static.mp3', codec: 'mp3', tags: null })
  track({ path: 'Loose/Signal_Fade_(Official Video)_[dQw4w9WgXcQ].mp3', codec: 'mp3', tags: null })
  track({ path: 'Loose/Lumen - Afterglow.mp3', codec: 'mp3', art: covers.lumen, tags: null })

  // 9. ALAC: should be indexed but marked unplayable
  track({
    path: 'Lossless Corner/Aurelia Vance - Quiet Room (ALAC).m4a',
    codec: 'alac',
    seconds: 10,
    tags: { title: 'Quiet Room', artist: 'Aurelia Vance', album: 'Quiet Room', date: '2024', genre: 'Ambient' }
  })

  const started = Date.now()
  await pool(jobs, 6, (job) => job())
  console.log(`fixtures/library ready (${jobs.length} jobs, ${((Date.now() - started) / 1000).toFixed(1)} s)`)

  // 10. Sidecar lyrics (not an audio file: library counts stay the same). Original words, written for the tests.
  writeIfChanged('Aurelia Vance/Glass Gardens/CD1/1-Moss.lrc', MOSS_LRC)

  // 11. A song "shared for free" (free downloads, D186), served by the smoke test's mock Internet Archive.
  //     Outside the library: library counts stay the same.
  const freeSong = join(root, 'fixtures', 'online', 'Free Signal - Open Road.mp3')
  if (!existsSync(freeSong)) {
    mkdirSync(dirname(freeSong), { recursive: true })
    await ffmpeg([...tone(77, 30), ...CODECS.mp3.a, ...meta({ title: 'Open Road', artist: 'Free Signal', album: 'Netlabel Sampler', date: '2019', genre: 'Electronic' }), freeSong])
  }

  if (bulk > 0) await makeBulk(bulk)
}

const MOSS_LRC = `[ar:Aurelia Vance]
[ti:Moss]
[al:Glass Gardens]
[by:Resonance test fixtures]
[00:05.00]<00:05.00>Soft <00:05.60>green <00:06.20>over <00:06.90>the <00:07.20>stone<00:08.00>
[00:08.40]<00:08.40>Slow <00:09.00>light <00:09.60>finding <00:10.40>its <00:10.80>way <00:11.40>home<00:12.00>
[00:12.20]Every quiet morning grows
[00:15.00]
[00:18.00]Water in the hollow glass
[00:20.80]Holding all the hours that pass
[00:23.60]<00:23.60>Moss <00:24.40>on <00:24.80>the <00:25.20>window, <00:26.40>moss <00:27.20>on <00:27.60>me<00:28.40>
[00:28.60]Moss on me
`

function writeIfChanged(rel, text) {
  const dest = join(outDir, rel)
  if (existsSync(dest) && readFileSync(dest, 'utf8') === text) return
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, text)
}

async function copyArt(src, rel) {
  const dest = join(outDir, rel)
  if (existsSync(dest)) return
  mkdirSync(dirname(dest), { recursive: true })
  const { copyFile } = await import('node:fs/promises')
  await copyFile(src, dest)
}

/** N tagged MP3s (stream-copied from one base file) spread over artists/albums, for scale testing. */
/** Minimal ID3v2.4 tag (UTF-8 text frames) so bulk files don't need one ffmpeg run each. */
function id3v24(frames) {
  const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f])
  const body = Buffer.concat(
    Object.entries(frames).map(([id, text]) => {
      const data = Buffer.concat([Buffer.from([0x03]), Buffer.from(String(text), 'utf8')])
      return Buffer.concat([Buffer.from(id, 'latin1'), syncsafe(data.length), Buffer.from([0, 0]), data])
    })
  )
  return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0]), syncsafe(body.length), body])
}

async function makeBulk(n) {
  const { readFile, writeFile } = await import('node:fs/promises')
  const dir = join(root, 'fixtures', 'bulk')
  const base = join(cacheDir, 'bulk-base-notag.mp3')
  if (!existsSync(base)) await ffmpeg([...tone(99, 8), '-c:a', 'libmp3lame', '-b:a', '96k', '-write_id3v2', '0', base])
  const audio = await readFile(base)
  const items = Array.from({ length: n }, (_, i) => i)
  const started = Date.now()
  await pool(items, 32, async (i) => {
    const albumNo = Math.floor(i / 12)
    const artist = `Bulk Artist ${String(albumNo % 97).padStart(2, '0')}`
    const album = `Bulk Album ${String(albumNo).padStart(4, '0')}`
    const file = join(dir, artist, album, `${String((i % 12) + 1).padStart(2, '0')} Track ${i}.mp3`)
    if (existsSync(file)) return
    mkdirSync(dirname(file), { recursive: true })
    const tag = id3v24({ TIT2: `Track ${i}`, TPE1: artist, TPE2: artist, TALB: album, TRCK: (i % 12) + 1, TCON: ['Rock', 'Pop', 'Jazz', 'Electronic'][i % 4], TDRC: 1990 + (albumNo % 35) })
    await writeFile(file, Buffer.concat([tag, audio]))
  })
  console.log(`fixtures/bulk: ${n} files (${((Date.now() - started) / 1000).toFixed(1)} s)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
