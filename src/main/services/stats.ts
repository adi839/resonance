import type { DB } from '../db/connection'
import { dayParts, dayToIso, DAY_MS, localDay, localMidnight, localMonthStart, streaks } from '@shared/core/localTime'
import { affinityFromTotals, EVENT_WEIGHT_SQL } from '@shared/core/recommender/affinity'
import type { StatsOverview, StatsRange, TopEntry, WrappedData, WrappedPeriod } from '@shared/types'

/** D36: 4 weeks = 28 days, 6 months = 182 days (26 weeks), all time = the whole log. */
export const RANGE_DAYS: Record<Exclude<StatsRange, 'all'>, number> = { '4w': 28, '6m': 182 }
/** D38: forgotten favourites = top 10 % all-time affinity, not played for 60 days, and played a few times. */
export const FORGOTTEN_AFTER_DAYS = 60
export const FORGOTTEN_MIN_PLAYS = 3
const TOP_LIMIT = 50

/** Local day / hour / weekday of a play, from its start and the UTC offset stored with it. */
const LOCAL = '(started_at + tz_offset_min * 60000)'
const DAY_SQL = `(${LOCAL} / 86400000)`
const HOUR_SQL = `((${LOCAL} % 86400000) / 3600000)`
/** 1970-01-01 was a Thursday (weekday 4). */
const WEEKDAY_SQL = `((${DAY_SQL} + 4) % 7)`

interface DayRow {
  day: number
  ms: number
  plays: number
  skips: number
}

/**
 * Listening statistics over the play log (ARCHITECTURE §4 Stats). Synchronous SQL on the main process
 * connection; aggregation per track goes through a small TEMP table so the artist / album / genre
 * roll-ups don't re-scan the log. Local time comes from the offset stored with each play.
 */
export class StatsService {
  private perDay
  private heat
  private fillPer
  private clearPer
  private topTracks
  private topArtists
  private topAlbums
  private topGenres
  private countTracks
  private countArtists
  private countAlbums
  private skipped
  private totals
  private countedDays
  private affinityRows
  private firstCounted
  private allTime
  private newTracks
  private newArtists
  private hoursRows
  private cache: { key: string; days: number[] } | null = null
  private forgottenCache: { key: string; value: StatsOverview['forgotten'] } | null = null

