/**
 * Updates (D213–D218): new versions come from the app's own GitHub releases, download in the background and
 * install when the app closes. What main tells the renderer, and the schedule, which is plain logic so it can
 * be tested without Electron.
 */

/** where the releases are (the installer, latest.yml and its blockmap are attached to each one) */
export const RELEASES_URL = 'https://github.com/adi839/resonance/releases'

/** A release's own page, for "What's new". */
export function releasePage(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`
}

export type UpdateState =
  /** not an installed copy (a dev build, a folder that was never installed): updates come to the installed app only */
  | 'unavailable'
  /** nothing checked in this session yet, or a check or download was stopped */
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'downloading'
  /** downloaded and checked: it installs when the app closes, or now with Restart */
  | 'ready'
  | 'error'

/**
 * Why the last check or download failed: the online switch is off, GitHub didn't answer in time or couldn't be
 * reached, the download didn't match its checksum, or anything else.
 */
export type UpdateError = 'offline' | 'timeout' | 'network' | 'damaged' | 'failed'

export interface UpdateStatus {
  state: UpdateState
  /** this version */
  current: string
  /** the newer version found (downloading, ready) */
  version: string | null
  /** download progress, 0–100 (downloading) */
  percent: number | null
  /** when a check last reached GitHub (ms since the epoch) */
  checkedAt: number | null
  error: UpdateError | null
  /** the version this one replaced, on the first launch after an update (for one notice) */
  updatedFrom: string | null
}

/** automatic checks happen at most this often; the time is kept, so restarting doesn't add checks */
export const AUTO_CHECK_EVERY_MS = 4 * 3600_000
/** a failed automatic check is tried again after this long */
export const RETRY_AFTER_FAILURE_MS = 30 * 60_000
/** how often the schedule looks whether a check is due */
export const TICK_MS = 10 * 60_000
/** the first automatic check after launch: the first seconds belong to the UI and the library */
export const FIRST_CHECK_DELAY_MS = 30_000
/** "Check now" shortly after a check that worked answers with that result */
export const MANUAL_CHECK_GAP_MS = 30_000
/** a check (three small requests) gives up after this long */
export const CHECK_TIMEOUT_MS = 20_000
/** a download gives up when no data arrives for this long */
export const DOWNLOAD_IDLE_MS = 60_000

/**
 * Compare two versions (`1.6.0`, `1.10.2`, `v2.0.0`): negative when `a` is older, positive when newer.
 * A pre-release (`2.0.0-beta.1`) comes before its release. Anything unreadable counts as 0.0.0.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { core: number[]; pre: boolean } => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim())
    return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: !!m[4] } : { core: [0, 0, 0], pre: false }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  return x.pre === y.pre ? 0 : x.pre ? -1 : 1
}

export interface AutoCheckInput {
  now: number
  /** the last check that reached GitHub */
  lastCheckAt: number | null
  /** the last check or download that failed (this session) */
  failedAt: number | null
  /** the newest version the last check saw */
  seen: string | null
  current: string
}

/**
 * Whether an automatic check is due: never within half an hour of a failure; right away when the last check
 * saw a newer version that isn't installed yet (it comes from the download cache); otherwise every four hours.
 */
export function autoCheckDue(i: AutoCheckInput): boolean {
  if (i.failedAt != null && i.now - i.failedAt < RETRY_AFTER_FAILURE_MS && i.now >= i.failedAt) return false
  if (i.seen && compareVersions(i.seen, i.current) > 0) return true
  if (i.lastCheckAt == null) return true
  // a clock that went back must not stop checks for good
  return i.now < i.lastCheckAt || i.now - i.lastCheckAt >= AUTO_CHECK_EVERY_MS
}

/** Sort an updater error into what the user is told. */
export function classifyUpdateError(e: unknown): UpdateError {
  const err = e as { code?: unknown; message?: unknown; statusCode?: unknown } | null
  const code = typeof err?.code === 'string' ? err.code : ''
  const message = typeof err?.message === 'string' ? err.message : String(e)
  if (code === 'ERR_CHECKSUM_MISMATCH' || /checksum mismatch/i.test(message)) return 'damaged'
  if (
    typeof err?.statusCode === 'number' ||
    /^(ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)/.test(code) ||
    /net::ERR_|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(message)
  )
    return 'network'
  return 'failed'
}
