import { Maximize2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { motion } from 'motion/react'
import { useState } from 'react'
import { t } from '@shared/i18n'
import { usePosition } from '../../audio/usePosition'
import { formatDuration } from '../../lib/format'
import { coverUrl, placeholderGradient } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { usePlayer } from '../../stores/player'
import { IconButton, keepFocus, Slider } from '../common/controls'
import { LikeButton } from '../common/LikeButton'
import { ShuffleButton } from '../common/ShuffleButton'

/**
 * The mini player (D167): the playing cover fills the small window, with the song, the progress and the
 * controls over a dark gradient. It is always drawn with the dark tokens, whatever the theme, because it
 * sits on artwork. The top strip moves the window; the caption buttons sit on its right.
 */
export function MiniPlayer() {
  const currentId = usePlayer((s) => s.currentId)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const durationMs = usePlayer((s) => s.durationMs)
  const track = useLibrary((s) => (currentId != null ? s.trackById.get(currentId) : undefined))
  const { toggle, next, prev, seek } = usePlayer.getState()
  const pos = usePosition()
  const [drag, setDrag] = useState<number | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const shown = drag ?? pos
  const src = coverUrl(track?.coverHash, 640)
  const hasTrack = !!track

  return (
    <div data-theme="dark" data-testid="mini-player" className="relative h-full w-full select-none overflow-hidden bg-bg text-fg">
      <div aria-hidden className="absolute inset-0" style={{ background: placeholderGradient(track?.album ?? track?.title ?? 'Resonance') }} />
      {src && failed !== src && (
        <motion.img
          key={src}
          src={src}
          alt=""
          draggable={false}
          initial={{ opacity: 0, scale: 1.03 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          onError={() => setFailed(src)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}

      <div className="drag absolute inset-x-0 top-0 flex h-8 items-center bg-gradient-to-b from-black/60 to-transparent pl-1 pr-[150px]">
        <IconButton label={t('mini.back')} size="sm" onClick={() => void window.resonance.window.setMini(false)} data-testid="mini-back" className="h-7 w-7 text-white/85 hover:text-white">
          <Maximize2 className="h-4 w-4" />
        </IconButton>
      </div>

      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-4 pb-2.5 pt-14">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold leading-snug text-white" data-testid="mini-title">
              {track?.title ?? t('mini.nothing')}
            </div>
            {track && <div className="truncate text-xs text-white/70">{track.artist || t('library.unknownArtist')}</div>}
          </div>
          {track && <LikeButton trackId={track.id} className="mb-0.5 shrink-0" />}
        </div>
        <div className="mt-2.5">
          <Slider
            label={t('player.seek')}
            value={shown}
            max={durationMs}
            step={1000}
            disabled={!durationMs}
            onChange={(v) => setDrag(v)}
            onCommit={(v) => {
              seek(v)
              setDrag(null)
            }}
          />
          <div className="mt-1 flex justify-between text-[10px] text-white/60 tabular">
            <span>{formatDuration(shown)}</span>
            <span>{formatDuration(durationMs)}</span>
          </div>
        </div>
        <div className="flex items-center justify-center gap-3">
          <ShuffleButton size="sm" iconClassName="h-4 w-4" dot />
          <IconButton label={t('player.previous')} size="sm" disabled={!hasTrack} onClick={prev}>
            <SkipBack className="h-[18px] w-[18px]" fill="currentColor" />
          </IconButton>
          <motion.button
            type="button"
            aria-label={isPlaying ? t('player.pause') : t('player.play')}
            onClick={toggle}
            onMouseDown={keepFocus}
            disabled={!hasTrack}
            whileTap={{ scale: 0.92 }}
            whileHover={{ scale: 1.05 }}
            data-testid="mini-play"
            className="no-drag flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-lg disabled:opacity-40"
          >
            {isPlaying ? <Pause className="h-[18px] w-[18px]" fill="currentColor" strokeWidth={0} /> : <Play className="ml-0.5 h-[18px] w-[18px]" fill="currentColor" strokeWidth={0} />}
          </motion.button>
          <IconButton label={t('player.next')} size="sm" disabled={!hasTrack} onClick={next}>
            <SkipForward className="h-[18px] w-[18px]" fill="currentColor" />
          </IconButton>
          <span className="h-8 w-8" aria-hidden />
        </div>
      </div>
    </div>
  )
}
