/**
 * Typo-tolerant match scoring for search re-ranking (ARCHITECTURE §3 search pipeline, step 4).
 * Inputs are already normalised (`normalize()`: lowercase, no diacritics, single spaces).
 * Own implementation instead of uFuzzy: small, deterministic and unit-tested (DECISIONS).
 */

/** Edits forgiven for a query word of this length: none for 1–3 letters, 1 for 4–6, 2 from 7. */
export function allowedEdits(len: number): number {
  return len <= 3 ? 0 : len <= 6 ? 1 : 2
}

/**
 * Optimal-string-alignment distance (Levenshtein + adjacent transpositions), with an early exit:
 * returns `max + 1` as soon as the distance must exceed `max`.
 */
export function osaDistance(a: string, b: string, max = Infinity): number {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > max) return max + 1
  if (!la) return lb
  if (!lb) return la
  let prev2 = new Array<number>(lb + 1).fill(0)
  let prev = Array.from({ length: lb + 1 }, (_, j) => j)
  let cur = new Array<number>(lb + 1).fill(0)
  for (let i = 1; i <= la; i++) {
    cur[0] = i
    let rowMin = cur[0]
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        v = Math.min(v, prev2[j - 2] + 1)
      }
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    const t = prev2
    prev2 = prev
    prev = cur
    cur = t
  }
  return prev[lb]
}

/** How well one query word matches one text word (0 = not at all). */
function wordScore(tok: string, word: string): number {
  if (word === tok) return 1
  if (word.startsWith(tok)) return 0.9
  if (tok.length >= 3 && word.includes(tok)) return 0.7
  const k = allowedEdits(tok.length)
  if (!k) return 0
  // whole word ("beatls" ~ "beatles"), or the start of a longer word while still typing ("beatel" ~ "beatle|s")
  let d = osaDistance(tok, word, k)
  if (d > k && word.length > tok.length) d = Math.min(d, osaDistance(tok, word.slice(0, tok.length), k))
  return d <= k ? 0.6 - 0.1 * d : 0
}

/**
 * Score 0–1 for how well `query` matches `text` (both normalised):
 * exact 1 · prefix ≈0.9 · at a word start 0.82 · every word matched (prefix/substring/typo) 0.3–0.75 ·
 * matched with the spaces removed 0.5 · otherwise 0.
 */
export function matchScore(query: string, text: string): number {
  if (!query || !text) return 0
  if (text === query) return 1
  if (text.startsWith(query)) return 0.92 - 0.08 * Math.min(1, (text.length - query.length) / 40)
  if (text.includes(' ' + query)) return 0.82
  const words = text.split(' ')
  const toks = query.split(' ')
  let sum = 0
  let all = true
  for (const tok of toks) {
    let best = 0
    for (const w of words) {
      const s = wordScore(tok, w)
      if (s > best) best = s
      if (best === 1) break
    }
    if (!best) {
      all = false
      break
    }
    sum += best
  }
  if (all) return 0.3 + 0.45 * (sum / toks.length)
  const joined = query.replace(/ /g, '')
  if (joined.length >= 4 && text.replace(/ /g, '').includes(joined)) return 0.5
  return 0
}

/** Trigrams of a normalised string (for the trigram index fallback). */
export function trigrams(s: string): string[] {
  const out = new Set<string>()
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3))
  return [...out]
}
