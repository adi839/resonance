import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useLocation } from 'react-router'
import { cn } from '../../lib/util'
import { heroForTheme } from '../../lib/dynamicColor'
import { useThemeMode } from '../../lib/theme'

const ScrollCtx = createContext<RefObject<HTMLDivElement | null> | null>(null)
const ScrolledCtx = createContext(false)
type Hero = { color: string; height: number } | null
const HeroCtx = createContext<((h: Hero) => void) | null>(null)

/**
 * The main content scroll container. Virtualised lists inside a page use it as their scroll element.
 * The native scrollbar is hidden and replaced by an overlay thumb so page tints reach the edge
 * and no gutter is reserved.
 */
export function ScrollArea({ children, className, resetOnNavigate = true }: { children: ReactNode; className?: string; resetOnNavigate?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  const [hero, setHero] = useState<Hero>(null)
  const location = useLocation()

  // back to the top on navigation; not on mount, where it is already there and scrollTo would force the
  // window's first layout inside React's first render (that made app start-up one 60 ms task)
  const mounted = useRef(false)
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    if (resetOnNavigate) ref.current?.scrollTo({ top: 0 })
  }, [location.pathname, resetOnNavigate])

  // Overlay thumb: positioned imperatively (no React renders while scrolling)
  useEffect(() => {
    const el = ref.current
    const thumb = thumbRef.current
    if (!el || !thumb) return
    let hideTimer: ReturnType<typeof setTimeout> | null = null
    const update = (): void => {
      const { scrollHeight, clientHeight, scrollTop } = el
      if (scrollHeight <= clientHeight + 1) {
        thumb.style.display = 'none'
        return
      }
      const h = Math.max(40, (clientHeight * clientHeight) / scrollHeight)
      const top = (scrollTop / (scrollHeight - clientHeight)) * (clientHeight - h)
      thumb.style.display = 'block'
      thumb.style.height = `${h}px`
      thumb.style.transform = `translateY(${top}px)`
    }
    const flash = (): void => {
      thumb.dataset.active = 'true'
      if (hideTimer) clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        if (!thumb.dataset.dragging) delete thumb.dataset.active
      }, 900)
    }
    const onScroll = (): void => {
      update()
      flash()
      setScrolled(el.scrollTop > 8)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    let raf = 0
    const scheduleUpdate = (): void => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), update()))
    }
    const ro = new ResizeObserver(scheduleUpdate)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    const mo = new MutationObserver(scheduleUpdate)
    mo.observe(el, { childList: true, subtree: true })
    // next frame, not now: reading scrollHeight here would force layout inside React's commit
    scheduleUpdate()

    // drag the thumb
    let startY = 0
    let startTop = 0
    const onDown = (e: PointerEvent): void => {
      e.preventDefault()
      startY = e.clientY
      startTop = el.scrollTop
      thumb.dataset.dragging = 'true'
      thumb.dataset.active = 'true'
      thumb.setPointerCapture(e.pointerId)
    }
    const onMove = (e: PointerEvent): void => {
      if (!thumb.dataset.dragging) return
      const ratio = (el.scrollHeight - el.clientHeight) / Math.max(1, el.clientHeight - thumb.offsetHeight)
      el.scrollTop = startTop + (e.clientY - startY) * ratio
    }
    const onUp = (e: PointerEvent): void => {
      delete thumb.dataset.dragging
      if (thumb.hasPointerCapture(e.pointerId)) thumb.releasePointerCapture(e.pointerId)
      flash()
    }
    thumb.addEventListener('pointerdown', onDown)
    thumb.addEventListener('pointermove', onMove)
    thumb.addEventListener('pointerup', onUp)
    thumb.addEventListener('pointercancel', onUp)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
      mo.disconnect()
      thumb.removeEventListener('pointerdown', onDown)
      thumb.removeEventListener('pointermove', onMove)
      thumb.removeEventListener('pointerup', onUp)
      thumb.removeEventListener('pointercancel', onUp)
      if (hideTimer) clearTimeout(hideTimer)
      cancelAnimationFrame(raf)
    }
  }, [])

  return (
    <ScrollCtx.Provider value={ref}>
      <HeroCtx.Provider value={setHero}>
        <ScrolledCtx.Provider value={scrolled}>
          <div className="group/scroll relative h-full">
            <div
              ref={ref}
              className={cn('scroll-overlay hero-bg relative h-full', className)}
              style={{ '--hero': hero?.color ?? 'var(--bg-elevated)', '--hero-h': `${hero?.height ?? 420}px` } as CSSProperties}
            >
              {children}
            </div>
            <div
              ref={thumbRef}
              aria-hidden
              className="absolute right-[3px] top-0 z-30 hidden w-[7px] rounded-full bg-[var(--scrollbar)] opacity-0 transition-[opacity,width] duration-200 hover:w-[9px] group-hover/scroll:opacity-100 data-[active]:opacity-100"
            />
          </div>
        </ScrolledCtx.Provider>
      </HeroCtx.Provider>
    </ScrollCtx.Provider>
  )
}

export function useScrollContainer(): RefObject<HTMLDivElement | null> {
  const ctx = useContext(ScrollCtx)
  if (!ctx) throw new Error('useScrollContainer must be used inside <ScrollArea>')
  return ctx
}

/** Tint the top of the page (album/artist colour). Cleared when the page unmounts. */
export function useHero(color: string | undefined | null, height = 420): void {
  const set = useContext(HeroCtx)
  const mode = useThemeMode((s) => s.mode)
  useEffect(() => {
    // the header text sits on this colour: keep WCAG AA for the theme's text colour
    set?.(color ? { color: heroForTheme(color, mode), height } : null)
    return () => set?.(null)
  }, [set, color, height, mode])
}

export function useIsScrolled(): boolean {
  return useContext(ScrolledCtx)
}

/**
 * Offset of `el` from the top of the scroll content; kept up to date as content above it resizes.
 * Used as TanStack Virtual's `scrollMargin`.
 */
export function useScrollMargin(el: RefObject<HTMLElement | null>): number {
  const scroller = useScrollContainer()
  const [margin, setMargin] = useState(0)
  useEffect(() => {
    const s = scroller.current
    const target = el.current
    if (!s || !target) return
    const measure = (): void => {
      const m = target.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop
      setMargin((prev) => (Math.abs(prev - m) > 0.5 ? m : prev))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(s.firstElementChild ?? s)
    if (target.parentElement) ro.observe(target.parentElement)
    return () => ro.disconnect()
  }, [scroller, el])
  return margin
}
