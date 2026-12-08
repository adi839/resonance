const PALETTE = ['#7c3aed', '#db2777', '#0891b2', '#16a34a', '#ea580c', '#2563eb', '#ca8a04', '#9333ea', '#dc2626', '#0d9488', '#4f46e5', '#c026d3']

/** Stable, saturated colour per genre name (for tiles and headers). */
export function genreColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 33 + name.toLowerCase().charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}
