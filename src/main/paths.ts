import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export interface AppPaths {
  userData: string
  db: string
  covers: string
  logs: string
}

let cached: AppPaths | null = null

export function appPaths(): AppPaths {
  if (cached) return cached
  const userData = app.getPath('userData')
  const p: AppPaths = {
    userData,
    db: join(userData, 'resonance.db'),
    covers: join(userData, 'covers'),
    logs: join(userData, 'logs')
  }
  for (const dir of [p.userData, p.covers, p.logs]) mkdirSync(dir, { recursive: true })
  cached = p
  return p
}
