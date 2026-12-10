import { contextBridge, ipcRenderer } from 'electron'
import type { AnalysisApi } from '../shared/analysis'

/** Preload of the hidden analysis window: two calls, nothing else (least privilege). */
const api: AnalysisApi = {
  next: () => ipcRenderer.invoke('analysis:next'),
  done: (trackId, result) => ipcRenderer.invoke('analysis:done', trackId, result)
}

contextBridge.exposeInMainWorld('analysis', api)
