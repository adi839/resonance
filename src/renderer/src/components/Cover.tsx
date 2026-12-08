import { Disc3, Mic2, Music2 } from 'lucide-react'
import { useState } from 'react'
import { cn, coverUrl, placeholderGradient } from '../lib/util'

interface CoverProps {
  hash: string | null | undefined
  size: 64 | 256 | 640
  seed: string
  className?: string
  rounded?: 'sm' | 'md' | 'lg' | 'full'
  kind?: 'album' | 'artist' | 'track'
  alt?: string
}

const radius = { sm: 'rounded-[4px]', md: 'rounded-md', lg: 'rounded-xl', full: 'rounded-full' }

/** Album/artist artwork from the local cover cache, with a fade-in and a gradient fallback. */
export function Cover({ hash, size, seed, className, rounded = 'md', kind = 'album', alt = '' }: CoverProps) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const src = coverUrl(hash, size)
  const Icon = kind === 'artist' ? Mic2 : kind === 'track' ? Music2 : Disc3
  const showImage = src && !failed

  return (
    <div
      className={cn('relative shrink-0 overflow-hidden bg-surface', radius[rounded], className)}
      style={showImage ? undefined : { background: placeholderGradient(seed) }}
    >
      {showImage ? (
        <img
          src={src}
          alt={alt}
          draggable={false}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={cn('h-full w-full object-cover transition-opacity duration-300', loaded ? 'opacity-100' : 'opacity-0')}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-white/45">
          <Icon className="h-[38%] w-[38%]" strokeWidth={1.5} aria-hidden />
        </div>
      )}
    </div>
  )
}
