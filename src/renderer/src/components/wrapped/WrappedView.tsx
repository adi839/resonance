import { ChevronLeft, ChevronRight, Download, Pause, Play, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getLocale, t } from '@shared/i18n'
import type { AlbumRow, ArtistRow, GenreRow, TopEntry, TrackRow, WrappedData } from '@shared/types'
import { formatLongDuration } from '../../lib/format'
import { genreColor } from '../../lib/genreColor'
import { formatDay, formatHour, formatNumber, minutesOf } from '../../lib/stats'
import { cn } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { toast } from '../../stores/toast'
import { useUi, type WrappedTarget } from '../../stores/ui'
import { Cover } from '../Cover'
import { IconButton } from '../common/controls'

/**
 * Wrapped (brief §D): an animated story recap of a year or month, full-screen cards with big numbers and
 * cover collages, each exportable as an image. Cards advance on their own (7 s), pause with Space or the
 * button, and move with ←/→ or a click on the left / right of the card. With reduced motion there is no
 * auto-advance and no count-up. Export captures the card's rectangle from the window (main: capturePage).
 */

const CARD_MS = 7000
const EASE = [0.22, 1, 0.36, 1] as const
const FALLBACK = '#7c3aed'

interface Lib {
  trackById: Map<number, TrackRow>
  albumById: Map<number, AlbumRow>
  artistById: Map<number, ArtistRow>
  genreById: Map<number, GenreRow>
}

interface CardSpec {
  key: string
  label: string
  color: string
  body: ReactNode
}

function periodName(year: number, month: number | null): string {
  return month ? new Date(year, month - 1, 1).toLocaleDateString(getLocale(), { month: 'long', year: 'numeric' }) : String(year)
}

function previousName(year: number, month: number | null): string {
  if (!month) return String(year - 1)
  return month === 1 ? periodName(year - 1, 12) : periodName(year, month - 1)
}

/** Card background: the colour as a glow over a deep shade of itself; white text stays readable on it. */
function background(c: string): string {
  return [
    `radial-gradient(110% 70% at 0% 0%, color-mix(in oklab, ${c} 70%, black 30%) 0%, transparent 70%)`,
    `radial-gradient(90% 60% at 100% 100%, color-mix(in oklab, ${c} 45%, black 55%) 0%, transparent 70%)`,
    `linear-gradient(165deg, color-mix(in oklab, ${c} 42%, #07070b), color-mix(in oklab, ${c} 14%, #050507))`
  ].join(',')
}

function paletteColor(album: AlbumRow | undefined): string | null {
  const p = album?.palette
  return p?.vibrant ?? p?.dominant ?? p?.muted ?? null
}

/** Count from 0 to `value` once the card is shown (instant with reduced motion or while exporting). */
function CountUp({ value, instant }: { value: number; instant: boolean }) {
  const [v, setV] = useState(instant ? value : 0)
  useEffect(() => {
    if (instant) {
      setV(value)
      return
    }
    let raf = 0
    const t0 = performance.now()
    const dur = 1400
    const step = (now: number): void => {
      const k = Math.min(1, (now - t0) / dur)
      setV(Math.round(value * (1 - Math.pow(1 - k, 3))))
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value, instant])
  return <>{formatNumber(v)}</>
}

interface Art {
  hash: string | null
  seed: string
}

/** 3×3 cover grid; without real covers the placeholder gradients (seeded by title) still make a collage. */
function Collage({ art, className }: { art: Art[]; className?: string }) {
  const cells = art.slice(0, 9)
  while (cells.length < 9 && art.length) cells.push(art[cells.length % art.length])
  return (
    <div className={cn('grid grid-cols-3 gap-[2cqw]', className)} aria-hidden>
      {cells.map((a, i) => (
        <Cover key={i} hash={a.hash} size={256} seed={a.seed} className="aspect-square w-full shadow-card" rounded="md" />
      ))}
    </div>
  )
}

const Kicker = ({ children }: { children: ReactNode }) => <div className="text-[4cqw] font-bold uppercase tracking-[0.16em] text-white/75">{children}</div>

/** Children rise in one after another. */
function Stagger({ children, still }: { children: ReactNode[]; still: boolean }) {
  return (
    <>
      {children.map((c, i) => (
        <motion.div
          key={i}
          initial={still ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.12 + i * 0.14, ease: EASE }}
        >
          {c}
        </motion.div>
      ))}
    </>
  )
}

