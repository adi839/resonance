import { ListMusic, Sparkles } from 'lucide-react'
import type { PlaylistSummary } from '@shared/playlists'
import { cn, placeholderGradient } from '../../lib/util'
import { useLibrary } from '../../stores/library'
import { Cover } from '../Cover'

type Art = Pick<PlaylistSummary, 'name' | 'kind' | 'coverHash' | 'coverTrackIds'>

/**
 * A playlist's picture (brief §G): the one the user chose, else a 2×2 collage of its first four covers,
 * else the first cover, else a gradient with a list (or sparkle, for smart playlists) icon.
 */
export function PlaylistArt({ playlist, size, className, rounded = 'md' }: { playlist: Art; size: 64 | 256 | 640; className?: string; rounded?: 'sm' | 'md' }) {
  const trackById = useLibrary((s) => s.trackById)
  const radius = rounded === 'sm' ? 'rounded-[4px]' : 'rounded-md'
  if (playlist.coverHash) return <Cover hash={playlist.coverHash} size={size} seed={playlist.name} className={className} rounded={rounded} />
  const hashes = playlist.coverTrackIds.map((id) => trackById.get(id)?.coverHash).filter((h): h is string => !!h)
  if (hashes.length >= 4) {
    const tile = size === 640 ? 256 : size === 256 ? 256 : 64
    return (
      <div className={cn('grid shrink-0 grid-cols-2 grid-rows-2 overflow-hidden bg-surface', radius, className)} data-testid="playlist-collage">
        {hashes.slice(0, 4).map((h, i) => (
          <Cover key={i} hash={h} size={tile} seed={`${playlist.name}${i}`} className="h-full w-full" rounded="sm" />
        ))}
      </div>
    )
  }
  if (hashes.length) return <Cover hash={hashes[0]} size={size} seed={playlist.name} className={className} rounded={rounded} />
  const Icon = playlist.kind === 'smart' ? Sparkles : ListMusic
  return (
    <div className={cn('flex shrink-0 items-center justify-center text-white/85', radius, className)} style={{ background: placeholderGradient(playlist.name) }}>
      <Icon className="h-[38%] w-[38%] drop-shadow-[0_4px_12px_rgb(0_0_0/0.3)]" strokeWidth={1.6} />
    </div>
  )
}
