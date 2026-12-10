import type { DB } from '../db/connection'
import type { PersistedPlayerState, PlayerSave } from '@shared/types'
import type { QueueState } from '@shared/core/queue'
import { queueStateSchema } from '../ipc/schemas'

const QUEUE_KEY = 'player.queue'
const POSITION_KEY = 'player.position'

/**
 * Player state between restarts (DECISIONS D34), in `kv`. The queue (which can hold a 20k-track context)
 * is written only when it changes; the position is a tiny row written every few seconds.
 */
export class PlayerStateService {
  private upsert
  private select
  private finalWaiters: (() => void)[] = []

  constructor(db: DB) {
    this.upsert = db.prepare(
      'INSERT INTO kv (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json'
    )
    this.select = db.prepare('SELECT value_json FROM kv WHERE key = ?')
  }

  private read(key: string): unknown {
    const row = this.select.get(key) as { value_json: string } | undefined
    if (!row) return null
    try {
      return JSON.parse(row.value_json)
    } catch {
      return null
    }
  }

  load(): PersistedPlayerState | null {
    const rawQueue = this.read(QUEUE_KEY)
    const pos = this.read(POSITION_KEY) as { trackId?: unknown; positionMs?: unknown; savedAt?: unknown } | null
    const parsed = rawQueue ? queueStateSchema.safeParse(rawQueue) : null
    const queue = parsed?.success ? (parsed.data as QueueState) : null
    if (!queue && !pos) return null
    return {
      queue,
      trackId: typeof pos?.trackId === 'number' ? pos.trackId : null,
      positionMs: typeof pos?.positionMs === 'number' ? pos.positionMs : 0,
      savedAt: typeof pos?.savedAt === 'number' ? pos.savedAt : 0
    }
  }

  save(s: PlayerSave): void {
    if (s.queue) this.upsert.run(QUEUE_KEY, JSON.stringify(s.queue))
    this.upsert.run(POSITION_KEY, JSON.stringify({ trackId: s.trackId, positionMs: Math.round(s.positionMs), savedAt: Date.now() }))
    if (s.final) {
      const waiters = this.finalWaiters
      this.finalWaiters = []
      waiters.forEach((w) => w())
    }
  }

  /** Small window state kept with the player's (the mini player's place on screen). */
  getKv<T>(key: string): T | null {
    return this.read(key) as T | null
  }

  setKv(key: string, value: unknown): void {
    this.upsert.run(key, JSON.stringify(value))
  }

  /** Resolves when the renderer has sent its final save (or after `timeoutMs`). */
  waitForFinal(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.finalWaiters = this.finalWaiters.filter((w) => w !== done)
        resolve()
      }, timeoutMs)
      this.finalWaiters.push(done)
    })
  }
}
