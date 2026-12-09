import { useEffect, useRef, useState } from 'react'
import { bandLevels, logBands, smoothLevels } from '@shared/core/spectrum'
import { engine } from '../../audio/engine'
import { cn } from '../../lib/util'
import { usePlayer } from '../../stores/player'
import { useSettings } from '../../stores/settings'

const BARS = 64

/** Debug counters for tests: frames drawn and whether the loop is running. */
export const visualizerStats = { frames: 0, running: false, allowed: false }
;(window as unknown as { __resonanceVisualizer: typeof visualizerStats }).__resonanceVisualizer = visualizerStats

function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const on = (): void => setM(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [q])
  return m
}

interface BatteryLike extends EventTarget {
  charging: boolean
}

/** True while running on battery (laptop unplugged). Desktops report "charging". */
function useOnBattery(): boolean {
  const [onBattery, setOnBattery] = useState(false)
  useEffect(() => {
    const get = (navigator as Navigator & { getBattery?: () => Promise<BatteryLike> }).getBattery
    if (!get) return
    let battery: BatteryLike | null = null
    const on = (): void => setOnBattery(!!battery && !battery.charging)
    void get.call(navigator).then((b) => {
      battery = b
      on()
      b.addEventListener('chargingchange', on)
    }).catch(() => {})
    return () => battery?.removeEventListener('chargingchange', on)
  }, [])
  return onBattery
}

/** D55: on by default; off on battery, when reduced motion is preferred, or by the setting. */
export function useVisualizerAllowed(): boolean {
  const setting = useSettings((s) => s.settings?.ui.visualizer ?? true)
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const onBattery = useOnBattery()
  return setting && !reduced && !onBattery
}

/**
 * Log-binned spectrum bars drawn from the engine's AnalyserNode on a canvas, in the accent colour.
 * The rAF loop runs only while allowed and visible; after a pause it lets the bars fall, then stops.
 */
export function Visualizer({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  // kept across pause/resume so bars fall smoothly instead of snapping to zero
  const levelRef = useRef(new Float32Array(BARS))
  const allowed = useVisualizerAllowed()
  const isPlaying = usePlayer((s) => s.isPlaying)

  useEffect(() => {
    visualizerStats.allowed = allowed
    const canvas = ref.current
    if (!allowed || !canvas) return
    const g = canvas.getContext('2d')
    if (!g) return
    let w = 0
    let h = 0
    let dpr = 1
    const resize = (): void => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const target = new Float32Array(BARS)
    const level = levelRef.current
    let freq: Uint8Array<ArrayBuffer> | null = null
    let bands: [number, number][] = []
    let color = ''
    let colorAt = -1e9
    let last = performance.now()
    let raf = 0

    const frame = (now: number): void => {
      // ~60 fps is plenty for bars; high-refresh displays would otherwise draw 2–4× as often
      if (now - last < 15) {
        raf = requestAnimationFrame(frame)
        return
      }
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const an = engine.analyserNode
      if (an && isPlaying && !document.hidden) {
        if (!freq || freq.length !== an.frequencyBinCount) {
          freq = new Uint8Array(an.frequencyBinCount)
          bands = logBands(an.frequencyBinCount, an.context.sampleRate, BARS)
        }
        an.getByteFrequencyData(freq)
        bandLevels(freq, bands, target)
      } else {
        target.fill(0)
      }
      smoothLevels(level, target, dt)
      if (now - colorAt > 250) {
        color = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#a78bfa'
        colorAt = now
      }

      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const gap = Math.max(2, w / BARS / 4)
      const bw = (w - gap * (BARS - 1)) / BARS
      const grad = g.createLinearGradient(0, h, 0, 0)
      grad.addColorStop(0, `color-mix(in srgb, ${color} 10%, transparent)`)
      grad.addColorStop(1, `color-mix(in srgb, ${color} 55%, transparent)`)
      g.fillStyle = grad
      g.beginPath()
      let peak = 0
      for (let i = 0; i < BARS; i++) {
        const v = level[i]
        if (v > peak) peak = v
        const bh = Math.max(2, v * h * 0.92)
        g.roundRect(i * (bw + gap), h - bh, bw, bh, [Math.min(bw / 2, 4), Math.min(bw / 2, 4), 0, 0])
      }
      g.fill()
      visualizerStats.frames++

      // paused and settled: stop until playback resumes (the effect restarts on isPlaying)
      if (!isPlaying && peak < 0.004) {
        visualizerStats.running = false
        return
      }
      raf = requestAnimationFrame(frame)
    }
    visualizerStats.running = true
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      visualizerStats.running = false
    }
  }, [allowed, isPlaying])

  if (!allowed) return null
  return <canvas ref={ref} aria-hidden data-testid="visualizer" className={cn('block', className)} />
}
