import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    build: {
      // native modules stay external (package.json "dependencies"); ESM-only libs get bundled
      externalizeDeps: true
    }
  },
  preload: {
    resolve: { alias: shared },
    build: {
      // sandboxed preload must be a single CJS file
      externalizeDeps: false
    }
  },
  renderer: {
    resolve: {
      alias: { ...shared, '@renderer': resolve(__dirname, 'src/renderer/src') }
    },
    plugins: [react(), tailwindcss()],
    build: {
      // electron-vite leaves output unminified by default; a smaller bundle parses faster at startup
      minify: true
    }
  }
})
