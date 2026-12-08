const SPECIAL: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ł: 'l',
  ı: 'i',
  þ: 'th',
  ð: 'd'
}

/** Remove diacritics and fold special letters, keep case. "Ștefan Bănică" → "Stefan Banica". */
export function foldDiacritics(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[ßæœøđłıþð]/gi, (ch) => {
      const lower = ch.toLowerCase()
      const mapped = SPECIAL[lower] ?? ch
      return ch === lower ? mapped : mapped.charAt(0).toUpperCase() + mapped.slice(1)
    })
}

/**
 * Normalised key for grouping and matching: lowercase, no diacritics, `&` → `and`,
 * punctuation removed, whitespace collapsed.
 */
export function normalize(input: string | null | undefined): string {
  if (!input) return ''
  return foldDiacritics(input)
    .toLowerCase()
    .replace(/['’‘`´"“”]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/** Sort key: normalised, leading English article removed ("The Beatles" → "beatles"). */
export function sortKey(input: string | null | undefined): string {
  const n = normalize(input)
  return n.replace(/^(the|a|an) (?=\S)/, '')
}

/** Collapse whitespace and trim; returns undefined for empty strings. */
export function clean(input: string | null | undefined): string | undefined {
  if (input == null) return undefined
  const s = String(input).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim()
  return s.length ? s : undefined
}
