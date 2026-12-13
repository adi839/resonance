import { Globe, ListMusic, Maximize2, Mic2, Pause, PictureInPicture2, Play, Repeat, Repeat1, SkipBack, SkipForward, Sparkles, Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { ShuffleButton } from '../common/ShuffleButton'
import { motion } from 'motion/react'
import { useState } from 'react'
import { Link } from 'react-router'
import { t } from '@shared/i18n'
import { usePosition } from '../../audio/usePosition'
import { formatDuration } from '../../lib/format'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { useSettings } from '../../stores/settings'
import { useUi } from '../../stores/ui'
import { Cover } from '../Cover'
import { LikeButton } from '../common/LikeButton'
import { IconButton, keepFocus, Slider } from '../common/controls'
import { toggleLyricsPanel, toggleQueuePanel } from './RightPanel'
import { toggleListenPanel, useListen, useListenOn, useListenPanelOpen } from '../../stores/listenOnline'
import { cn } from '../../lib/util'

function NowPlaying() {
  const currentId = usePlayer((s) => s.currentId)
  const smartPick = usePlayer((s) => s.queue.current?.origin === 'smart')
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
      <button
        type="button"
        aria-label={t('nowPlaying.open')}
        onClick={() => useUi.getState().setNowPlaying(true)}
        className="group relative shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Cover hash={track.coverHash} size={64} seed={track.album ?? track.title} className="h-14 w-14 shadow-card" rounded="md" kind="track" />
        <span aria-hidden className="absolute inset-0 flex items-center justify-center rounded-md bg-black/45 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <Maximize2 className="h-5 w-5 text-white" />
        </span>
      </button>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          <Link to={track.albumId != null ? `/album/${track.albumId}` : '/'} className="block truncate text-sm font-semibold text-fg hover:underline">
            {track.title}
          </Link>
          {smartPick && (
            <span title={t('queue.smartPick')} data-testid="smart-pick-badge" className="shrink-0 text-accent">
              <Sparkles className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.5} />
            </span>
          )}
        </div>
        {track.artistIds[0] != null ? (
          <Link to={`/artist/${track.artistIds[0]}`} className="block truncate text-xs text-muted hover:text-fg hover:underline">
            {track.artist}
          </Link>
        ) : (
          <span className="block truncate text-xs text-muted">{track.artist || t('library.unknownArtist')}</span>
        )}
      </div>
      <LikeButton trackId={track.id} className="ml-1" />
    </motion.div>
  )
}

function Transport() {
  const isPlaying = usePlayer((s) => s.isPlaying)
  const hasTrack = usePlayer((s) => s.currentId != null)
  const durationMs = usePlayer((s) => s.durationMs)
  const repeat = usePlayer((s) => s.queue.repeat)
  const { toggle, next, prev, seek, cycleRepeat } = usePlayer.getState()
  const RepeatIcon = repeat === 'one' ? Repeat1 : Repeat
  const pos = usePosition()
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? pos

  return (
    <div className="flex w-full max-w-[720px] flex-col items-center gap-1">
      <div className="flex items-center gap-4">
        <ShuffleButton size="sm" iconClassName="h-[18px] w-[18px]" dot />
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
        <IconButton
          label={repeat === 'off' ? t('player.repeatOff') : repeat === 'all' ? t('player.repeatAll') : t('player.repeatOne')}
          size="sm"
          active={repeat !== 'off'}
          aria-pressed={repeat !== 'off'}
          onClick={cycleRepeat}
          className="relative"
        >
          <RepeatIcon className="h-[18px] w-[18px]" />
          {repeat !== 'off' && <ActiveDot />}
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

const ActiveDot = () => <span className="absolute bottom-0.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent" aria-hidden />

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

/** Listen online (D196): opens the panel; tinted while its music plays with the panel closed. */
function ListenToggle() {
  const on = useListenOn()
  const open = useListenPanelOpen()
  const playing = useListen((s) => s.playing)
  if (!on) return null
  return (
    <IconButton
      label={open ? t('listen.hidePanel') : t('listen.showPanel')}
      size="sm"
      active={open}
      aria-pressed={open}
      onClick={toggleListenPanel}
      className={cn('relative', playing && !open && 'text-accent')}
      data-testid="listen-toggle"
    >
      <Globe className="h-[18px] w-[18px]" />
      {open && <ActiveDot />}
    </IconButton>
  )
}

export function PlayerBar() {
  const queueOpen = useSettings((s) => s.settings?.ui.rightPanel === 'queue')
  const lyricsOpen = useSettings((s) => s.settings?.ui.rightPanel === 'lyrics')
  return (
    <footer className="np-bar grid h-[84px] shrink-0 grid-cols-[minmax(180px,1fr)_minmax(320px,2fr)_minmax(180px,1fr)] items-center gap-4 px-4" aria-label={t('player.nowPlaying')}>
      <NowPlaying />
      <div className="flex justify-center">
        <Transport />
      </div>
      <div className="flex items-center justify-end gap-1">
        <ListenToggle />
        <IconButton label={lyricsOpen ? t('player.hideLyrics') : t('player.showLyrics')} size="sm" active={lyricsOpen} aria-pressed={lyricsOpen} onClick={toggleLyricsPanel} className="relative" data-testid="lyrics-toggle">
          <Mic2 className="h-[18px] w-[18px]" />
          {lyricsOpen && <ActiveDot />}
        </IconButton>
        <IconButton label={queueOpen ? t('player.hideQueue') : t('player.showQueue')} size="sm" active={queueOpen} aria-pressed={queueOpen} onClick={toggleQueuePanel} className="relative">
          <ListMusic className="h-[18px] w-[18px]" />
          {queueOpen && <ActiveDot />}
        </IconButton>
        <VolumeControl />
        <IconButton label={t('mini.open')} size="sm" onClick={() => void window.resonance.window.setMini(true)} data-testid="mini-open">
          <PictureInPicture2 className="h-4 w-4" />
        </IconButton>
        <IconButton label={t('nowPlaying.open')} size="sm" onClick={() => useUi.getState().setNowPlaying(true)}>
          <Maximize2 className="h-4 w-4" />
        </IconButton>
      </div>
    </footer>
  )
}
