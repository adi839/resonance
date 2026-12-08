/** Audio file extensions Resonance indexes, with the MIME type served to the media element. */
export const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus',
  '.wav': 'audio/wav'
}

export const AUDIO_EXTENSIONS = new Set(Object.keys(AUDIO_MIME).filter((e) => e !== '.mp4'))

export function extOf(path: string): string {
  const dot = path.lastIndexOf('.')
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return dot > slash ? path.slice(dot).toLowerCase() : ''
}

export function isAudioPath(path: string): boolean {
  return AUDIO_EXTENSIONS.has(extOf(path))
}

export const COVER_FILE_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'albumartsmall', 'artwork']
export const COVER_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']

export const COVER_SIZES = [64, 256, 640] as const
export type CoverSize = (typeof COVER_SIZES)[number]
