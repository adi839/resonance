import { describe, expect, it } from 'vitest'
import {
  addOutput,
  clockOrder,
  cleanOutputs,
  findDevice,
  MAX_DELAY_MS,
  MAX_OUTPUTS,
  removeOutput,
  resolveOutputs,
  setOutputDelay,
  type ActiveOutput,
  type OutputChoice,
  type OutputDevice
} from './audioOutputs'

const dev = (id: string, label: string, groupId = id): OutputDevice => ({ id, label, groupId })
const pick = (id: string, label = '', delayMs = 0): OutputChoice => ({ id, label, delayMs })

// what Chromium lists on a PC with a monitor and Bluetooth headphones
const DEFAULT = dev('default', 'Default - Headphones (Arctis) (Bluetooth)', 'hp')
const MONITOR = dev('mon1', 'XF273U W2 (NVIDIA High Definition Audio)', 'mon')
const HEADPHONES = dev('hp1', 'Headphones (Arctis) (Bluetooth)', 'hp')
const DEVICES = [DEFAULT, MONITOR, HEADPHONES]

describe('cleanOutputs (settings come from a file)', () => {
  it('keeps good entries in order, with their name and delay', () => {
    expect(cleanOutputs([pick('a', 'Speakers', 120), pick('b', 'Headphones')])).toEqual([pick('a', 'Speakers', 120), pick('b', 'Headphones')])
  })
  it('drops what is not a list, not an object, has no id, or is the communications copy', () => {
    expect(cleanOutputs(undefined)).toEqual([])
    expect(cleanOutputs('default')).toEqual([])
    expect(cleanOutputs([null, 5, 'x', {}, { id: '' }, { id: 7 }, { id: 'communications' }, pick('ok')])).toEqual([pick('ok')])
  })
  it('keeps each device once and at most MAX_OUTPUTS', () => {
    expect(cleanOutputs([pick('a'), pick('a', 'again'), pick('b')]).map((c) => c.id)).toEqual(['a', 'b'])
    const many = Array.from({ length: 100 }, (_, i) => pick(`d${i}`))
    expect(cleanOutputs(many)).toHaveLength(MAX_OUTPUTS)
  })
  it('keeps as many devices as a PC can have: ten are all kept', () => {
    const ten = Array.from({ length: 10 }, (_, i) => pick(`d${i}`, `Device ${i}`, i * 10))
    expect(cleanOutputs(ten)).toEqual(ten)
    const devices = ten.map((c, i) => dev(c.id, c.label, `g${i}`))
    expect(resolveOutputs(ten, devices).active).toHaveLength(10)
  })
  it('rounds the delay and keeps it between 0 and the limit; anything else is 0', () => {
    const d = (x: unknown) => cleanOutputs([{ id: 'a', delayMs: x }])[0].delayMs
    expect(d(12.6)).toBe(13)
    expect(d(-40)).toBe(0)
    expect(d(99999)).toBe(MAX_DELAY_MS)
    expect(d('50')).toBe(0)
    expect(d(NaN)).toBe(0)
    expect(d(Infinity)).toBe(0)
    expect(d(undefined)).toBe(0)
  })
  it('tidies and cuts the name', () => {
    expect(cleanOutputs([{ id: 'a', label: '  Two   words \n' }])[0].label).toBe('Two words')
    expect(cleanOutputs([{ id: 'a', label: 'x'.repeat(500) }])[0].label).toHaveLength(200)
    expect(cleanOutputs([{ id: 'a', label: 42 }])[0].label).toBe('')
  })
})

describe('findDevice', () => {
  it('finds a device by its id', () => {
    expect(findDevice(pick('mon1', 'old name'), DEVICES)).toBe(MONITOR)
  })
  it('falls back to the only device with that name (ids can change)', () => {
    expect(findDevice(pick('gone', 'xf273u w2 (nvidia high definition audio)'), DEVICES)).toBe(MONITOR)
  })
  it('does not guess when two devices share the name, or the name is empty', () => {
    const twins = [dev('t1', 'USB Audio'), dev('t2', 'USB Audio')]
    expect(findDevice(pick('gone', 'USB Audio'), twins)).toBeNull()
    expect(findDevice(pick('gone', ''), DEVICES)).toBeNull()
  })
  it('is null when it is not connected', () => {
    expect(findDevice(pick('gone', 'Unplugged speakers'), DEVICES)).toBeNull()
  })
})

