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

/**
 * Edit tags writes into a copy next to the file before swapping it in (D179): "Song.resonance-tmp-1a2b3c4d.mp3".
 * The walker and the watcher never index such a copy.
 */
const TAG_TEMP_RE = /\.resonance-tmp-[0-9a-f]{8}\.[^./\\]+$/i

export function tagTempName(fileName: string, token: string): string {
  const ext = extOf(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length).slice(0, 150)
  return `${stem}.resonance-tmp-${token}${ext}`
}

export function isAudioPath(path: string): boolean {
  return AUDIO_EXTENSIONS.has(extOf(path)) && !TAG_TEMP_RE.test(path)
}

export const COVER_FILE_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'albumartsmall', 'artwork']
export const COVER_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']

export const COVER_SIZES = [64, 256, 640] as const
export type CoverSize = (typeof COVER_SIZES)[number]
