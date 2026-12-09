import { useEffect, useState } from 'react'
import { usePlayer } from '../stores/player'
import { engine } from './engine'

/** Current position in ms: ~10 updates a second while playing, 4 while paused. */
export function usePosition(): number {
  const [pos, setPos] = useState(0)
  const isPlaying = usePlayer((s) => s.isPlaying)
  const currentId = usePlayer((s) => s.currentId)
  useEffect(() => {
    setPos(engine.positionMs)
    if (!isPlaying) {
      const id = setInterval(() => setPos(engine.positionMs), 250)
      return () => clearInterval(id)
    }
    let raf = 0
    let last = 0
    const tick = (now: number): void => {
      if (now - last > 100) {
        last = now
        setPos(engine.positionMs)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [isPlaying, currentId])
  return pos
}
