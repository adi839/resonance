/**
 * Fallback metadata from a file name, used when tags are missing.
 * Handles: "Artist - Title", "01 - Artist - Title", "01. Title", "1-05 Title",
 * "Artist - Album - 03 - Title", en/em dashes, underscores, and junk suffixes
 * such as "(Official Video)", "[Lyrics]" or a trailing YouTube id.
 */
export interface ParsedFilename {
  title: string
  artist?: string
  album?: string
  trackNo?: number
  discNo?: number
}

const JUNK_WORDS = [
  'official\\s+(?:music\\s+|lyric\\s+|hd\\s+|4k\\s+)?(?:video|audio|visuali[sz]er)',
  'official',
  'lyrics?(?:\\s+video)?',
  'lyric\\s+video',
  'audio',
  'video',
  'visuali[sz]er',
  'hd',
  'hq',
  '4k',
  '1080p',
  '720p',
  'full\\s+album',
  'explicit',
  'clean',
  'free\\s+download',
  'music\\s+video',
  'mv',
  'm/v'
]
const JUNK_RE = new RegExp(`\\s*[\\[(]\\s*(?:${JUNK_WORDS.join('|')})\\s*[\\])]`, 'gi')
/** "[dQw4w9WgXcQ]" style ids appended by downloaders (11 chars, must contain a digit or mixed case). */
const YT_ID_RE = /\s*[[(]([A-Za-z0-9_-]{11})[\])]\s*$/
const DASH_SPLIT_RE = /\s+[-–—]\s+/

function stripExtension(name: string): string {
  const base = name.replace(/^.*[\\/]/, '')
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function tidy(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/^[\s\-–—_.]+|[\s\-–—_]+$/g, '').trim()
}

function looksLikeVideoId(id: string): boolean {
  return /\d/.test(id) && /[A-Za-z]/.test(id) && !/^\d+$/.test(id)
}

export function parseFilename(fileName: string): ParsedFilename {
  let s = stripExtension(fileName)

  // underscores as spaces when the name has no spaces at all, or more underscores than spaces
  const spaces = (s.match(/ /g) ?? []).length
  const underscores = (s.match(/_/g) ?? []).length
  if (underscores > 0 && underscores >= spaces) s = s.replace(/_/g, ' ')

  const yt = YT_ID_RE.exec(s)
  if (yt && looksLikeVideoId(yt[1])) s = s.slice(0, yt.index)
  s = s.replace(JUNK_RE, '')
  s = tidy(s)

  const out: ParsedFilename = { title: s }

  // disc-track prefix: "1-05 Title", "2.03 - Title"
  let m = /^(\d)[-.](\d{1,3})(?:\s*[-–—._)]\s*|\s+)/.exec(s)
  if (m) {
    out.discNo = Number(m[1])
    out.trackNo = Number(m[2])
    s = s.slice(m[0].length)
  } else {
    // track prefix with explicit separator: "07. Title", "7) Title", "12 - Title", "03_Title"
    m = /^(\d{1,2})\s*(?:[.)_]|[-–—])\s*/.exec(s)
    if (m) {
      out.trackNo = Number(m[1])
      s = s.slice(m[0].length)
    } else {
      // zero-padded number followed by a space: "01 Title" (not "50 Cent - …")
      m = /^(0\d|00\d)\s+(?=\S)/.exec(s)
      if (m) {
        out.trackNo = Number(m[1])
        s = s.slice(m[0].length)
      }
    }
  }

  const parts = s.split(DASH_SPLIT_RE).map(tidy).filter(Boolean)
  if (parts.length === 0) {
    out.title = tidy(s) || stripExtension(fileName)
    return out
  }
  if (parts.length === 1) {
    out.title = parts[0]
    return out
  }

  // a numeric part in the middle is a track number: "Artist - 03 - Title", "Artist - Album - 03 - Title"
  const numIdx = parts.findIndex((p, i) => i > 0 && i < parts.length - 1 && /^\d{1,3}$/.test(p))
  if (numIdx > 0) {
    out.artist = parts[0]
    if (numIdx > 1) out.album = parts.slice(1, numIdx).join(' - ')
    out.trackNo = Number(parts[numIdx])
    out.title = parts.slice(numIdx + 1).join(' - ')
    return out
  }

  out.artist = parts[0]
  out.title = parts.slice(1).join(' - ')
  return out
}
