import { AlertCircle, CloudOff, Mic2, Minus, Music2, Plus, RotateCw, Settings2 } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { findActiveLine, lineStartPosition, type LrcLine } from '@shared/core/lrc'
import { upcoming } from '@shared/core/queue'
import { t } from '@shared/i18n'
import type { LyricsResult } from '@shared/types'
import { engine } from '../../audio/engine'
import { formatDuration } from '../../lib/format'
import { cn } from '../../lib/util'
import { loadLyrics, setLyricsOffset, useLyrics, useLyricsStore } from '../../stores/lyrics'
import { usePlayer } from '../../stores/player'
import { Button, IconButton, keepFocus, Tooltip } from '../common/controls'

export type LyricsVariant = 'panel' | 'immersive'

/** where the active line sits, from the top of the view */
const ANCHOR = 0.35
/** manual scrolling pauses the follow-along for this long */
const RESUME_MS = 3000
/** a first line later than this gets a "♪" intro line */
const INTRO_MS = 4000
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'])

interface LyricsViewProps {
  trackId: number | null
  title?: string
  variant: LyricsVariant
  onOpenSettings: () => void
  className?: string
}

/**
 * Lyrics for the playing track (brief §F): synced lines that follow playback, plain text, or why there are none.
 * Used by the right panel and by Now Playing. Lookups happen only while one of those is on screen (D128).
 */
export function LyricsView({ trackId, title, variant, onOpenSettings, className }: LyricsViewProps) {
  const entry = useLyrics(trackId)
  const data = entry && entry.status !== 'failed' ? entry.data : undefined
  const busy = entry?.status === 'loading'
  let body: ReactNode
  let state: string
  if (trackId == null) {
    state = 'idle'
    body = <Message icon={<Music2 />} title={t('lyrics.nothing')} variant={variant} />
  } else if (entry?.status === 'failed') {
    state = 'failed'
    body = <Message icon={<AlertCircle />} title={t('lyrics.error')} hint={t('lyrics.errorHint')} action={{ label: t('lyrics.retry'), onClick: () => void loadLyrics(trackId, { refetch: true }) }} variant={variant} />
  } else if (!data) {
    state = 'loading'
    body = <Skeleton variant={variant} />
  } else if (data.synced) {
    state = 'synced'
    body = <SyncedLyrics key={trackId} data={data} variant={variant} />
  } else if (data.instrumental) {
    state = 'instrumental'
    body = <Message icon={<Music2 />} title={t('lyrics.instrumental')} hint={t('lyrics.instrumentalHint')} variant={variant} />
  } else if (data.plain) {
    state = 'plain'
    body = <PlainLyrics key={trackId} text={data.plain} variant={variant} />
  } else {
    state = data.miss ?? 'not_found'
    body = <MissMessage data={data} busy={busy} variant={variant} onOpenSettings={onOpenSettings} />
  }
  const content = !!data && (data.synced || data.instrumental || !!data.plain)
  return (
    <div role="region" aria-label={title ? t('lyrics.region', { title }) : t('lyrics.title')} data-testid="lyrics-view" data-state={state} className={cn('flex min-h-0 flex-col', className)}>
      <div className="relative min-h-0 flex-1">{body}</div>
      {content && trackId != null && <Footer trackId={trackId} data={data} busy={busy} variant={variant} />}
      {data && <PrefetchNext />}
    </div>
  )
}

/* ───────── synced lyrics ───────── */

