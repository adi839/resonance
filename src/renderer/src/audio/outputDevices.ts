import { COMMUNICATIONS_ID, type OutputDevice } from '@shared/core/audioOutputs'

let override: OutputDevice[] | null = null

/** Test hook: pretend the system offers these outputs (null: the real ones). */
export function overrideOutputDevices(list: OutputDevice[] | null): void {
  override = list
}

/**
 * The audio outputs the system offers now, with their names (Electron shows them without asking). Chromium's
 * "communications" copy of the default device is left out.
 */
export async function listOutputDevices(): Promise<OutputDevice[]> {
  if (override) return override
  const all = await navigator.mediaDevices.enumerateDevices()
  return all
    .filter((d) => d.kind === 'audiooutput' && d.deviceId !== COMMUNICATIONS_ID)
    .map((d) => ({ id: d.deviceId, label: d.label.replace(/\s+/g, ' ').trim(), groupId: d.groupId }))
}

/** Run `fn` when outputs are plugged in or removed (and once more for the test hook's change). */
export function onOutputDevicesChange(fn: () => void): () => void {
  const md = navigator.mediaDevices
  md?.addEventListener('devicechange', fn)
  return () => md?.removeEventListener('devicechange', fn)
}
