#!/usr/bin/env node
/**
 * Renders the Resonance mark (the same SVG as the in-app Logo and the tray icon) into the installer and
 * app icons: build/icon.ico (16–256 px, PNG entries) and build/icon.png (512 px).
 * Run after changing the logo: `node scripts/make-icon.mjs`. The outputs are committed.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'build')
mkdirSync(out, { recursive: true })

const LOGO = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#a78bfa"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs>
<rect width="32" height="32" rx="9" fill="url(#g)"/><circle cx="11" cy="16" r="2.6" fill="#0b0712"/>
<path d="M15 10.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="#0b0712" stroke-width="2.4" stroke-linecap="round"/>
<path d="M19.2 7a12 12 0 0 1 0 18" fill="none" stroke="#0b0712" stroke-width="2.4" stroke-linecap="round" opacity="0.7"/>`

const render = (px) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 32 32">${LOGO}</svg>`), { density: 72 * Math.max(1, px / 32) })
    .resize(px, px)
    .png({ compressionLevel: 9 })
    .toBuffer()

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const images = await Promise.all(sizes.map(render))

// ICO: header, one directory entry per size, then the PNG data (Windows Vista+ reads PNG entries)
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
const entries = Buffer.alloc(16 * sizes.length)
let offset = header.length + entries.length
sizes.forEach((px, i) => {
  const e = i * 16
  entries.writeUInt8(px >= 256 ? 0 : px, e)
  entries.writeUInt8(px >= 256 ? 0 : px, e + 1)
  entries.writeUInt8(0, e + 2)
  entries.writeUInt8(0, e + 3)
  entries.writeUInt16LE(1, e + 4)
  entries.writeUInt16LE(32, e + 6)
  entries.writeUInt32LE(images[i].length, e + 8)
  entries.writeUInt32LE(offset, e + 12)
  offset += images[i].length
})
writeFileSync(join(out, 'icon.ico'), Buffer.concat([header, entries, ...images]))
writeFileSync(join(out, 'icon.png'), await render(512))
console.log(`build/icon.ico (${sizes.join(', ')} px) and build/icon.png (512 px) written`)
