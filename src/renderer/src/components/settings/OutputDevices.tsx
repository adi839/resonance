import { useEffect, useState } from 'react'
import { addOutput, findDevice, MAX_DELAY_MS, removeOutput, setOutputDelay, type OutputChoice, type OutputDevice } from '@shared/core/audioOutputs'
import { t } from '@shared/i18n'
import { engine, type OutputState } from '../../audio/engine'
import { listOutputDevices, onOutputDevicesChange } from '../../audio/outputDevices'
import { useSettings } from '../../stores/settings'
import { Slider, Switch } from '../common/controls'

/** The audio outputs the system offers, looked at again when one is plugged in or removed. null while looking. */
function useOutputDevices(): OutputDevice[] | null {
  const [devices, setDevices] = useState<OutputDevice[] | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void listOutputDevices().then(
        (d) => alive && setDevices(d),
        () => alive && setDevices([])
      )
    }
    load()
    const off = onOutputDevicesChange(load)
    return () => {
      alive = false
      off()
    }
  }, [])
  return devices
}

/** Where the engine sends the sound now. */
function useOutputState(): OutputState {
  const [state, setState] = useState<OutputState>(() => engine.outputsNow())
  useEffect(() => {
    setState(engine.outputsNow())
    return engine.on('outputs', () => setState(engine.outputsNow()))
  }, [])
  return state
}

/**
 * Output devices (D228): tick the ones to play on. One plays there alone; several play at once, each with a delay
 * to line up a Bluetooth device with a wired one. None ticked: the system's default device, as before.
 */
export function OutputDevices() {
  const choices = useSettings((st) => st.settings?.playback.outputs) as OutputChoice[] | undefined
  const update = useSettings((st) => st.update)
  const devices = useOutputDevices()
  const state = useOutputState()
  const [drag, setDrag] = useState<Record<string, number>>({})
  if (!choices) return null
  const save = (next: OutputChoice[]): void => void update({ playback: { outputs: next } })
  const rows = (devices ?? []).map((device) => ({ device, choice: choices.find((c) => findDevice(c, [device])) ?? null }))
  // ticked earlier, not connected now: kept in the list, so it plays again when plugged in
  const absent = choices.filter((c) => !(devices ?? []).some((d) => findDevice(c, [d])))
  const status =
    devices == null ? t('settings.outputsLoading') : state.mode === 'multi' ? t('settings.outputsMany', { n: state.playing.length }) : state.mode === 'single' ? t('settings.outputsOne') : t('settings.outputsDefault')
  return (
    <div className="mt-6" data-testid="outputs">
      <div className="text-sm font-medium">{t('settings.outputs')}</div>
      <div className="mt-0.5 text-xs text-muted">{t('settings.outputsHint')}</div>
      <div className="mt-3 space-y-1" role="group" aria-label={t('settings.outputs')}>
        {devices != null && rows.length === 0 && absent.length === 0 && <div className="py-2 text-sm text-muted">{t('settings.outputsEmpty')}</div>}
        {rows.map(({ device, choice }) => (
          <OutputRow
            key={device.id}
            id={device.id}
            label={device.label || device.id}
            choice={choice}
            state={state}
            drag={drag}
            setDrag={setDrag}
            onTick={(on) => save(on ? addOutput(choices, device) : removeOutput(choices, choice?.id ?? device.id))}
            onDelay={(ms) => save(setOutputDelay(choices, choice?.id ?? device.id, ms))}
          />
        ))}
        {absent.map((c) => (
          <OutputRow key={c.id} id={c.id} label={c.label || c.id} choice={c} absent state={state} drag={drag} setDrag={setDrag} onTick={() => save(removeOutput(choices, c.id))} onDelay={() => {}} />
        ))}
      </div>
      <div className="mt-2 text-xs text-muted" data-testid="outputs-status" aria-live="polite">
        {status}
      </div>
    </div>
  )
}

function OutputRow({
  id,
  label,
  choice,
  absent,
  state,
  drag,
  setDrag,
  onTick,
  onDelay
}: {
  id: string
  label: string
  choice: OutputChoice | null
  absent?: boolean
  state: OutputState
  drag: Record<string, number>
  setDrag: (f: (d: Record<string, number>) => Record<string, number>) => void
  onTick: (on: boolean) => void
  onDelay: (ms: number) => void
}) {
  const on = choice != null
  const failed = on && state.failed.includes(choice.id)
  const merged = on && state.merged.includes(choice.id)
  const playing = on && state.mode === 'multi' && state.playing.includes(choice.id)
  const note = absent ? t('settings.outputMissing') : failed ? t('settings.outputFailed') : merged ? t('settings.outputSame') : ''
  const delay = (choice && drag[choice.id]) ?? choice?.delayMs ?? 0
  return (
    <div className="rounded-lg px-1 py-1.5" data-testid="output-row" data-device={id} data-on={on || undefined}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="truncate text-sm">{label}</div>
          {note && <div className="text-xs text-muted">{note}</div>}
        </div>
        <Switch checked={on} onChange={onTick} label={label} />
      </div>
      {playing && choice && (
        <div className="mt-1.5 flex items-center gap-3 pl-1" data-testid="output-delay" title={t('settings.outputDelayHint')}>
          <span className="w-12 shrink-0 text-xs text-muted">{t('settings.outputDelay')}</span>
          <Slider
            label={`${t('settings.outputDelay')}: ${label}`}
            value={delay}
            max={MAX_DELAY_MS}
            step={10}
            onChange={(v) => setDrag((d) => ({ ...d, [choice.id]: v }))}
            onCommit={(v) => {
              setDrag((d) => {
                const { [choice.id]: _gone, ...rest } = d
                return rest
              })
              onDelay(v)
            }}
          />
          <span className="w-14 shrink-0 text-right text-xs tabular text-muted">{t('settings.outputDelayMs', { n: delay })}</span>
        </div>
      )}
    </div>
  )
}
