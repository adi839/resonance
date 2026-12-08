import { EventEmitter } from 'node:events'
import type { DB } from '../db/connection'
import { DEFAULT_SETTINGS, mergeSettings, type DeepPartial, type Settings } from '@shared/settings'

const KEY = 'settings'

/** Settings stored as one JSON document in `kv`, always merged over defaults (so new keys get defaults). */
export class SettingsService extends EventEmitter {
  private current: Settings

  constructor(private db: DB) {
    super()
    const row = db.prepare('SELECT value_json FROM kv WHERE key = ?').get(KEY) as { value_json: string } | undefined
    let stored: unknown = {}
    if (row) {
      try {
        stored = JSON.parse(row.value_json)
      } catch {
        stored = {}
      }
    }
    this.current = mergeSettings(structuredClone(DEFAULT_SETTINGS), stored)
  }

  get(): Settings {
    return this.current
  }

  set(patch: DeepPartial<Settings>): Settings {
    this.current = mergeSettings(this.current, patch)
    this.db
      .prepare('INSERT INTO kv (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json')
      .run(KEY, JSON.stringify(this.current))
    this.emit('changed', this.current)
    return this.current
  }
}
