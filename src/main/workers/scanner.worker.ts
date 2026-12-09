import { parentPort, workerData } from 'node:worker_threads'
import { openDatabase } from '../db/connection'
import type { ScanJob, ScanMessage, ScanWorkerData } from '../scan/messages'
import { Scanner } from '../scan/scanner'

const port = parentPort
if (!port) throw new Error('scanner.worker must run as a worker thread')

const data = workerData as ScanWorkerData
const db = openDatabase(data.dbPath, { migrate: false })
const scanner = new Scanner(db, data.coversDir, (m: ScanMessage) => port.postMessage(m))
scanner.ensureSearchIndex()

port.on('message', (job: ScanJob) => scanner.enqueue(job))
