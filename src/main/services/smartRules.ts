import { normalize } from '@shared/core/normalize'
import {
  isOperatorFor,
  MAX_SMART_LIMIT,
  MAX_SMART_RULES,
  RULE_FIELDS,
  SMART_SORTS,
  type RuleField,
  type SmartRule,
  type SmartRules
} from '@shared/playlists'

/**
 * Smart playlists (M7, DECISIONS D160): rules → one parameterised SQL query over the library.
 * Text compares normalised text (case, accents and punctuation ignored); a song with several artists or
 * genres matches when any of them does. "Random" order is seeded by the day, so the list stays put
 * while you look at it and changes tomorrow.
 */

const DAY = 86_400_000

const TEXT_SQL: Record<'title' | 'album', string> = {
  title: 't.title_norm',
  album: 'al.title_norm'
}

const MULTI_SQL: Record<'artist' | 'genre', (cond: string) => string> = {
  artist: (cond) => `EXISTS (SELECT 1 FROM track_artists ta JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id AND ${cond.replace(/\$col/g, 'a.name_norm')})`,
  genre: (cond) => `EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.track_id = t.id AND ${cond.replace(/\$col/g, 'g.name_norm')})`
}

const NUMBER_SQL: Record<'year' | 'plays' | 'skips' | 'duration' | 'bpm', string> = {
  year: 't.year',
  plays: 'COALESCE(s.play_count, 0)',
  skips: 'COALESCE(s.skip_count, 0)',
  duration: '(t.duration_ms / 1000.0)',
  bpm: 'f.bpm'
}

const DATE_SQL: Record<'added' | 'lastPlayed', string> = {
  added: 't.added_at',
  lastPlayed: 's.last_played_at'
}

const SORT_SQL: Record<SmartRules['sort'], string> = {
  random: '',
  title: 't.title_norm',
  artist: 'lower(t.artist_display)',
  album: 'al.title_norm',
  added: 't.added_at',
  lastPlayed: 's.last_played_at',
  plays: 'COALESCE(s.play_count, 0)',
  year: 't.year'
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => '\\' + c)

/** Rules from storage or IPC, made safe: known fields and operators, bounded values. */
export function sanitizeRules(input: unknown): SmartRules {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<SmartRules>
  const rules: SmartRule[] = []
  for (const r of Array.isArray(raw.rules) ? raw.rules.slice(0, MAX_SMART_RULES) : []) {
    if (!r || typeof r !== 'object' || !(r.field in RULE_FIELDS)) continue
    const field = r.field as RuleField
    if (!isOperatorFor(field, r.op)) continue
    const type = RULE_FIELDS[field]
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null)
    if (type === 'text') rules.push({ field, op: r.op, value: typeof r.value === 'string' ? r.value.slice(0, 200) : String(r.value ?? '').slice(0, 200) })
    else if (type === 'bool') rules.push({ field, op: r.op, value: null })
    else {
      const value = num(r.value)
      if (value == null) continue
      rules.push(r.op === 'between' ? { field, op: r.op, value, value2: num(r.value2) ?? value } : { field, op: r.op, value })
    }
  }
  const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) && raw.limit > 0 ? Math.min(MAX_SMART_LIMIT, Math.floor(raw.limit)) : null
  return {
    match: raw.match === 'any' ? 'any' : 'all',
    rules,
    limit,
    sort: SMART_SORTS.includes(raw.sort as SmartRules['sort']) ? (raw.sort as SmartRules['sort']) : 'random',
    desc: raw.desc === true
  }
}

function ruleSql(r: SmartRule, now: number, params: unknown[]): string | null {
  const type = RULE_FIELDS[r.field]
  if (type === 'text') {
    const v = normalize(String(r.value ?? ''))
    if (!v) return null // an empty text rule matches everything: ignore it
    let cond: string
    let negate = false
    switch (r.op) {
      case 'contains':
      case 'notContains':
        cond = "$col LIKE ? ESCAPE '\\'"
        params.push(`%${likeEscape(v)}%`)
        negate = r.op === 'notContains'
        break
      case 'startsWith':
        cond = "$col LIKE ? ESCAPE '\\'"
        params.push(`${likeEscape(v)}%`)
        break
      default:
        cond = '$col = ?'
        params.push(v)
        negate = r.op === 'isNot'
    }
    let sql: string
    if (r.field === 'artist' || r.field === 'genre') sql = MULTI_SQL[r.field](cond)
    else sql = `COALESCE(${cond.replace(/\$col/g, TEXT_SQL[r.field as 'title' | 'album'])}, 0)`
    return negate ? `NOT ${sql}` : sql
  }
  if (type === 'number') {
    const col = NUMBER_SQL[r.field as keyof typeof NUMBER_SQL]
    const v = Number(r.value)
    switch (r.op) {
      case 'gt':
        params.push(v)
        return `${col} > ?`
      case 'lt':
        params.push(v)
        return `${col} < ?`
      case 'eq':
        params.push(v)
        return r.field === 'duration' || r.field === 'bpm' ? `round(${col}) = ?` : `${col} = ?`
      default: {
        const hi = Number(r.value2 ?? v)
        params.push(Math.min(v, hi), Math.max(v, hi))
        return `${col} BETWEEN ? AND ?`
      }
    }
  }
  if (type === 'date') {
    const col = DATE_SQL[r.field as keyof typeof DATE_SQL]
    const since = now - Math.max(0, Number(r.value)) * DAY
    params.push(since)
    return r.op === 'inLast' ? `${col} >= ?` : `(${col} IS NULL OR ${col} < ?)`
  }
  // liked
  return r.op === 'isTrue' ? 'fb.liked_at IS NOT NULL' : 'fb.liked_at IS NULL'
}

export interface CompiledRules {
  sql: string
  params: unknown[]
}

/** The query giving the ids of the songs a smart playlist holds, in order. */
export function compileRules(input: SmartRules, now: number): CompiledRules {
  const rules = sanitizeRules(input)
  const params: unknown[] = []
  const conds = rules.rules.map((r) => ruleSql(r, now, params)).filter((x): x is string => !!x)
  const where = conds.length ? `AND (${conds.join(rules.match === 'any' ? ' OR ' : ' AND ')})` : ''
  let order: string
  if (rules.sort === 'random') {
    // a stable shuffle for the day: Knuth's multiplicative hash of (id + day)
    params.push(Math.floor(now / DAY))
    order = '((t.id + ?) * 2654435761) % 4294967291'
  } else {
    const dir = rules.desc ? 'DESC' : 'ASC'
    order = `${SORT_SQL[rules.sort]} IS NULL, ${SORT_SQL[rules.sort]} ${dir}, t.id ${dir}`
  }
  const sql = `SELECT t.id AS id FROM tracks t
    LEFT JOIN albums al ON al.id = t.album_id
    LEFT JOIN track_stats s ON s.track_id = t.id
    LEFT JOIN track_feedback fb ON fb.track_id = t.id
    LEFT JOIN audio_features f ON f.track_id = t.id AND f.error IS NULL
    WHERE t.missing = 0 ${where}
    ORDER BY ${order}
    ${rules.limit ? 'LIMIT ?' : 'LIMIT 20000'}`
  if (rules.limit) params.push(rules.limit)
  return { sql, params }
}
