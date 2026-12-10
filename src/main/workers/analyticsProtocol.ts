import type { RecommenderService } from '../services/recommender'
import type { StatsService } from '../services/stats'
import type { PlaylistMatcher } from '../services/playlistMatcher'

/** Methods the analytics worker answers (main → worker → main): stats, Wrapped and the recommender. */
export type AnalyticsMethods = Pick<StatsService, 'overview' | 'wrapped' | 'periods'> & {
  recsHome: RecommenderService['home']
  recsMix: RecommenderService['mix']
  recsRadio: RecommenderService['radio']
  recsSmartShuffle: RecommenderService['smartShuffle']
  recsSimilar: RecommenderService['similar']
  matchImport: PlaylistMatcher['preview']
  matchPlaceholders: PlaylistMatcher['placeholders']
}
export type AnalyticsMethod = keyof AnalyticsMethods

export interface AnalyticsWorkerData {
  dbPath: string
}

export interface AnalyticsRequest {
  id: number
  method: AnalyticsMethod
  args: unknown[]
}

export type AnalyticsResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string }