function SyncedLyrics({ data, variant }: { data: LyricsResult; variant: LyricsVariant }) {
  const { lines, hasWordTiming } = data
  const offset = data.offsetMs + data.userOffsetMs
  const offsetRef = useRef(offset)
  offsetRef.current = offset
  const reduced = !!useReducedMotion()
  const isPlaying = usePlayer((s) => s.isPlaying)
  const boxRef = useRef<HTMLDivElement>(null)
  const lineEls = useRef<(HTMLElement | null)[]>([])
  const introEl = useRef<HTMLButtonElement>(null)
  const [active, setActive] = useState(() => findActiveLine(lines, engine.positionMs + offset))
  const activeRef = useRef(active)
  const [browsing, setBrowsing] = useState(false)
  const browsingRef = useRef(false)
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const followed = useRef(false)
  const intro = lines.length > 0 && lines[0].timeMs > INTRO_MS

  // playback position → active line (React state, only when it changes) and word sweep (DOM, every frame)
  useEffect(() => {
    const tick = (): void => {
      const now = engine.positionMs + offsetRef.current
      const i = findActiveLine(lines, now)
      if (i !== activeRef.current) {
        activeRef.current = i
        setActive(i)
      }
      if (hasWordTiming && i >= 0) paintWords(lineEls.current[i], lines, i, now)
    }
    tick()
    if (isPlaying) {
      let raf = requestAnimationFrame(function loop() {
        tick()
        raf = requestAnimationFrame(loop)
      })
      return () => cancelAnimationFrame(raf)
    }
    // paused: seeks and offset changes still move the highlight
    const off = engine.on('seeked', tick)
    const id = setInterval(tick, 250)
    return () => {
      off()
      clearInterval(id)
    }
  }, [lines, hasWordTiming, isPlaying])

  const follow = useCallback(
    (i: number, smooth: boolean) => {
      const box = boxRef.current
      const el = i < 0 ? (introEl.current ?? lineEls.current[0]) : lineEls.current[i]
      if (!box || !el) return
      const top = el.offsetTop + el.offsetHeight / 2 - box.clientHeight * ANCHOR
      box.scrollTo({ top: Math.max(0, top), behavior: smooth && !reduced ? 'smooth' : 'auto' })
    },
    [reduced]
  )

  // keep the active line in place: instantly on first show, smoothly after; not while the user is reading around
  useLayoutEffect(() => {
    if (!browsingRef.current) follow(active, followed.current)
    followed.current = true
  }, [active, follow])

  // the panel opening or the window resizing moves lines around
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const ro = new ResizeObserver(() => {
      if (!browsingRef.current) follow(activeRef.current, false)
    })
    ro.observe(box)
    return () => ro.disconnect()
  }, [follow])

  const stopBrowsing = useCallback(() => {
    clearTimeout(resumeTimer.current)
    browsingRef.current = false
    setBrowsing(false)
  }, [])
  const browse = useCallback(() => {
    browsingRef.current = true
    setBrowsing(true)
    clearTimeout(resumeTimer.current)
    resumeTimer.current = setTimeout(() => {
      stopBrowsing()
      follow(activeRef.current, true)
    }, RESUME_MS)
  }, [follow, stopBrowsing])
  useEffect(() => () => clearTimeout(resumeTimer.current), [])

  const seekLine = useCallback(
    (i: number) => {
      stopBrowsing()
      const at = i < 0 ? 0 : lineStartPosition(lines[i].timeMs, data.offsetMs, data.userOffsetMs)
      usePlayer.getState().seek(at)
      // the highlight follows from the seek; scroll now so a click on the active line also re-centres it
      follow(i, true)
    },
    [lines, data.offsetMs, data.userOffsetMs, follow, stopBrowsing]
  )
  const register = useCallback((i: number, el: HTMLElement | null) => {
    lineEls.current[i] = el
  }, [])

  return (
    <div
      ref={boxRef}
      data-testid="lyrics-synced"
      data-active-line={active}
      onWheel={browse}
      onTouchMove={browse}
      // a press on the scrollbar (the box itself, not a line) starts a manual scroll
      onPointerDown={(e) => e.target === e.currentTarget && browse()}
      onKeyDown={(e) => SCROLL_KEYS.has(e.key) && browse()}
      onFocus={(e) => e.target !== e.currentTarget && e.target.matches(':focus-visible') && browse()}
      className={cn('lyrics-scroll scroll-y absolute inset-0', browsing && 'lyrics-browsing', variant === 'immersive' ? 'lyrics-immersive pl-1 pr-6' : 'lyrics-panel px-5')}
    >
      <div aria-hidden style={{ height: `${ANCHOR * 100}%` }} />
      {intro && (
        <button
          ref={introEl}
          type="button"
          onClick={() => seekLine(-1)}
          onMouseDown={keepFocus}
          aria-label={t('lyrics.seekTo', { time: formatDuration(0) })}
          className={cn('lyric-line', active < 0 ? 'is-active' : 'is-past')}
          style={{ '--d': active < 0 ? 0 : Math.min(active + 1, 4) } as CSSProperties}
        >
          <Dots on={active < 0} />
        </button>
      )}
      {lines.map((line, i) => (
        <LyricLine key={i} line={line} index={i} rel={Math.max(-4, Math.min(4, i - active))} onSeek={seekLine} register={register} />
      ))}
      <div aria-hidden style={{ height: '55%' }} />
    </div>
  )
}

