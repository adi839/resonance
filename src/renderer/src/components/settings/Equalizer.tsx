import { RotateCcw } from 'lucide-react'
import { Slider as RSlider } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cleanBands, EQ_FREQUENCIES, EQ_MAX_DB, EQ_PRESETS, EQ_PRESET_IDS, presetOf, type EqPresetId } from '@shared/core/audioDsp'
import { t } from '@shared/i18n'
import { engine } from '../../audio/engine'
import { cn } from '../../lib/util'
import { useSettings } from '../../stores/settings'
import { IconButton, Switch } from '../common/controls'

const freqLabel = (f: number): string => (f >= 1000 ? `${f / 1000}k` : String(f))
const dbLabel = (v: number): string => (v > 0 ? `+${v}` : String(v))

/** One vertical band: the fill grows from the 0 dB line, the thumb shows the gain. */
function BandSlider({
  value,
  label,
  disabled,
  onChange,
  onCommit,
  testId
}: {
  value: number
  label: string
  disabled: boolean
  onChange: (v: number) => void
  onCommit: (v: number) => void
  testId?: string
}) {
  const pct = (Math.abs(value) / (2 * EQ_MAX_DB)) * 100
  return (
    <RSlider.Root
      orientation="vertical"
      min={-EQ_MAX_DB}
      max={EQ_MAX_DB}
      step={0.5}
      value={[value]}
      disabled={disabled}
      onValueChange={([v]) => onChange(v)}
      onValueCommit={([v]) => onCommit(v)}
      data-testid={testId}
      className={cn('group relative flex h-40 w-6 touch-none select-none flex-col items-center', disabled && 'opacity-40')}
    >
      <RSlider.Track className="relative w-1 grow rounded-full bg-fg/[0.12]">
        <span
          aria-hidden
          className="absolute left-0 w-full rounded-full bg-accent transition-[height] duration-75"
          style={value >= 0 ? { bottom: '50%', height: `${pct}%` } : { top: '50%', height: `${pct}%` }}
        />
        <RSlider.Range className="absolute w-full opacity-0" />
      </RSlider.Track>
      <RSlider.Thumb
        aria-label={label}
        aria-valuetext={`${dbLabel(value)} dB`}
        className="block h-3.5 w-3.5 rounded-full bg-fg shadow-[0_2px_8px_rgb(0_0_0/0.5)] ring-accent transition-transform duration-100 hover:scale-110 focus-visible:outline-none focus-visible:ring-2"
      />
    </RSlider.Root>
  )
}