  constructor(private db: DB) {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS stats_per (
      track_id INTEGER PRIMARY KEY, plays INTEGER NOT NULL, ms INTEGER NOT NULL, skips INTEGER NOT NULL, n INTEGER NOT NULL)`)
    const range = 'started_at >= @from AND started_at < @to'
    this.perDay = db.prepare(`
      SELECT ${DAY_SQL} AS day, SUM(ms_listened) AS ms, SUM(counted) AS plays, SUM(outcome = 'skipped') AS skips
      FROM play_events WHERE ${range} GROUP BY day ORDER BY day`)
    this.heat = db.prepare(`
      SELECT ${WEEKDAY_SQL} AS wd, ${HOUR_SQL} AS hr, SUM(ms_listened) AS ms
      FROM play_events WHERE ${range} GROUP BY wd, hr`)
    this.hoursRows = db.prepare(`SELECT ${HOUR_SQL} AS hr, SUM(ms_listened) AS ms FROM play_events WHERE ${range} GROUP BY hr`)
    this.clearPer = db.prepare('DELETE FROM temp.stats_per')
    this.fillPer = db.prepare(`
      INSERT INTO temp.stats_per (track_id, plays, ms, skips, n)
      SELECT track_id, SUM(counted), SUM(ms_listened), SUM(outcome = 'skipped'), COUNT(*)
      FROM play_events WHERE ${range} GROUP BY track_id`)
    const order = 'HAVING plays > 0 ORDER BY plays DESC, ms DESC, id LIMIT ?'
    this.topTracks = db.prepare(`SELECT track_id AS id, plays, ms FROM temp.stats_per WHERE plays > 0 ORDER BY plays DESC, ms DESC, id LIMIT ?`)
    // an artist credited twice on one track (primary and featured) counts once
    const artistJoin = `(SELECT DISTINCT p.track_id, ta.artist_id, p.plays, p.ms FROM temp.stats_per p
      JOIN track_artists ta ON ta.track_id = p.track_id WHERE p.plays > 0)`
    this.topArtists = db.prepare(`SELECT artist_id AS id, SUM(plays) AS plays, SUM(ms) AS ms FROM ${artistJoin} GROUP BY artist_id ${order}`)
    this.topAlbums = db.prepare(`
      SELECT t.album_id AS id, SUM(p.plays) AS plays, SUM(p.ms) AS ms FROM temp.stats_per p
      JOIN tracks t ON t.id = p.track_id WHERE t.album_id IS NOT NULL GROUP BY t.album_id ${order}`)
    this.topGenres = db.prepare(`
      SELECT tg.genre_id AS id, SUM(p.plays) AS plays, SUM(p.ms) AS ms FROM temp.stats_per p
      JOIN track_genres tg ON tg.track_id = p.track_id GROUP BY tg.genre_id ${order}`)
    this.countTracks = db.prepare('SELECT COUNT(*) AS n FROM temp.stats_per WHERE plays > 0')
    this.countArtists = db.prepare(`SELECT COUNT(DISTINCT artist_id) AS n FROM ${artistJoin}`)
    this.countAlbums = db.prepare(`
      SELECT COUNT(DISTINCT t.album_id) AS n FROM temp.stats_per p JOIN tracks t ON t.id = p.track_id
      WHERE p.plays > 0 AND t.album_id IS NOT NULL`)
    this.skipped = db.prepare(`
      SELECT track_id AS id, skips, plays FROM temp.stats_per WHERE skips >= 2
      ORDER BY skips DESC, CAST(skips AS REAL) / n DESC, track_id LIMIT 20`)
    this.totals = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(ms_listened), 0) AS ms FROM play_events WHERE ${range}`)
    this.countedDays = db.prepare(`SELECT DISTINCT ${DAY_SQL} AS day FROM play_events WHERE counted = 1 ORDER BY day`)
    this.affinityRows = db.prepare(`
      SELECT a.id, a.w, a.n, a.c, a.plays, a.last, f.liked_at IS NOT NULL AS liked
      FROM (SELECT track_id AS id, SUM(${EVENT_WEIGHT_SQL}) AS w, COUNT(*) AS n, SUM(outcome = 'completed') AS c,
              SUM(counted) AS plays, MAX(started_at) AS last
            FROM play_events GROUP BY track_id) a
      JOIN tracks t ON t.id = a.id AND t.missing = 0 AND t.playable = 1
      LEFT JOIN track_feedback f ON f.track_id = a.id
      WHERE f.hidden_at IS NULL`)
    this.firstCounted = db.prepare(`SELECT track_id AS id, started_at AS at FROM play_events WHERE ${range} AND counted = 1 ORDER BY started_at, id LIMIT 1`)
    // cheap: index lookups and the per-track counters, not a scan of the log
    this.allTime = db.prepare(`
      SELECT (SELECT MIN(started_at) FROM play_events) AS first, (SELECT MAX(id) FROM play_events) AS maxId,
        COALESCE(SUM(play_count), 0) AS counted, COALESCE(SUM(play_count + skip_count), 0) || ':' || COALESCE(SUM(ms_total), 0) AS n,
        (SELECT COUNT(*) || ':' || COALESCE(MAX(liked_at), 0) || ':' || COALESCE(MAX(hidden_at), 0) FROM track_feedback) AS fb
      FROM track_stats`)
    const firsts = 'SELECT track_id, MIN(started_at) AS f FROM play_events WHERE counted = 1 GROUP BY track_id'
    this.newTracks = db.prepare(`SELECT COUNT(*) AS n FROM (${firsts}) WHERE f >= @from AND f < @to`)
    this.newArtists = db.prepare(`
      SELECT COUNT(*) AS n FROM (SELECT ta.artist_id, MIN(x.f) AS f FROM (${firsts}) x
        JOIN track_artists ta ON ta.track_id = x.track_id GROUP BY ta.artist_id) WHERE f >= @from AND f < @to`)
  }

  /* ───────── shared pieces ───────── */

  /** Aggregate the window per track into temp.stats_per (used by the top lists that follow). */
  private aggregate(from: number, to: number): void {
    this.db.transaction(() => {
      this.clearPer.run()
      this.fillPer.run({ from, to })
    })()
  }

  private top(limit: number): StatsOverview['top'] {
    return {
      tracks: this.topTracks.all(limit) as TopEntry[],
      artists: this.topArtists.all(limit) as TopEntry[],
      albums: this.topAlbums.all(limit) as TopEntry[],
      genres: this.topGenres.all(limit) as TopEntry[]
    }
  }

  /** All-time facts, and a key that changes whenever the log or likes / hides change (for the caches). */
  private allTimeInfo(): { first: number | null; counted: number; key: string; fbKey: string } {
    const r = this.allTime.get() as { first: number | null; counted: number; maxId: number | null; n: string; fb: string }
    const key = `${r.maxId}:${r.n}`
    return { first: r.first, counted: r.counted, key, fbKey: `${key}|${r.fb}` }
  }

  /** Sorted local days with a counted play, all time (cached until the log changes). */
  private days(key: string): number[] {
    if (this.cache?.key !== key) this.cache = { key, days: (this.countedDays.all() as { day: number }[]).map((r) => r.day) }
    return this.cache.days
  }

  /* ───────── overview ───────── */

  overview(range: StatsRange, now = Date.now()): StatsOverview {
    const t0 = performance.now()
    const info = this.allTimeInfo()
    const today = localDay(now)
    const to = now + 60_000
    let from: number | null = null
    if (range !== 'all') from = localMidnight(now, -(RANGE_DAYS[range] - 1))
    const w = { from: from ?? 0, to }

    const dayRows = this.perDay.all(w) as DayRow[]
    let totalMs = 0
    let plays = 0
    let skips = 0
    for (const r of dayRows) {
      totalMs += r.ms
      plays += r.plays
      skips += r.skips
    }

    const heatmap = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
    for (const r of this.heat.all(w) as { wd: number; hr: number; ms: number }[]) heatmap[r.wd][r.hr] = r.ms

    // series
    let seriesUnit: StatsOverview['seriesUnit']
    let series: StatsOverview['series']
    if (range === '4w' || range === '6m') {
      const fromDay = localDay(from!)
      const size = range === '4w' ? 1 : 7
      const n = Math.ceil((today - fromDay + 1) / size)
      seriesUnit = range === '4w' ? 'day' : 'week'
      series = Array.from({ length: n }, (_, i) => ({ start: dayToIso(fromDay + i * size), ms: 0 }))
      for (const r of dayRows) {
        const i = Math.floor((r.day - fromDay) / size)
        if (i >= 0 && i < n) series[i].ms += r.ms
      }
    } else {
      seriesUnit = 'month'
      series = []
      if (dayRows.length) {
        const first = dayParts(dayRows[0].day)
        const last = dayParts(today)
        const idx = (y: number, m: number): number => (y - first.year) * 12 + (m - first.month)
        const n = idx(last.year, last.month) + 1
        for (let i = 0; i < n; i++) {
          const y = first.year + Math.floor((first.month - 1 + i) / 12)
          const m = ((first.month - 1 + i) % 12) + 1
          series.push({ start: `${y}-${String(m).padStart(2, '0')}-01`, ms: 0 })
        }
        for (const r of dayRows) {
          const p = dayParts(r.day)
          const i = idx(p.year, p.month)
          if (i >= 0 && i < n) series[i].ms += r.ms
        }
      }
    }

    const allDays = this.days(info.key)
    const st = streaks(allDays, today)

    this.aggregate(w.from, to)
    const top = this.top(TOP_LIMIT)
    const tracks = (this.countTracks.get() as { n: number }).n
    const artists = (this.countArtists.get() as { n: number }).n
    const mostSkipped = this.skipped.all() as StatsOverview['mostSkipped']

    return {
      range,
      from,
      to: now,
      totalMs,
      plays,
      skips,
      tracks,
      artists,
      heatmap,
      series,
      seriesUnit,
      streak: { current: st.current, longest: st.longest, longestEnd: st.longestEnd != null ? dayToIso(st.longestEnd) : null },
      top,
      mostSkipped,
      forgotten: this.forgottenCached(info.fbKey, now),
      firstPlayedAt: info.first,
      totalCountedAllTime: info.counted,
      tookMs: Math.round((performance.now() - t0) * 10) / 10
    }
  }

  private forgottenCached(fbKey: string, now: number): StatsOverview['forgotten'] {
    const key = `${fbKey}|${Math.floor(now / DAY_MS)}`
    if (this.forgottenCache?.key !== key) this.forgottenCache = { key, value: this.forgotten(now) }
    return this.forgottenCache.value
  }

  /** D38: the top 10 % of tracks by all-time affinity (no decay) that haven't been played for 60 days. */
  forgotten(now = Date.now(), limit = 20): StatsOverview['forgotten'] {
    const rows = this.affinityRows.all() as { id: number; w: number; n: number; c: number; plays: number; last: number; liked: number }[]
    const scored = rows
      .map((r) => ({ r, a: affinityFromTotals(r.w, r.n, r.c, !!r.liked) }))
      .filter((x) => x.a > 0)
      .sort((x, y) => y.a - x.a || x.r.id - y.r.id)
    const cutoff = now - FORGOTTEN_AFTER_DAYS * DAY_MS
    return scored
      .slice(0, Math.ceil(scored.length * 0.1))
      .filter((x) => x.r.last < cutoff && x.r.plays >= FORGOTTEN_MIN_PLAYS)
      .slice(0, limit)
      .map((x) => ({ id: x.r.id, plays: x.r.plays, lastPlayedAt: x.r.last }))
  }

  /* ───────── Wrapped ───────── */

  /** Years and months that have counted plays, newest first. */
  periods(): WrappedPeriod[] {
    const byYear = new Map<number, Set<number>>()
    for (const d of this.days(this.allTimeInfo().key)) {
      const p = dayParts(d)
      let s = byYear.get(p.year)
      if (!s) byYear.set(p.year, (s = new Set()))
      s.add(p.month)
    }
    return [...byYear.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([year, months]) => ({ year, months: [...months].sort((a, b) => b - a) }))
  }

  wrapped(period: { year: number; month?: number | null }): WrappedData {
    const t0 = performance.now()
    const { year } = period
    const month = period.month ?? null
    const from = month ? localMonthStart(year, month) : localMonthStart(year, 1)
    const to = month ? localMonthStart(year, month + 1) : localMonthStart(year + 1, 1)
    const prevFrom = month ? localMonthStart(year, month - 1) : localMonthStart(year - 1, 1)
    const w = { from, to }

    const dayRows = this.perDay.all(w) as DayRow[]
    let totalMs = 0
    let plays = 0
    let busiest: DayRow | null = null
    const byMonth = new Map<number, number>()
    for (const r of dayRows) {
      totalMs += r.ms
      plays += r.plays
      if (!busiest || r.ms > busiest.ms) busiest = r
      const m = dayParts(r.day).month
      byMonth.set(m, (byMonth.get(m) ?? 0) + r.ms)
    }
    let topMonth: WrappedData['topMonth'] = null
    if (!month) for (const [m, ms] of byMonth) if (!topMonth || ms > topMonth.ms) topMonth = { month: m, ms }

    const hours = new Array<number>(24).fill(0)
    for (const r of this.hoursRows.all(w) as { hr: number; ms: number }[]) hours[r.hr] = r.ms

    const streak = streaks(
      dayRows.filter((r) => r.plays > 0).map((r) => r.day),
      Number.NaN
    )

    this.aggregate(from, to)
    const top = this.top(10)
    const prev = this.totals.get({ from: prevFrom, to: from }) as { n: number; ms: number }
    const first = this.firstCounted.get(w) as { id: number; at: number } | undefined

    return {
      year,
      month,
      from,
      to,
      totalMs,
      plays,
      tracks: (this.countTracks.get() as { n: number }).n,
      artists: (this.countArtists.get() as { n: number }).n,
      albums: (this.countAlbums.get() as { n: number }).n,
      newTracks: (this.newTracks.get(w) as { n: number }).n,
      newArtists: (this.newArtists.get(w) as { n: number }).n,
      topTracks: top.tracks,
      topArtists: top.artists,
      topAlbums: top.albums,
      topGenres: top.genres,
      hours,
      busiestDay: busiest && busiest.ms > 0 ? { date: dayToIso(busiest.day), ms: busiest.ms } : null,
      longestStreak: streak.longest,
      topMonth,
      firstTrack: first ? { id: first.id, at: first.at } : null,
      previousMs: prev.n > 0 ? prev.ms : null,
      tookMs: Math.round((performance.now() - t0) * 10) / 10
    }
  }
}