describe('resolveOutputs', () => {
  it('nothing ticked: nothing to open (the system default plays)', () => {
    expect(resolveOutputs([], DEVICES)).toEqual({ active: [], missing: [], merged: [] })
  })
  it('two different devices play together, in the order ticked, with their delays', () => {
    const r = resolveOutputs([pick('mon1', '', 200), pick('hp1', '', 0)], DEVICES)
    expect(r.active.map((a) => [a.choiceId, a.deviceId, a.delayMs])).toEqual([
      ['mon1', 'mon1', 200],
      ['hp1', 'hp1', 0]
    ])
    expect(r.missing).toEqual([])
    expect(r.merged).toEqual([])
  })
  it('a device that is not connected is kept apart, and the rest still play', () => {
    const r = resolveOutputs([pick('mon1'), pick('hp-lost', 'Lost headphones')], DEVICES)
    expect(r.active.map((a) => a.deviceId)).toEqual(['mon1'])
    expect(r.missing).toEqual(['hp-lost'])
  })
  it('the system default and the headphones it points to are one device: played once', () => {
    const r = resolveOutputs([pick('default'), pick('hp1'), pick('mon1')], DEVICES)
    expect(r.active.map((a) => a.deviceId)).toEqual(['default', 'mon1'])
    expect(r.merged).toEqual(['hp1'])
  })
  it('the communications copy is never played', () => {
    const r = resolveOutputs([pick('communications', 'x')], [...DEVICES, dev('communications', 'Communications - Headphones', 'hp')])
    expect(r.active).toEqual([])
    expect(r.missing).toEqual(['communications'])
  })
  it('a device found by name plays under its new id', () => {
    const r = resolveOutputs([pick('old-id', 'XF273U W2 (NVIDIA High Definition Audio)', 80)], DEVICES)
    expect(r.active).toEqual([{ choiceId: 'old-id', deviceId: 'mon1', label: MONITOR.label, delayMs: 80 }])
  })
  it('devices without a group are told apart by id only', () => {
    const r = resolveOutputs([pick('a'), pick('b')], [dev('a', 'A', ''), dev('b', 'B', '')])
    expect(r.active.map((a) => a.deviceId)).toEqual(['a', 'b'])
  })
})

describe('clockOrder: which device the context’s own output goes to', () => {
  const act = (deviceId: string, label: string): ActiveOutput => ({ choiceId: deviceId, deviceId, label, delayMs: 0 })
  const bt1 = act('bt1', 'Headphones (Arctis) (Bluetooth)')
  const bt2 = act('bt2', 'Headphones (AirPods) (Bluetooth)')
  const wired = act('w', 'Speakers (Realtek High Definition Audio)')
  it('a device that isn’t Bluetooth goes first, the rest keep their order', () => {
    expect(clockOrder([bt1, bt2, wired], null).map((a) => a.deviceId)).toEqual(['w', 'bt1', 'bt2'])
  })
  it('the device that already has it keeps it, even Bluetooth', () => {
    expect(clockOrder([wired, bt1, bt2], 'bt2').map((a) => a.deviceId)).toEqual(['bt2', 'w', 'bt1'])
  })
  it('all Bluetooth: the first ticked; a current device that is gone changes nothing', () => {
    expect(clockOrder([bt1, bt2], null).map((a) => a.deviceId)).toEqual(['bt1', 'bt2'])
    expect(clockOrder([bt1, bt2], 'gone').map((a) => a.deviceId)).toEqual(['bt1', 'bt2'])
    expect(clockOrder([], null)).toEqual([])
  })
})

describe('ticking, unticking, delay', () => {
  it('ticking adds the device once, with no delay', () => {
    const one = addOutput([], MONITOR)
    expect(one).toEqual([pick('mon1', MONITOR.label, 0)])
    expect(addOutput(one, MONITOR)).toEqual(one)
    expect(addOutput(one, HEADPHONES).map((c) => c.id)).toEqual(['mon1', 'hp1'])
  })
  it('ticking a device already saved under its old id does not add it twice', () => {
    const saved = [pick('old-id', MONITOR.label, 50)]
    expect(addOutput(saved, MONITOR)).toEqual(saved)
  })
  it('unticking removes it; the delay changes only that one and stays in range', () => {
    const list = [pick('a', 'A', 10), pick('b', 'B', 20)]
    expect(removeOutput(list, 'a')).toEqual([pick('b', 'B', 20)])
    expect(setOutputDelay(list, 'b', 70)).toEqual([pick('a', 'A', 10), pick('b', 'B', 70)])
    expect(setOutputDelay(list, 'b', 5000)[1].delayMs).toBe(MAX_DELAY_MS)
    expect(setOutputDelay(list, 'zzz', 70)).toEqual(list)
  })
})
