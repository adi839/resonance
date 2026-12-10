import { parentPort, workerData } from 'node:worker_threads'
import { openDatabase } from '../db/connection'
import { StatsService } from '../services/stats'
import { RecommenderService } from '../services/recommender'
import { PlaylistMatcher } from '../services/playlistMatcher'
import type { AnalyticsMethods, AnalyticsRequest, AnalyticsResponse, AnalyticsWorkerData } from './analyticsProtocol'

/**
 * Analytics worker: listening stats and Wrapped (later the recommender) on its own SQLite connection,
 * so aggregations over a large play log never stall the main process. WAL lets it read while main writes.
 */
const port = parentPort
if (!port) throw new Error('analytics.worker must run as a worker thread')

const data = workerData as AnalyticsWorkerData
const db = openDatabase(data.dbPath, { migrate: false })
const stats = new StatsService(db)
const recs = new RecommenderService(db)
const matcher = new PlaylistMatcher(db)

const handlers: AnalyticsMethods = {
  overview: (range, now) => stats.overview(range, now),
  wrapped: (period) => stats.wrapped(period),
  periods: () => stats.periods(),
  recsHome: (now) => recs.home(now),
  recsMix: (key, now) => recs.mix(key, now),
  recsRadio: (seed, opts) => recs.radio(seed, opts),
  recsSmartShuffle: (input) => recs.smartShuffle(input),
  recsSimilar: (id, limit) => recs.similar(id, limit),
  matchImport: (playlists, version) => matcher.preview(playlists, version),
  matchPlaceholders: (version) => matcher.placeholders(version)
}

port.on('message', (req: AnalyticsRequest) => {
  let res: AnalyticsResponse
  try {
    const fn = handlers[req.method] as (...a: unknown[]) => unknown
    res = { id: req.id, ok: true, result: fn(...req.args) }
  } catch (e) {
    res = { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  port.postMessage(res)
})
