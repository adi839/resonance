/** Resonance mark: concentric arcs radiating from a dot, on a violet→pink gradient. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <defs>
        <linearGradient id="rz-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a78bfa" />
          <stop offset="1" stopColor="#f472b6" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#rz-g)" />
      <circle cx="11" cy="16" r="2.6" fill="#0b0712" />
      <path d="M15 10.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="#0b0712" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M19.2 7a12 12 0 0 1 0 18" fill="none" stroke="#0b0712" strokeWidth="2.4" strokeLinecap="round" opacity="0.7" />
    </svg>
  )
}
