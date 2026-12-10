import clsx, { type ClassValue } from 'clsx'

export const cn = (...v: ClassValue[]): string => clsx(v)

export function coverUrl(hash: string | null | undefined, size: 64 | 256 | 640): string | null {
  return hash ? `resonance://cover/${hash}/${size}` : null
}

/** `version` changes the URL after Edit tags rewrote the file, so no cached bytes of the old file are reused. */
export function mediaUrl(trackId: number, version?: number): string {
  return version ? `resonance://media/${trackId}?v=${version}` : `resonance://media/${trackId}`
}

/** Deterministic pleasant gradient for items without artwork. */
export function placeholderGradient(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  const hue = h % 360
  return `linear-gradient(135deg, hsl(${hue} 45% 32%), hsl(${(hue + 40) % 360} 55% 18%))`
}
