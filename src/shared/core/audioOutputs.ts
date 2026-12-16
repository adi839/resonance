/**
 * Listening on several devices at once (D228): the outputs the user ticked, and which of them are connected
 * now. Pure rules; the audio engine opens the devices (renderer/src/audio/engine.ts).
 */

/** One output the user ticked: remembered by the system's device id and its name (an id can change). */
export interface OutputChoice {
  id: string
  label: string
  /** how long this device waits before it plays, to line it up with a slower one (a Bluetooth one) */
  delayMs: number
}

/** An output the system offers now (from enumerateDevices). */
export interface OutputDevice {
  id: string
  label: string
  /** devices of one piece of hardware share it ("Default" and the headphones it points to) */
  groupId: string
}

/** A ticked output that is connected now, as the engine opens it. */
export interface ActiveOutput {
  /** the saved choice it comes from */
  choiceId: string
  /** the device's id now */
  deviceId: string
  label: string
  delayMs: number
}

/** A safety limit for a damaged settings file: no PC has this many audio devices. */
export const MAX_OUTPUTS = 32
export const MAX_DELAY_MS = 500

/** Chromium lists a "communications" copy of the default device: never offered, so never played twice. */
export const COMMUNICATIONS_ID = 'communications'

function clampDelay(ms: unknown): number {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : 0
  return Math.max(0, Math.min(MAX_DELAY_MS, Math.round(n)))
}

/** The saved list, made safe: settings come from a file the user (or a bug) may have changed. */
export function cleanOutputs(raw: unknown): OutputChoice[] {
  if (!Array.isArray(raw)) return []
  const out: OutputChoice[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (out.length >= MAX_OUTPUTS) break
    if (typeof r !== 'object' || r === null) continue
    const o = r as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id.slice(0, 300) : ''
    if (!id || id === COMMUNICATIONS_ID || seen.has(id)) continue
    seen.add(id)
    const label = typeof o.label === 'string' ? o.label.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    out.push({ id, label, delayMs: clampDelay(o.delayMs) })
  }
  return out
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The device a saved choice points to now: the one with its id, else the only one with its name (ids can
 * change, for example after the browser data is cleared). null when it isn't connected.
 */
export function findDevice(choice: OutputChoice, devices: readonly OutputDevice[]): OutputDevice | null {
  const byId = devices.find((d) => d.id === choice.id)
  if (byId) return byId
  if (!choice.label) return null
  const byName = devices.filter((d) => d.label && same(d.label, choice.label))
  return byName.length === 1 ? byName[0] : null
}

export interface ResolvedOutputs {
  /** connected, in the order they were ticked */
  active: ActiveOutput[]
  /** ticked, not connected now (kept, so they come back when plugged in) */
  missing: string[]
  /** ticked, but the same hardware as an earlier one (the system default and the headphones it points to) */
  merged: string[]
}

/** Which of the ticked outputs to play on now. The same hardware is never opened twice. */
export function resolveOutputs(choices: readonly OutputChoice[], devices: readonly OutputDevice[]): ResolvedOutputs {
  const active: ActiveOutput[] = []
  const missing: string[] = []
  const merged: string[] = []
  const ids = new Set<string>()
  const groups = new Set<string>()
  for (const c of choices) {
    const d = findDevice(c, devices)
    if (!d || d.id === COMMUNICATIONS_ID) {
      missing.push(c.id)
      continue
    }
    if (ids.has(d.id) || (d.groupId && groups.has(d.groupId))) {
      merged.push(c.id)
      continue
    }
    ids.add(d.id)
    if (d.groupId) groups.add(d.groupId)
    active.push({ choiceId: c.id, deviceId: d.id, label: d.label || c.label, delayMs: clampDelay(c.delayMs) })
  }
  return { active, missing, merged }
}

/**
 * With several devices the context's own output goes to one of them and the others get streams: the one that
 * already has it keeps it (switching makes a gap), else a device that isn't Bluetooth (its clock is steadier, and
 * the others follow it), else the first ticked. Returns the devices in the order to try.
 */
export function clockOrder(active: readonly ActiveOutput[], currentDeviceId: string | null): ActiveOutput[] {
  const rank = (a: ActiveOutput): number => (a.deviceId === currentDeviceId ? 0 : /bluetooth/i.test(a.label) ? 2 : 1)
  return active.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a)
}

/** Tick a device (at the end of the list); ticking it again changes nothing. */
export function addOutput(choices: readonly OutputChoice[], device: OutputDevice): OutputChoice[] {
  if (choices.some((c) => findDevice(c, [device]))) return [...choices]
  return cleanOutputs([...choices, { id: device.id, label: device.label, delayMs: 0 }])
}

export function removeOutput(choices: readonly OutputChoice[], choiceId: string): OutputChoice[] {
  return choices.filter((c) => c.id !== choiceId)
}

export function setOutputDelay(choices: readonly OutputChoice[], choiceId: string, delayMs: number): OutputChoice[] {
  return choices.map((c) => (c.id === choiceId ? { ...c, delayMs: clampDelay(delayMs) } : c))
}
