import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../../lib/util'

/** Width of an element, kept current with a ResizeObserver. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/**
 * Chart tooltip: the value leads, the label follows (dataviz interaction rules). Positioned inside the
 * chart's relative container, kept within its width.
 */
export function ChartTooltip({ x, y, width, value, label }: { x: number; y: number; width: number; value: string; label: string }) {
  const W = 168
  const left = Math.max(0, Math.min(width - W, x - W / 2))
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-10 rounded-lg border border-line bg-elevated/95 px-3 py-2 shadow-card backdrop-blur"
      style={{ left, top: Math.max(0, y - 58), width: W }}
    >
      <div className="text-sm font-semibold text-fg">{value}</div>
      <div className="truncate text-xs text-muted">{label}</div>
    </div>
  )
}

/** A card section on the Stats page. */
export function Card({ title, hint, action, children, className }: { title: string; hint?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-2xl bg-fg/[0.04] p-5 ring-1 ring-line', className)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold tracking-tight text-fg">{title}</h2>
          {hint && <p className="mt-0.5 text-sm text-muted">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Visually hidden data table, or a visible one when `show` (the "Show as table" toggle). */
export function DataTable({ caption, head, rows, show }: { caption: string; head: [string, string]; rows: [string, string][]; show: boolean }) {
  return (
    <div className={show ? 'mt-4 max-h-64 overflow-auto rounded-lg ring-1 ring-line' : 'sr-only'}>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-elevated text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="px-3 py-2 font-semibold">{head[0]}</th>
            <th className="px-3 py-2 text-right font-semibold">{head[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b], i) => (
            <tr key={i} className="border-t border-line">
              <td className="px-3 py-1.5 text-fg">{a}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-muted">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
