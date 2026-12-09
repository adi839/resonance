import { Worker } from 'node:worker_threads'
import type { AnalyticsMethod, AnalyticsMethods, AnalyticsRequest, AnalyticsResponse, AnalyticsWorkerData } from '../workers/analyticsProtocol'

const CALL_TIMEOUT_MS = 20_000

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

/** Main-side handle on the analytics worker: request/response by id, restarted on the next call if it dies. */
export class AnalyticsClient {
  private worker: Worker | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1

  constructor(
    private workerPath: string,
    private data: AnalyticsWorkerData
  ) {}

  call<M extends AnalyticsMethod>(method: M, ...args: Parameters<AnalyticsMethods[M]>): Promise<ReturnType<AnalyticsMethods[M]>> {
    const worker = this.ensureWorker()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`analytics ${method} timed out`))
      }, CALL_TIMEOUT_MS)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      worker.postMessage({ id, method, args } satisfies AnalyticsRequest)
    })
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(this.workerPath, { workerData: this.data })
    worker.on('message', (res: AnalyticsResponse) => {
      const p = this.pending.get(res.id)
      if (!p) return
      this.pending.delete(res.id)
      clearTimeout(p.timer)
      if (res.ok) p.resolve(res.result)
      else p.reject(new Error(res.error))
    })
    worker.on('error', (err) => console.error('[analytics] worker error', err))
    worker.on('exit', (code) => {
      if (this.worker === worker) this.worker = null
      this.failAll(new Error(`analytics worker exited (${code})`))
    })
    this.worker = worker
    return worker
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  async stop(): Promise<void> {
    const w = this.worker
    this.worker = null
    this.failAll(new Error('analytics stopped'))
    await w?.terminate()
  }
}