/** The response curve through the band values, drawn behind the sliders. */
function Curve({ bands, enabled }: { bands: number[]; enabled: boolean }) {
  const d = useMemo(() => {
    const pts = bands.map((v, i) => [((i + 0.5) / bands.length) * 100, 50 - (v / EQ_MAX_DB) * 50] as const)
    let path = `M 0 ${pts[0][1]} L ${pts[0][0]} ${pts[0][1]}`
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)]
      const p1 = pts[i]
      const p2 = pts[i + 1]
      const p3 = pts[Math.min(pts.length - 1, i + 2)]
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
      path += ` C ${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2[0]} ${p2[1]}`
    }
    const last = pts[pts.length - 1]
    return `${path} L 100 ${last[1]}`
  }, [bands])
  return (
    <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
      <line x1="0" x2="100" y1="50" y2="50" className="stroke-fg/15" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="3 4" />
      <path d={`${d} L 100 50 L 0 50 Z`} className={enabled ? 'fill-accent/10' : 'fill-fg/[0.03]'} />
      <path d={d} fill="none" className={enabled ? 'stroke-accent' : 'stroke-fg/25'} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * The 10-band equalizer (M7, D157): on/off, presets, bands and pre-amp. Dragging plays through the engine
 * at once; the setting is saved when the drag ends.
 */
export function Equalizer() {
  const playback = useSettings((s) => s.settings?.playback)
  const update = useSettings((s) => s.update)
  const [bands, setBands] = useState<number[]>(() => cleanBands(playback?.eqBands))
  const [preamp, setPreamp] = useState(playback?.preampDb ?? 0)
  const dragging = useRef(false)
  useEffect(() => {
    if (!playback || dragging.current) return
    setBands(cleanBands(playback.eqBands))
    setPreamp(playback.preampDb)
  }, [playback])
  if (!playback) return null
  const enabled = playback.eqEnabled
  const preset = presetOf(bands)

  const live = (next: number[], pre = preamp): void => {
    dragging.current = true
    setBands(next)
    setPreamp(pre)
    engine.setEq({ enabled, bands: next, preampDb: pre })
  }
  const save = (next: number[], pre = preamp): void => {
    dragging.current = false
    void update({ playback: { eqBands: next, eqPreset: presetOf(next) ?? 'custom', preampDb: pre } })
  }
  const choose = (id: EqPresetId): void => {
    const next = [...EQ_PRESETS[id]]
    setBands(next)
    void update({ playback: { eqBands: next, eqPreset: id, ...(enabled ? {} : { eqEnabled: true }) } })
  }

  return (
    <div className="rounded-xl bg-fg/[0.04] p-5 ring-1 ring-inset ring-line" data-testid="equalizer">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium" id="eq-title">
            {t('settings.eq')}
          </div>
          <div className="mt-0.5 text-xs text-muted">{t('settings.eqHint')}</div>
        </div>
        <div className="flex items-center gap-2">
          <IconButton label={t('settings.eqReset')} size="sm" disabled={preset === 'flat' && preamp === 0} onClick={() => { setPreamp(0); choose('flat') }}>
            <RotateCcw className="h-4 w-4" />
          </IconButton>
          <Switch checked={enabled} onChange={(v) => void update({ playback: { eqEnabled: v } })} label={t('settings.eq')} />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label={t('settings.eqPresets')}>
        {EQ_PRESET_IDS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={preset === id}
            onClick={() => choose(id)}
            className={cn(
              'rounded-full px-3 py-1 text-xs font-medium transition-colors',
              preset === id ? 'bg-fg text-bg' : 'bg-fg/[0.07] text-fg hover:bg-fg/[0.12]'
            )}
          >
            {t(`settings.eqPreset.${id}`)}
          </button>
        ))}
        {!preset && <span className="rounded-full bg-accent/20 px-3 py-1 text-xs font-medium text-accent">{t('settings.eqCustom')}</span>}
      </div>

      <div className="mt-5 flex items-stretch gap-4">
        <div className="flex flex-col items-center gap-2 border-r border-line pr-4">
          <span className="text-[11px] font-medium text-muted tabular">{dbLabel(preamp)}</span>
          <BandSlider
            value={preamp}
            label={t('settings.eqPreamp')}
            disabled={!enabled}
            onChange={(v) => live(bands, v)}
            onCommit={(v) => save(bands, v)}
          />
          <span className="text-[11px] font-semibold text-subtle">{t('settings.eqPreampShort')}</span>
        </div>
        <div className="relative flex-1">
          <div className="absolute inset-x-0 top-[22px] h-40">
            <Curve bands={bands} enabled={enabled} />
          </div>
          <div className="relative grid grid-cols-10">
            {EQ_FREQUENCIES.map((f, i) => (
              <div key={f} className="flex flex-col items-center gap-2">
                <span className="text-[11px] font-medium text-muted tabular">{dbLabel(bands[i])}</span>
                <BandSlider
                  value={bands[i]}
                  label={t('settings.eqBand', { freq: f >= 1000 ? `${f / 1000} kHz` : `${f} Hz` })}
                  disabled={!enabled}
                  testId={`eq-band-${i}`}
                  onChange={(v) => live(bands.map((b, j) => (j === i ? v : b)))}
                  onCommit={(v) => save(bands.map((b, j) => (j === i ? v : b)))}
                />
                <span className="text-[11px] font-semibold text-subtle tabular">{freqLabel(f)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