const LyricLine = memo(function LyricLine({
  line,
  index,
  rel,
  onSeek,
  register
}: {
  line: LrcLine
  index: number
  /** distance from the active line, clamped to ±4 */
  rel: number
  onSeek: (i: number) => void
  register: (i: number, el: HTMLElement | null) => void
}) {
  const active = rel === 0
  const empty = !line.text.trim()
  const ref = useCallback((el: HTMLButtonElement | null) => register(index, el), [register, index])
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => onSeek(index)}
      onMouseDown={keepFocus}
      aria-current={active ? 'true' : undefined}
      aria-label={empty ? t('lyrics.seekTo', { time: formatDuration(line.timeMs) }) : undefined}
      data-line={index}
      className={cn('lyric-line', active ? 'is-active' : rel < 0 ? 'is-past' : 'is-future')}
      style={{ '--d': Math.abs(rel) } as CSSProperties}
    >
      {empty ? (
        <Dots on={active} />
      ) : active && line.words?.length ? (
        line.words.map((w, k) => (
          <span key={k} className="lyric-word">
            {w.text}
          </span>
        ))
      ) : (
        line.text
      )}
    </button>
  )
})

/** Word-by-word sweep on the active line: a 0–1 `--p` per word span (no React render per frame). */
function paintWords(el: HTMLElement | null | undefined, lines: readonly LrcLine[], i: number, now: number): void {
  const words = lines[i].words
  if (!el || !words?.length) return
  const spans = el.children
  const lineEnd = lines[i + 1]?.timeMs ?? words[words.length - 1].timeMs + 1500
  for (let k = 0; k < spans.length && k < words.length; k++) {
    const start = words[k].timeMs
    const end = Math.min(words[k + 1]?.timeMs ?? lineEnd, lineEnd)
    const p = now <= start ? 0 : now >= end ? 1 : (now - start) / Math.max(1, end - start)
    const span = spans[k] as HTMLElement
    const v = p.toFixed(3)
    if (span.dataset.p !== v) {
      span.dataset.p = v
      span.style.setProperty('--p', v)
    }
  }
}

function Dots({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={cn('lyric-dots', on && 'is-on')}>
      <i />
      <i />
      <i />
    </span>
  )
}

/* ───────── plain lyrics, states ───────── */

function PlainLyrics({ text, variant }: { text: string; variant: LyricsVariant }) {
  const stanzas = useMemo(() => text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean), [text])
  return (
    <div data-testid="lyrics-plain" className={cn('lyrics-scroll scroll-y absolute inset-0', variant === 'immersive' ? 'pl-1 pr-6' : 'px-5')}>
      <p className={cn('mb-5 mt-6 text-xs font-medium text-muted', variant === 'immersive' && 'text-fg/65')}>{t('lyrics.unsynced')}</p>
      {stanzas.map((s, i) => (
        <p key={i} className={cn('mb-6 whitespace-pre-line font-bold leading-snug text-fg/85', variant === 'immersive' ? 'text-[clamp(20px,1.9vw,30px)]' : 'text-lg')}>
          {s}
        </p>
      ))}
      <div aria-hidden className="h-16" />
    </div>
  )
}

function MissMessage({ data, busy, variant, onOpenSettings }: { data: LyricsResult; busy: boolean; variant: LyricsVariant; onOpenSettings: () => void }) {
  const retry = (): void => void loadLyrics(data.trackId, { refetch: true })
  switch (data.miss) {
    case 'offline':
      return <Message icon={<CloudOff />} title={t('lyrics.offline')} hint={t('lyrics.offlineHint')} action={{ label: t('lyrics.openSettings'), onClick: onOpenSettings, icon: <Settings2 className="h-4 w-4" /> }} variant={variant} />
    case 'error':
      return <Message icon={<AlertCircle />} title={t('lyrics.error')} hint={t('lyrics.errorHint')} action={{ label: t('lyrics.retry'), onClick: retry, busy }} variant={variant} />
    case 'unavailable':
      return <Message icon={<Mic2 />} title={t('lyrics.unavailable')} variant={variant} />
    default:
      return <Message icon={<Mic2 />} title={t('lyrics.notFound')} hint={t('lyrics.notFoundHint')} action={{ label: t('lyrics.searchAgain'), onClick: retry, busy }} variant={variant} />
  }
}

