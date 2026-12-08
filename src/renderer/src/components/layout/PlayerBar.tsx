import { ListMusic, Mic2, Pause, Play, Repeat, Shuffle, SkipBack, SkipForward, Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { t } from '@shared/i18n'
import { engine } from '../../audio/engine'
import { formatDuration } from '../../lib/format'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { Cover } from '../Cover'
import { IconButton, keepFocus, Slider } from '../common/controls'

/** Current position, refreshed every animation frame while playing. */
function usePosition(): number {
  const [pos, setPos] = useState(0)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const currentId = usePlayer((s) => s.currentId)
  useEffect(() => {
    setPos(engine.positionMs)
    if (!isPlaying) {
      const id = setInterval(() => setPos(engine.positionMs), 250)
      return () => clearInterval(id)
    }
    let raf = 0
    let last = 0
    const tick = (now: number): void => {
      if (now - last > 100) {
        last = now
        setPos(engine.positionMs)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [isPlaying, currentId])
  return pos
}

function NowPlaying() {
  const currentId = usePlayer((s) => s.currentId)
  const track = useLibrary((s) => (currentId != null ? s.trackById.get(currentId) : undefined))
  if (!track) {
    return (
      <div className="flex min-w-0 items-center gap-3">
        <div className="h-14 w-14 rounded-md bg-surface" />
        <div className="text-sm text-subtle">{t('player.nothingPlaying')}</div>
      </div>
    )
  }
  return (
    <motion.div key={track.id} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className="flex min-w-0 items-center gap-3">
      <Link to={track.albumId != null ? `/album/${track.albumId}` : '/'} aria-label={track.album ?? track.title} className="shrink-0">
        <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} className="h-14 w-14 shadow-card" rounded="md" kind="track" />
      </Link>
      <div className="min-w-0">
        <Link to={track.albumId != null ? `/album/${track.albumId}` : '/'} className="block truncate text-sm font-semibold text-fg hover:underline">
          {track.title}
        </Link>
        {track.artistIds[0] != null ? (
          <Link to={`/artist/${track.artistIds[0]}`} className="block truncate text-xs text-muted hover:text-fg hover:underline">
            {track.artist}
          </Link>
        ) : (
          <span className="block truncate text-xs text-muted">{track.artist || t('library.unknownArtist')}</span>
        )}
      </div>
    </motion.div>
  )
}

function Transport() {
  const isPlaying = usePlayer((s) => s.isPlaying)
  const hasTrack = usePlayer((s) => s.currentId != null || s.context != null)
  const durationMs = usePlayer((s) => s.durationMs)
  const { toggle, next, prev, seek } = usePlayer.getState()
  const pos = usePosition()
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? pos

  return (
    <div className="flex w-full max-w-[720px] flex-col items-center gap-1">
      <div className="flex items-center gap-4">
        <IconButton label={t('player.shuffle')} size="sm" disabled>
          <Shuffle className="h-[18px] w-[18px]" />
        </IconButton>
        <IconButton label={t('player.previous')} size="sm" disabled={!hasTrack} onClick={prev}>
          <SkipBack className="h-5 w-5" fill="currentColor" />
        </IconButton>
        <motion.button
          type="button"
          aria-label={isPlaying ? t('player.pause') : t('player.play')}
          onClick={toggle}
          onMouseDown={keepFocus}
          disabled={!hasTrack}
          whileTap={{ scale: 0.92 }}
          whileHover={{ scale: 1.05 }}
          className="no-drag flex h-9 w-9 items-center justify-center rounded-full bg-fg text-bg disabled:opacity-40"
        >
          {isPlaying ? (
            <Pause className="h-[18px] w-[18px]" fill="currentColor" strokeWidth={0} />
          ) : (
            <Play className="ml-0.5 h-[18px] w-[18px]" fill="currentColor" strokeWidth={0} />
          )}
        </motion.button>
        <IconButton label={t('player.next')} size="sm" disabled={!hasTrack} onClick={next}>
          <SkipForward className="h-5 w-5" fill="currentColor" />
        </IconButton>
        <IconButton label={t('player.repeat')} size="sm" disabled>
          <Repeat className="h-[18px] w-[18px]" />
        </IconButton>
      </div>
      <div className="flex w-full items-center gap-2 text-[11px] text-muted tabular">
        <span className="w-10 text-right">{formatDuration(shown)}</span>
        <Slider
          label={t('player.seek')}
          value={shown}
          max={durationMs}
          step={1000}
          className="flex-1"
          disabled={!durationMs}
          onChange={(v) => setDrag(v)}
          onCommit={(v) => {
            seek(v)
            setDrag(null)
          }}
        />
        <span className="w-10">{formatDuration(durationMs)}</span>
      </div>
    </div>
  )
}

function VolumeControl() {
  const volume = usePlayer((s) => s.volume)
  const muted = usePlayer((s) => s.muted)
  const { setVolume, toggleMute } = usePlayer.getState()
  const v = muted ? 0 : volume
  const Icon = v === 0 ? VolumeX : v < 0.34 ? Volume : v < 0.67 ? Volume1 : Volume2
  return (
    <div className="flex items-center gap-1">
      <IconButton label={muted ? t('player.unmute') : t('player.mute')} size="sm" onClick={toggleMute}>
        <Icon className="h-[18px] w-[18px]" />
      </IconButton>
      <Slider label={t('player.volume')} value={v * 100} max={100} step={1} onChange={(x) => setVolume(x / 100)} className="w-24" />
    </div>
  )
}

export function PlayerBar() {
  return (
    <footer className="grid h-[84px] shrink-0 grid-cols-[minmax(180px,1fr)_minmax(320px,2fr)_minmax(180px,1fr)] items-center gap-4 px-4" aria-label={t('player.nowPlaying')}>
      <NowPlaying />
      <div className="flex justify-center">
        <Transport />
      </div>
      <div className="flex items-center justify-end gap-1">
        <IconButton label={t('player.lyrics')} size="sm" disabled>
          <Mic2 className="h-[18px] w-[18px]" />
        </IconButton>
        <IconButton label={t('player.queue')} size="sm" disabled>
          <ListMusic className="h-[18px] w-[18px]" />
        </IconButton>
        <VolumeControl />
      </div>
    </footer>
  )
}
