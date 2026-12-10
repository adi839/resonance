import { ChevronDown, Mic2, Pause, Play, Repeat, Repeat1, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react'
import { ShuffleButton } from '../common/ShuffleButton'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { upcoming } from '@shared/core/queue'
import { t } from '@shared/i18n'
import type { AlbumRow, TrackRow } from '@shared/types'
import { usePosition } from '../../audio/usePosition'
import { formatDuration } from '../../lib/format'
import { cn, coverUrl } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { toggleNowPlayingLyrics, useNowPlayingLyricsShown } from '../../stores/lyrics'
import { usePlayer } from '../../stores/player'
import { useUi } from '../../stores/ui'
import { Cover } from '../Cover'
import { IconButton, keepFocus, Slider } from '../common/controls'
import { LikeButton } from '../common/LikeButton'
import { LyricsView } from '../lyrics/LyricsView'
import { useVisualizerAllowed, Visualizer } from './Visualizer'

const EASE = [0.22, 1, 0.36, 1] as const

/** Blurred cover + now-playing colour gradients; covers crossfade over 600 ms (D54). */
function Backdrop({ hash }: { hash: string | null | undefined }) {
  const src = coverUrl(hash, 64)
  // the slow drift follows the same rules as the visualizer (battery, reduced motion, setting)
  const moving = useVisualizerAllowed()
  return (
    <div aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden ${moving ? '' : 'np-still'}`}>
      <AnimatePresence initial={false}>
        {src && (
          <motion.img
            key={src}
            src={src}
            alt=""
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.55 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.6 }}
            className="np-drift absolute inset-0 h-full w-full object-cover blur-[64px] saturate-150"
          />
        )}
      </AnimatePresence>
      <div className="np-gradient absolute inset-0" />
      {/* scrim: keeps text at AA whatever the cover looks like */}
      <div className="absolute inset-0 bg-bg/45" />
    </div>
  )
}

function Controls({ compact = false, className }: { compact?: boolean; className?: string }) {
  const isPlaying = usePlayer((s) => s.isPlaying)
  const hasTrack = usePlayer((s) => s.currentId != null)
  const durationMs = usePlayer((s) => s.durationMs)
  const repeat = usePlayer((s) => s.queue.repeat)
  const volume = usePlayer((s) => s.volume)
  const muted = usePlayer((s) => s.muted)
  const { toggle, next, prev, seek, cycleRepeat, setVolume, toggleMute } = usePlayer.getState()
  const pos = usePosition()
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? pos
  const RepeatIcon = repeat === 'one' ? Repeat1 : Repeat
  const v = muted ? 0 : volume
  const VolIcon = v === 0 ? VolumeX : v < 0.5 ? Volume1 : Volume2

  return (
    <div className={cn('mt-8 w-full', className)}>
      <div className="flex w-full items-center gap-3 text-xs text-fg/75 tabular">
        <span className="w-11 text-right">{formatDuration(shown)}</span>
        <Slider
          label={t('player.seek')}
          value={shown}
          max={durationMs}
          step={1000}
          className="flex-1"
          disabled={!durationMs}
          onChange={(x) => setDrag(x)}
          onCommit={(x) => {
            seek(x)
            setDrag(null)
          }}
        />
        <span className="w-11">{formatDuration(durationMs)}</span>
      </div>
      <div className={cn('mt-4 flex items-center justify-center', compact ? 'gap-3' : 'gap-5')}>
        <ShuffleButton className="text-fg/75" iconClassName="h-5 w-5" />
        <IconButton label={t('player.previous')} size="lg" disabled={!hasTrack} onClick={prev} className="text-fg/90">
          <SkipBack className="h-6 w-6" fill="currentColor" />
        </IconButton>
        <motion.button
          type="button"
          aria-label={isPlaying ? t('player.pause') : t('player.play')}
          onClick={toggle}
          onMouseDown={keepFocus}
          disabled={!hasTrack}
          whileTap={{ scale: 0.92 }}
          whileHover={{ scale: 1.05 }}
          className="flex h-16 w-16 items-center justify-center rounded-full bg-fg text-bg shadow-card disabled:opacity-40"
        >
          {isPlaying ? <Pause className="h-7 w-7" fill="currentColor" strokeWidth={0} /> : <Play className="ml-1 h-7 w-7" fill="currentColor" strokeWidth={0} />}
        </motion.button>
        <IconButton label={t('player.next')} size="lg" disabled={!hasTrack} onClick={next} className="text-fg/90">
          <SkipForward className="h-6 w-6" fill="currentColor" />
        </IconButton>
        <IconButton
          label={repeat === 'off' ? t('player.repeatOff') : repeat === 'all' ? t('player.repeatAll') : t('player.repeatOne')}
          active={repeat !== 'off'}
          aria-pressed={repeat !== 'off'}
          onClick={cycleRepeat}
          className="text-fg/75"
        >
          <RepeatIcon className="h-5 w-5" />
        </IconButton>
      </div>
      <div className="mx-auto mt-5 flex max-w-[260px] items-center gap-2">
        <IconButton label={muted ? t('player.unmute') : t('player.mute')} size="sm" onClick={toggleMute} className="text-fg/75">
          <VolIcon className="h-[18px] w-[18px]" />
        </IconButton>
        <Slider label={t('player.volume')} value={v * 100} max={100} step={1} onChange={(x) => setVolume(x / 100)} className="flex-1" />
      </div>
    </div>
  )
}

function TrackTitle({ track, album, go, small = false }: { track: TrackRow; album: AlbumRow | undefined; go: (to: string) => void; small?: boolean }) {
  return (
    <motion.div key={track.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE }} className="w-full min-w-0">
      <div className="flex items-start gap-2 max-[899px]:justify-center">
        <h2 className={cn('line-clamp-2 min-w-0 font-black leading-[1.04] tracking-[-0.035em]', small ? 'text-[clamp(20px,2.3vw,34px)]' : 'text-[clamp(28px,4.2vw,56px)]')}>{track.title}</h2>
        <LikeButton trackId={track.id} size={small ? 'md' : 'lg'} className={small ? 'mt-0.5' : 'mt-1.5'} />
      </div>
      <div className={cn('truncate text-fg/85', small ? 'mt-1.5 text-base' : 'mt-3 text-lg')}>
        {track.artistIds[0] != null ? (
          <button type="button" className="hover:underline" onClick={() => go(`/artist/${track.artistIds[0]}`)}>
            {track.artist}
          </button>
        ) : (
          track.artist || t('library.unknownArtist')
        )}
      </div>
      {track.album && (
        <div className={cn('truncate text-fg/70', small ? 'mt-0.5 text-[13px]' : 'mt-1 text-sm')}>
          <button type="button" className="hover:underline" onClick={() => track.albumId != null && go(`/album/${track.albumId}`)}>
            {track.album}
          </button>
          {album?.year ? ` • ${album.year}` : ''}
        </div>
      )}
    </motion.div>
  )
}

function UpNext({ track }: { track: TrackRow }) {
  return (
    <motion.div
      key={track.id}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: EASE }}
      className="mt-10 flex items-center gap-3 rounded-xl bg-fg/[0.06] p-3 backdrop-blur-sm"
    >
      <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} className="h-11 w-11" rounded="sm" kind="track" />
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-fg/60">{t('nowPlaying.upNext')}</div>
        <div className="truncate text-sm font-semibold">{track.title}</div>
        <div className="truncate text-xs text-fg/70">{track.artist}</div>
      </div>
    </motion.div>
  )
}

/**
 * Full-screen Now Playing (F): big cover, title, transport, up next, visualizer, all over a backdrop
 * tinted by the cover. Keyboard shortcuts keep working; Esc or F closes it.
 */
export function NowPlayingView() {
  const navigate = useNavigate()
  const close = (): void => useUi.getState().setNowPlaying(false)
  const currentId = usePlayer((s) => s.currentId)
  const track = useLibrary((s) => (currentId != null ? s.trackById.get(currentId) : undefined))
  const album = useLibrary((s) => (track?.albumId != null ? s.albumById.get(track.albumId) : undefined))
  const ctx = usePlayer((s) => s.context)
  const queue = usePlayer((s) => s.queue)
  const nextId = useMemo(() => {
    const u = upcoming(queue, 1)
    return u.priority[0]?.trackId ?? u.context[0]?.trackId ?? u.autoplay[0]?.trackId ?? null
  }, [queue])
  const next = useLibrary((s) => (nextId != null ? s.trackById.get(nextId) : undefined))
  const rootRef = useRef<HTMLDivElement>(null)
  const showLyrics = useNowPlayingLyricsShown(track?.id ?? null)

  // focus moves into the view (the view itself, not a button, so Space still plays/pauses) and back on close
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    rootRef.current?.focus({ preventScroll: true })
    return () => prev?.focus?.({ preventScroll: true })
  }, [])

  const go = (to: string): void => {
    close()
    navigate(to)
  }

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={t('nowPlaying.title')}
      data-np
      ref={rootRef}
      tabIndex={-1}
      initial={{ opacity: 0, y: 28 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 28 }}
      transition={{ duration: 0.35, ease: EASE }}
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-bg text-fg outline-none"
    >
      <Backdrop hash={track?.coverHash} />
      {/* top strip: draggable like the title bar; right side left free for the window buttons */}
      <header className="drag relative z-10 flex h-11 shrink-0 items-center gap-3 pl-3 pr-[150px]">
        <IconButton label={t('nowPlaying.close')} onClick={close} className="text-fg/80">
          <ChevronDown className="h-6 w-6" />
        </IconButton>
        <div className="min-w-0 flex-1 text-center">
          {ctx && (
            <>
              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-fg/65">{t('nowPlaying.playingFrom')}</div>
              <div className="truncate text-[13px] font-semibold">{ctx.name}</div>
            </>
          )}
        </div>
        <IconButton
          label={showLyrics ? t('lyrics.hide') : t('lyrics.show')}
          active={showLyrics}
          aria-pressed={showLyrics}
          disabled={!track}
          onClick={toggleNowPlayingLyrics}
          data-testid="np-lyrics-toggle"
          className={showLyrics ? undefined : 'text-fg/80'}
        >
          <Mic2 className="h-5 w-5" />
        </IconButton>
      </header>

      {track && showLyrics ? (
        // lyrics beside a smaller cover; on narrow windows the lyrics take the cover's place
        <div data-testid="np-lyrics-layout" className="relative z-10 flex min-h-0 flex-1 gap-[4.5vw] px-[5vw] pb-[3vh] max-[899px]:flex-col max-[899px]:gap-3 max-[899px]:px-6">
          <div className="flex shrink-0 flex-col justify-center max-[899px]:flex-row max-[899px]:items-center max-[899px]:justify-start max-[899px]:gap-4 min-[900px]:w-[min(42vh,34vw,440px)]">
            <Cover
              hash={track.coverHash}
              size={640}
              seed={track.album ?? track.title}
              rounded="lg"
              kind="track"
              alt={track.album ?? track.title}
              className="aspect-square w-full shadow-[0_24px_70px_-22px_rgb(0_0_0/0.7)] max-[899px]:w-16 max-[899px]:rounded-md"
            />
            <div className="min-w-0 min-[900px]:mt-7">
              <TrackTitle track={track} album={album} go={go} small />
            </div>
            <Controls compact className="max-[899px]:hidden" />
          </div>
          <LyricsView trackId={track.id} title={track.title} variant="immersive" onOpenSettings={() => go('/settings')} className="min-h-0 min-w-0 max-w-[780px] flex-1" />
          <Controls compact className="mt-0 min-[900px]:hidden" />
        </div>
      ) : (
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-8 overflow-y-auto px-[6vw] pb-[8vh] min-[900px]:flex-row min-[900px]:gap-[6vw]">
        {track ? (
          <>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={track.coverHash ?? track.id}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 1.02 }}
                transition={{ duration: 0.45, ease: EASE }}
                className="shrink-0"
              >
                <Cover
                  hash={track.coverHash}
                  size={640}
                  seed={track.album ?? track.title}
                  rounded="lg"
                  kind="track"
                  alt={track.album ?? track.title}
                  className="aspect-square w-[min(46vh,80vw)] shadow-[0_30px_90px_-24px_rgb(0_0_0/0.75)] min-[900px]:w-[min(56vh,38vw,580px)]"
                />
              </motion.div>
            </AnimatePresence>
            <div className="flex w-full min-w-0 max-w-[560px] flex-col items-center text-center min-[900px]:items-start min-[900px]:text-left">
              <TrackTitle track={track} album={album} go={go} />
              <Controls />
              {next && next.id !== track.id && <UpNext track={next} />}
            </div>
          </>
        ) : (
          <div className="text-center">
            <div className="text-2xl font-bold">{t('player.nothingPlaying')}</div>
            <div className="mt-2 text-sm text-fg/70">{t('player.pickSomething')}</div>
          </div>
        )}
      </div>
      )}
      <Visualizer className={cn('pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-[20vh] w-full transition-opacity duration-500', showLyrics ? 'opacity-35' : 'opacity-80')} />
    </motion.div>
  )
}