function Message({
  icon,
  title,
  hint,
  action,
  variant
}: {
  icon: ReactNode
  title: string
  hint?: string
  action?: { label: string; onClick: () => void; icon?: ReactNode; busy?: boolean }
  variant: LyricsVariant
}) {
  return (
    <div data-testid="lyrics-message" className="absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
      <div className={cn('mb-4 flex h-12 w-12 items-center justify-center rounded-full [&>svg]:h-6 [&>svg]:w-6', variant === 'immersive' ? 'bg-fg/10 text-fg/80' : 'bg-fg/[0.07] text-muted')}>{icon}</div>
      <div className={cn('font-bold', variant === 'immersive' ? 'text-xl' : 'text-base')}>{title}</div>
      {hint && <p className={cn('mt-1.5 max-w-[340px] text-sm', variant === 'immersive' ? 'text-fg/70' : 'text-muted')}>{hint}</p>}
      {action && (
        <Button className="mt-5" onClick={action.onClick} disabled={action.busy}>
          {action.busy ? <RotateCw className="h-4 w-4 animate-spin" /> : action.icon}
          {action.label}
        </Button>
      )}
    </div>
  )
}

function Skeleton({ variant }: { variant: LyricsVariant }) {
  const widths = [72, 88, 58, 80, 66, 90, 52]
  return (
    <div aria-busy="true" aria-label={t('lyrics.loading')} className={cn('absolute inset-0 flex flex-col justify-center gap-4 overflow-hidden', variant === 'immersive' ? 'pl-1 pr-6' : 'px-5')}>
      {widths.map((w, i) => (
        <div key={i} className={cn('skeleton rounded-lg', variant === 'immersive' ? 'h-8 opacity-60' : 'h-5')} style={{ width: `${w}%` }} />
      ))}
    </div>
  )
}

/* ───────── footer: source, timing, search again ───────── */

function Footer({ trackId, data, busy, variant }: { trackId: number; data: LyricsResult; busy: boolean; variant: LyricsVariant }) {
  const source =
    data.source === 'lrc_file' ? t('lyrics.sourceFile') : data.source === 'lrclib' ? t('lyrics.sourceLrclib') : data.source ? t('lyrics.sourceTags') : null
  return (
    <div className={cn('flex h-12 shrink-0 items-center gap-1 text-xs', variant === 'immersive' ? 'pr-6 text-fg/65' : 'px-3 pl-5 text-muted')}>
      <span data-testid="lyrics-source" className="min-w-0 flex-1 truncate">
        {source}
      </span>
      {data.synced && <OffsetControl trackId={trackId} ms={data.userOffsetMs} />}
      <IconButton label={t('lyrics.searchAgain')} size="sm" onClick={() => void loadLyrics(trackId, { refetch: true })} disabled={busy} data-testid="lyrics-refetch">
        <RotateCw className={cn('h-4 w-4', busy && 'animate-spin')} />
      </IconButton>
    </div>
  )
}

function OffsetControl({ trackId, ms }: { trackId: number; ms: number }) {
  const shown = `${ms > 0 ? '+' : ms < 0 ? '−' : '±'}${(Math.abs(ms) / 1000).toFixed(1)} s`
  return (
    <div role="group" aria-label={t('lyrics.offsetHint')} className="flex items-center">
      <IconButton label={t('lyrics.later')} size="sm" onClick={() => setLyricsOffset(trackId, ms - 100)} data-testid="lyrics-later">
        <Minus className="h-4 w-4" />
      </IconButton>
      <Tooltip label={ms ? t('lyrics.resetOffset') : t('lyrics.offsetHint')}>
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => ms && setLyricsOffset(trackId, 0)}
          data-testid="lyrics-offset"
          className={cn('no-drag min-w-[54px] rounded-full px-1.5 py-1 text-center tabular transition-colors', ms ? 'font-semibold text-fg hover:bg-fg/10' : 'cursor-default')}
        >
          {shown}
        </button>
      </Tooltip>
      <IconButton label={t('lyrics.earlier')} size="sm" onClick={() => setLyricsOffset(trackId, ms + 100)} data-testid="lyrics-earlier">
        <Plus className="h-4 w-4" />
      </IconButton>
    </div>
  )
}

/** While lyrics are on screen, look up the next song's in idle time so they are there when it starts. */
function PrefetchNext() {
  const queue = usePlayer((s) => s.queue)
  const nextId = useMemo(() => {
    const u = upcoming(queue, 1)
    return u.priority[0]?.trackId ?? u.context[0]?.trackId ?? u.autoplay[0]?.trackId ?? null
  }, [queue])
  useEffect(() => {
    if (nextId == null || useLyricsStore.getState().byTrack.has(nextId)) return
    const id = requestIdleCallback(() => void loadLyrics(nextId), { timeout: 5000 })
    return () => cancelIdleCallback(id)
  }, [nextId])
  return null
}