function RankList({ items, still }: { items: { key: number; art: ReactNode; title: string; sub?: string | null }[]; still: boolean }) {
  return (
    <ol className="flex flex-col gap-[3cqw]">
      {items.map((it, i) => (
        <motion.li
          key={it.key}
          initial={still ? false : { opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.5, delay: 0.25 + i * 0.1, ease: EASE }}
          className="flex items-center gap-[3.5cqw]"
        >
          <span className="w-[6cqw] text-right text-[5cqw] font-black tabular-nums text-white/70">{i + 1}</span>
          <div className="w-[13cqw] shrink-0">{it.art}</div>
          <div className="min-w-0">
            <div className="truncate text-[4.6cqw] font-bold text-white">{it.title}</div>
            {it.sub && <div className="truncate text-[3.6cqw] text-white/70">{it.sub}</div>}
          </div>
        </motion.li>
      ))}
    </ol>
  )
}

function buildCards(d: WrappedData, lib: Lib, still: boolean): CardSpec[] {
  const period = periodName(d.year, d.month)
  const topAlbum = lib.albumById.get(d.topAlbums[0]?.id ?? -1)
  const theme = paletteColor(topAlbum) ?? FALLBACK
  const albumArt: Art[] = d.topAlbums
    .map((e) => lib.albumById.get(e.id))
    .filter((al): al is AlbumRow => !!al)
    .map((al) => ({ hash: al.coverHash, seed: al.title }))
  const tracks = d.topTracks.map((e) => ({ e, tr: lib.trackById.get(e.id) })).filter((x): x is { e: TopEntry; tr: TrackRow } => !!x.tr)
  const artists = d.topArtists.map((e) => ({ e, a: lib.artistById.get(e.id) })).filter((x): x is { e: TopEntry; a: ArtistRow } => !!x.a)
  const genres = d.topGenres.map((e) => ({ e, g: lib.genreById.get(e.id) })).filter((x): x is { e: TopEntry; g: GenreRow } => !!x.g)
  const minutes = minutesOf(d.totalMs)
  const cards: CardSpec[] = []

  cards.push({
    key: 'intro',
    label: t('wrapped.introTitle', { period }),
    color: theme,
    body: (
      <div className="flex h-full flex-col justify-between p-[8cqw]">
        <Kicker>{t('wrapped.introKicker')}</Kicker>
        {albumArt.length > 0 && (
          <motion.div initial={still ? false : { opacity: 0, scale: 0.9, rotate: -10 }} animate={{ opacity: 1, scale: 1, rotate: -6 }} transition={{ duration: 0.9, ease: EASE }}>
            <Collage art={albumArt} className="mx-auto w-[78%]" />
          </motion.div>
        )}
        <div>
          <Stagger still={still}>
            {[
              <h2 key="h" className="text-[13cqw] font-black leading-[0.95] tracking-[-0.04em] text-white">{t('wrapped.introTitle', { period })}</h2>,
              <p key="p" className="mt-[2cqw] text-[4.4cqw] text-white/80">{t('wrapped.introBody')}</p>
            ]}
          </Stagger>
        </div>
      </div>
    )
  })

  let vs: string | null = null
  if (d.previousMs && d.previousMs > 0) {
    const pct = Math.round(((d.totalMs - d.previousMs) / d.previousMs) * 100)
    if (pct !== 0) vs = t(pct > 0 ? 'wrapped.vsMore' : 'wrapped.vsLess', { pct: Math.abs(pct), period: previousName(d.year, d.month) })
  }
  const days = Math.floor(minutes / 1440)
  const hours = Math.round(minutes / 60)
  cards.push({
    key: 'minutes',
    label: `${t('wrapped.minutesKicker')} ${formatNumber(minutes)} ${t('wrapped.minutesUnit')}`,
    color: '#0d9488',
    body: (
      <div className="flex h-full flex-col justify-center p-[8cqw]">
        <Stagger still={still}>
          {[
            <Kicker key="k">{t('wrapped.minutesKicker')}</Kicker>,
            <div key="n" className="mt-[3cqw] text-[22cqw] font-black leading-none tracking-[-0.05em] text-white" data-testid="wrapped-minutes">
              <CountUp value={minutes} instant={still} />
            </div>,
            <div key="u" className="text-[7cqw] font-bold text-white">{t('wrapped.minutesUnit')}</div>,
            <p key="d" className="mt-[6cqw] text-[4.6cqw] text-white/85">
              {days >= 1 ? t('wrapped.minutesDays', { count: days }) : t('wrapped.minutesHours', { count: Math.max(1, hours) })}
            </p>,
            vs ? <p key="v" className="mt-[2cqw] text-[4cqw] font-semibold text-white/70">{vs}</p> : <span key="v" />
          ]}
        </Stagger>
      </div>
    )
  })

  if (genres.length) {
    const top = genres[0].g
    cards.push({
      key: 'genre',
      label: `${t('wrapped.genreKicker')}: ${top.name}`,
      color: genreColor(top.name),
      body: (
        <div className="flex h-full flex-col justify-center p-[8cqw]">
          <Stagger still={still}>
            {[
              <Kicker key="k">{t('wrapped.genreKicker')}</Kicker>,
              <div key="g" className="mt-[3cqw] break-words text-[15cqw] font-black leading-[0.95] tracking-[-0.04em] text-white">{top.name}</div>,
              genres.length > 1 ? (
                <div key="a" className="mt-[10cqw]">
                  <div className="text-[3.6cqw] font-bold uppercase tracking-[0.14em] text-white/65">{t('wrapped.genreAlso')}</div>
                  <ul className="mt-[2.5cqw] flex flex-col gap-[1.5cqw] text-[5.4cqw] font-bold text-white/90">
                    {genres.slice(1, 5).map(({ g }, i) => (
                      <li key={g.id}>
                        <span className="mr-[2cqw] text-white/55">{i + 2}</span>
                        {g.name}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <span key="a" />
              )
            ]}
          </Stagger>
        </div>
      )
    })
  }

  if (artists.length) {
    const { e, a } = artists[0]
    const share = d.totalMs > 0 ? Math.round((e.ms / d.totalMs) * 100) : 0
    const albumOfArtist = d.topAlbums.map((x) => lib.albumById.get(x.id)).find((al) => al?.artistId === a.id)
    cards.push({
      key: 'artist',
      label: `${t('wrapped.artistKicker')}: ${a.name}`,
      color: paletteColor(albumOfArtist) ?? '#db2777',
      body: (
        <div className="flex h-full flex-col justify-center p-[8cqw]">
          <Kicker>{t('wrapped.artistKicker')}</Kicker>
          <motion.div
            initial={still ? false : { opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.8, ease: EASE }}
            className="my-[7cqw] w-[62%] self-center"
          >
            <Cover hash={a.coverHash ?? albumOfArtist?.coverHash} size={640} seed={a.name} kind="artist" rounded="full" className="aspect-square w-full shadow-[0_30px_80px_-20px_rgb(0_0_0/0.7)]" />
          </motion.div>
          <Stagger still={still}>
            {[
              <div key="n" className="text-[11cqw] font-black leading-[0.95] tracking-[-0.04em] text-white">{a.name}</div>,
              <p key="p" className="mt-[2.5cqw] text-[4.4cqw] text-white/85">
                {t('stats.playCount', { count: e.plays })} · {formatLongDuration(e.ms)}
              </p>,
              share > 0 ? <p key="s" className="mt-[1cqw] text-[4cqw] font-semibold text-white/70">{t('wrapped.artistShare', { pct: share })}</p> : <span key="s" />
            ]}
          </Stagger>
        </div>
      )
    })
  }

  if (artists.length > 1) {
    cards.push({
      key: 'artists',
      label: t('wrapped.topArtists'),
      color: '#2563eb',
      body: (
        <div className="flex h-full flex-col justify-center gap-[7cqw] p-[8cqw]">
          <h2 className="text-[9cqw] font-black leading-none tracking-[-0.03em] text-white">{t('wrapped.topArtists')}</h2>
          <RankList
            still={still}
            items={artists.slice(0, 5).map(({ e, a }) => ({
              key: a.id,
              art: <Cover hash={a.coverHash} size={256} seed={a.name} kind="artist" rounded="full" className="aspect-square w-full" />,
              title: a.name,
              sub: t('stats.playCount', { count: e.plays })
            }))}
          />
        </div>
      )
    })
  }

  if (tracks.length) {
    const { e, tr } = tracks[0]
    const al = tr.albumId != null ? lib.albumById.get(tr.albumId) : undefined
    cards.push({
      key: 'song',
      label: `${t('wrapped.songKicker')}: ${tr.title}`,
      color: paletteColor(al) ?? '#ea580c',
      body: (
        <div className="flex h-full flex-col justify-center p-[8cqw]">
          <Kicker>{t('wrapped.songKicker')}</Kicker>
          <motion.div
            initial={still ? false : { opacity: 0, y: 24, rotate: 3 }}
            animate={{ opacity: 1, y: 0, rotate: 0 }}
            transition={{ duration: 0.8, ease: EASE }}
            className="my-[7cqw] w-[70%] self-center"
          >
            <Cover hash={tr.coverHash} size={640} seed={tr.album ?? tr.title} rounded="lg" className="aspect-square w-full shadow-[0_30px_80px_-20px_rgb(0_0_0/0.7)]" />
          </motion.div>
          <Stagger still={still}>
            {[
              <div key="t" className="text-[9.5cqw] font-black leading-[0.98] tracking-[-0.035em] text-white">{tr.title}</div>,
              <div key="a" className="mt-[1.5cqw] text-[4.8cqw] font-semibold text-white/80">{tr.artist}</div>,
              <p key="p" className="mt-[4cqw] text-[4.4cqw] text-white/85">{t('wrapped.songPlays', { count: e.plays })}</p>
            ]}
          </Stagger>
        </div>
      )
    })
  }

  if (tracks.length > 1) {
    cards.push({
      key: 'songs',
      label: t('wrapped.topSongs'),
      color: '#c2410c',
      body: (
        <div className="flex h-full flex-col justify-center gap-[7cqw] p-[8cqw]">
          <h2 className="text-[9cqw] font-black leading-none tracking-[-0.03em] text-white">{t('wrapped.topSongs')}</h2>
          <RankList
            still={still}
            items={tracks.slice(0, 5).map(({ tr }) => ({
              key: tr.id,
              art: <Cover hash={tr.coverHash} size={256} seed={tr.album ?? tr.title} rounded="sm" className="aspect-square w-full" />,
              title: tr.title,
              sub: tr.artist
            }))}
          />
        </div>
      )
    })
  }

  // listening clock
  const peakHour = d.hours.indexOf(Math.max(...d.hours))
  if (d.totalMs > 0) {
    const part = (h: number) => (h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 22 ? 'evening' : 'night')
    const totals = { morning: 0, afternoon: 0, evening: 0, night: 0 }
    d.hours.forEach((ms, h) => (totals[part(h)] += ms))
    const persona = (Object.keys(totals) as (keyof typeof totals)[]).reduce((a, b) => (totals[b] > totals[a] ? b : a))
    const maxH = Math.max(1, ...d.hours)
    cards.push({
      key: 'clock',
      label: t(`wrapped.${persona}`),
      color: persona === 'night' ? '#4338ca' : persona === 'morning' ? '#d97706' : persona === 'afternoon' ? '#0891b2' : '#9333ea',
      body: (
        <div className="flex h-full flex-col justify-center p-[8cqw]">
          <Stagger still={still}>
            {[
              <Kicker key="k">{t('wrapped.clockKicker')}</Kicker>,
              <h2 key="h" className="mt-[3cqw] text-[11cqw] font-black leading-[0.98] tracking-[-0.04em] text-white">{t(`wrapped.${persona}`)}</h2>,
              <div key="c" className="mt-[9cqw]" aria-hidden>
                <div className="flex h-[30cqw] items-end gap-[0.8cqw]">
                  {d.hours.map((ms, h) => (
                    <motion.div
                      key={h}
                      initial={still ? false : { scaleY: 0 }}
                      animate={{ scaleY: 1 }}
                      transition={{ duration: 0.6, delay: 0.4 + h * 0.025, ease: EASE }}
                      className={cn('flex-1 origin-bottom rounded-t-[1cqw]', h === peakHour ? 'bg-white' : 'bg-white/35')}
                      style={{ height: `${Math.max(2, (ms / maxH) * 100)}%` }}
                    />
                  ))}
                </div>
                <div className="mt-[1.5cqw] flex justify-between text-[3cqw] text-white/60">
                  {[0, 6, 12, 18].map((h) => (
                    <span key={h}>{formatHour(h)}</span>
                  ))}
                  <span />
                </div>
              </div>,
              <p key="p" className="mt-[6cqw] text-[4.6cqw] font-semibold text-white">{t('wrapped.peakHour', { hour: formatHour(peakHour) })}</p>,
              d.busiestDay ? (
                <p key="b" className="mt-[1.5cqw] text-[4.2cqw] text-white/80">
                  {t('wrapped.busiest', { date: formatDay(d.busiestDay.date, { month: 'long', day: 'numeric' }), minutes: minutesOf(d.busiestDay.ms) })}
                </p>
              ) : (
                <span key="b" />
              )
            ]}
          </Stagger>
        </div>
      )
    })
  }

  if (d.newArtists > 0 || d.newTracks > 0 || d.longestStreak > 1) {
    cards.push({
      key: 'discoveries',
      label: t('wrapped.discoveriesKicker'),
      color: '#059669',
      body: (
        <div className="flex h-full flex-col justify-center gap-[6cqw] p-[8cqw]">
          <Kicker>{t('wrapped.discoveriesKicker')}</Kicker>
          {[
            { n: d.newArtists, label: t('wrapped.newArtists', { count: d.newArtists }) },
            { n: d.newTracks, label: t('wrapped.newSongs', { count: d.newTracks }) }
          ].map((x, i) => (
            <motion.div key={i} initial={still ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.2 + i * 0.2, ease: EASE }}>
              <div className="text-[19cqw] font-black leading-none tracking-[-0.05em] text-white">
                <CountUp value={x.n} instant={still} />
              </div>
              <div className="text-[6cqw] font-bold text-white/90">{x.label}</div>
            </motion.div>
          ))}
          <Stagger still={still}>
            {[
              d.longestStreak > 1 ? <p key="s" className="text-[4.4cqw] text-white/85">{t('wrapped.streak', { count: d.longestStreak })}</p> : <span key="s" />,
              d.topMonth ? (
                <p key="m" className="mt-[1cqw] text-[4.4cqw] text-white/85">
                  {t('wrapped.topMonth', { month: new Date(d.year, d.topMonth.month - 1, 1).toLocaleDateString(getLocale(), { month: 'long' }) })}
                </p>
              ) : (
                <span key="m" />
              )
            ]}
          </Stagger>
        </div>
      )
    })
  }

  // the shareable summary
  cards.push({
    key: 'summary',
    label: t('wrapped.summaryTitle', { period }),
    color: theme,
    body: (
      <div className="flex h-full flex-col p-[7cqw]">
        {albumArt.length > 0 && <Collage art={albumArt} className="mx-auto mb-[5cqw] w-[56%] -rotate-3" />}
        <h2 className="text-[8cqw] font-black leading-none tracking-[-0.03em] text-white">{t('wrapped.summaryTitle', { period })}</h2>
        <div className="mt-[5cqw] grid grid-cols-2 gap-x-[5cqw] gap-y-[4cqw]">
          <div className="min-w-0">
            <div className="text-[3.2cqw] font-bold uppercase tracking-[0.12em] text-white/65">{t('wrapped.topArtistsShort')}</div>
            <ol className="mt-[1.5cqw] space-y-[0.8cqw] text-[3.9cqw] font-semibold text-white">
              {artists.slice(0, 5).map(({ a }, i) => (
                <li key={a.id} className="truncate">
                  <span className="mr-[1.5cqw] text-white/55">{i + 1}</span>
                  {a.name}
                </li>
              ))}
            </ol>
          </div>
          <div className="min-w-0">
            <div className="text-[3.2cqw] font-bold uppercase tracking-[0.12em] text-white/65">{t('wrapped.topSongsShort')}</div>
            <ol className="mt-[1.5cqw] space-y-[0.8cqw] text-[3.9cqw] font-semibold text-white">
              {tracks.slice(0, 5).map(({ tr }, i) => (
                <li key={tr.id} className="truncate">
                  <span className="mr-[1.5cqw] text-white/55">{i + 1}</span>
                  {tr.title}
                </li>
              ))}
            </ol>
          </div>
          <div>
            <div className="text-[3.2cqw] font-bold uppercase tracking-[0.12em] text-white/65">{t('wrapped.minutesShort')}</div>
            <div className="text-[8cqw] font-black leading-tight text-white">{formatNumber(minutes)}</div>
          </div>
          {genres[0] && (
            <div className="min-w-0">
              <div className="text-[3.2cqw] font-bold uppercase tracking-[0.12em] text-white/65">{t('wrapped.topGenreShort')}</div>
              <div className="truncate text-[6cqw] font-black leading-tight text-white">{genres[0].g.name}</div>
            </div>
          )}
        </div>
        <div className="mt-auto flex items-center gap-[2cqw] pt-[4cqw] text-[3.4cqw] font-bold tracking-wide text-white/70">
          <span className="h-[3cqw] w-[3cqw] rounded-full bg-white/80" />
          Resonance
        </div>
      </div>
    )
  })

  return cards
}

export function WrappedView({ target }: { target: WrappedTarget }) {
  const close = useCallback(() => useUi.getState().setWrapped(null), [])
  const [data, setData] = useState<WrappedData | null>(null)
  const [failed, setFailed] = useState(false)
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [exporting, setExporting] = useState(false)
  const reduced = !!useReducedMotion()
  const rootRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const trackById = useLibrary((s) => s.trackById)
  const albumById = useLibrary((s) => s.albumById)
  const artistById = useLibrary((s) => s.artistById)
  const genreById = useLibrary((s) => s.genreById)
  const period = periodName(target.year, target.month)

  useEffect(() => {
    let alive = true
    window.resonance.stats
      .wrapped({ year: target.year, month: target.month })
      .then((d) => alive && setData(d))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [target.year, target.month])

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    rootRef.current?.focus({ preventScroll: true })
    return () => prev?.focus?.({ preventScroll: true })
  }, [])

  const still = reduced
  const cards = useMemo(
    () => (data && data.plays > 0 ? buildCards(data, { trackById, albumById, artistById, genreById }, reduced) : []),
    [data, trackById, albumById, artistById, genreById, reduced]
  )
  const n = cards.length
  const card = cards[Math.min(index, Math.max(0, n - 1))]
  const auto = !reduced && !paused && !exporting && index < n - 1

  const go = useCallback((d: number) => setIndex((i) => Math.max(0, Math.min(n - 1, i + d))), [n])
  const shownAt = useRef(0)
  useEffect(() => {
    shownAt.current = performance.now()
  }, [index, n])

  const exportCard = async (): Promise<void> => {
    const el = cardRef.current
    if (!el || !card) return
    setExporting(true)
    try {
      // capture the card as it ends up: wait for its entrance animations and count-ups (~1.6 s) to finish
      const wait = reduced ? 50 : Math.max(50, 1800 - (performance.now() - shownAt.current))
      await new Promise((r) => setTimeout(r, wait))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const r = el.getBoundingClientRect()
      const path = await window.resonance.stats.exportImage({ x: r.left, y: r.top, width: r.width, height: r.height }, `Resonance Wrapped ${period} · ${card.key}`)
      if (path) toast(t('wrapped.saved'))
    } catch (e) {
      console.warn('[wrapped] export failed', e)
      toast(t('wrapped.exportFailed'))
    } finally {
      setExporting(false)
    }
  }

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={t('wrapped.introTitle', { period })}
      ref={rootRef}
      tabIndex={-1}
      data-wrapped
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
        else if (e.key === 'ArrowRight') go(1)
        else if (e.key === 'ArrowLeft') go(-1)
        else if (e.key === ' ' && (e.target as HTMLElement) === rootRef.current) setPaused((p) => !p)
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
      className="fixed inset-0 z-[55] flex flex-col items-center overflow-hidden bg-[#050507] text-white outline-none"
    >
      {/* the current card's colour, blurred, behind everything */}
      {card && <div aria-hidden className="pointer-events-none absolute inset-0 opacity-60 blur-3xl transition-[background] duration-700" style={{ background: background(card.color) }} />}

      <header className="drag relative z-10 flex h-11 w-full shrink-0 items-center gap-1 pl-3 pr-[150px]">
        <IconButton label={t('wrapped.close')} onClick={close} className="text-white/85 hover:text-white">
          <X className="h-5 w-5" />
        </IconButton>
        {n > 0 && !reduced && (
          <IconButton label={paused ? t('wrapped.play') : t('wrapped.pause')} onClick={() => setPaused((p) => !p)} className="text-white/85 hover:text-white">
            {paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
          </IconButton>
        )}
        {n > 0 && (
          <IconButton label={t('wrapped.export')} onClick={() => void exportCard()} className="text-white/85 hover:text-white" data-testid="wrapped-export">
            <Download className="h-5 w-5" />
          </IconButton>
        )}
      </header>

      <div className="relative z-10 flex min-h-0 w-full flex-1 items-center justify-center gap-6 pb-8">
        {n > 1 && (
          <IconButton label={t('wrapped.prev')} onClick={() => go(-1)} disabled={index === 0} className="h-11 w-11 bg-white/10 text-white hover:bg-white/20 disabled:opacity-30">
            <ChevronLeft className="h-6 w-6" />
          </IconButton>
        )}

        <div className="flex h-full max-h-[780px] flex-col items-center gap-3">
          {/* progress */}
          {n > 0 && (
            <div className="flex w-full gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={n} aria-valuenow={index + 1} aria-label={t('wrapped.progress', { n: index + 1, total: n })}>
              {cards.map((c, i) => (
                <div key={c.key} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                  {i < index || (i === index && !auto) ? (
                    <div className="h-full w-full bg-white" />
                  ) : i === index ? (
                    <div
                      key={`${index}-${c.key}`}
                      className="wrapped-progress h-full bg-white"
                      style={{ animationDuration: `${CARD_MS}ms`, animationPlayState: auto ? 'running' : 'paused' }}
                      onAnimationEnd={() => go(1)}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}

          <div
            ref={cardRef}
            className="relative aspect-[9/16] h-full min-h-0 overflow-hidden rounded-[22px] bg-[#0b0b10] shadow-[0_40px_120px_-30px_rgb(0_0_0/0.8)] [container-type:inline-size]"
            data-testid="wrapped-card"
            data-card={card?.key}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              go(e.clientX - r.left < r.width * 0.3 ? -1 : 1)
            }}
          >
            {!data && !failed && <div className="flex h-full items-center justify-center p-[8cqw] text-center text-[4.4cqw] text-white/70">{t('wrapped.loading')}</div>}
            {(failed || (data && n === 0)) && (
              <div className="flex h-full items-center justify-center p-[10cqw] text-center text-[5cqw] font-semibold text-white/85">{t('wrapped.empty', { period })}</div>
            )}
            <AnimatePresence initial={false} mode="popLayout">
              {card && (
                <motion.div
                  key={card.key}
                  className="absolute inset-0"
                  style={{ background: background(card.color) }}
                  initial={still ? false : { opacity: 0, scale: 1.04 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={still ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.45, ease: EASE }}
                  aria-live="polite"
                  aria-label={card.label}
                >
                  {card.body}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {n > 1 && (
          <IconButton label={t('wrapped.next')} onClick={() => go(1)} disabled={index >= n - 1} className="h-11 w-11 bg-white/10 text-white hover:bg-white/20 disabled:opacity-30">
            <ChevronRight className="h-6 w-6" />
          </IconButton>
        )}
      </div>
    </motion.div>
  )
}
