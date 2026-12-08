import { clean, normalize } from './normalize'

export interface ArtistCredit {
  name: string
  role: 'primary' | 'featured'
}

export interface ArtistCredits {
  credits: ArtistCredit[]
  /** Display string, e.g. "Artist feat. Other" */
  display: string
}

/** "feat. X" / "ft. X" / "featuring X" at the end of an artist string. */
const FEAT_TAIL_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i
/** "(feat. X)", "[ft. X]", "(with X)" anywhere in a title or artist string. */
const FEAT_PAREN_RE = /[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)[)\]]/gi
/** Separators between co-artists in a primary credit. `&`, `,` and ` x ` are deliberately NOT split. */
const PRIMARY_SPLIT_RE = /\s*;\s*|\s+\/\s+|\u0000/
/** Inside a featured list, commas and ampersands are separators ("feat. A, B & C"). */
const FEATURED_SPLIT_RE = /\s*[;,/]\s*|\s+&\s+|\s+and\s+/i

function splitFeatured(list: string): string[] {
  return list
    .split(FEATURED_SPLIT_RE)
    .map((s) => clean(s))
    .filter((s): s is string => !!s)
}

/**
 * Build artist credits from tags.
 * - `artists` (multi-value tag) wins over splitting `artist`.
 * - Featured artists come from "feat." in the artist string or "(feat. X)" in the title.
 */
export function parseArtistCredits(input: { artist?: string; artists?: string[]; title?: string }): ArtistCredits {
  const primary: string[] = []
  const featured: string[] = []

  const takeFromString = (raw: string): void => {
    let s = raw
    s = s.replace(FEAT_PAREN_RE, (_m, list: string) => {
      featured.push(...splitFeatured(list))
      return ''
    })
    const tail = FEAT_TAIL_RE.exec(s)
    if (tail) {
      featured.push(...splitFeatured(tail[1]))
      s = s.slice(0, tail.index)
    }
    for (const part of s.split(PRIMARY_SPLIT_RE)) {
      const c = clean(part)
      if (c) primary.push(c)
    }
  }

  const multi = (input.artists ?? []).map((a) => clean(a)).filter((a): a is string => !!a)
  if (multi.length > 1) multi.forEach(takeFromString)
  else if (clean(input.artist)) takeFromString(input.artist!)
  else if (multi.length === 1) takeFromString(multi[0])

  if (input.title) {
    for (const m of input.title.matchAll(FEAT_PAREN_RE)) featured.push(...splitFeatured(m[1]))
  }

  const seen = new Set<string>()
  const credits: ArtistCredit[] = []
  const push = (name: string, role: ArtistCredit['role']): void => {
    const key = normalize(name)
    if (!key || seen.has(key)) return
    seen.add(key)
    credits.push({ name, role })
  }
  primary.forEach((n) => push(n, 'primary'))
  featured.forEach((n) => push(n, 'featured'))

  const display =
    clean(input.artist) ??
    (multi.length ? multi.join(', ') : undefined) ??
    credits
      .filter((c) => c.role === 'primary')
      .map((c) => c.name)
      .join(', ')

  return { credits, display: display || '' }
}
