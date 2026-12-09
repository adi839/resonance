import type { StatsService } from '../services/stats'

/** Methods the analytics worker answers (main → worker → main). The recommender (M6) joins here. */
export type AnalyticsMethods = Pick<StatsService, 'overview' | 'wrapped' | 'periods'>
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
