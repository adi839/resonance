import { create } from 'zustand'

export interface ToastItem {
  id: number
  message: string
}

interface ToastState {
  items: ToastItem[]
  dismiss(id: number): void
}

let nextId = 1

export const useToasts = create<ToastState>((set) => ({
  items: [],
  dismiss: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) }))
}))

/** Short confirmation at the bottom of the window ("Added to queue"). The newest replaces older ones. */
export function toast(message: string, ms = 2200): void {
  const id = nextId++
  useToasts.setState({ items: [{ id, message }] })
  setTimeout(() => useToasts.getState().dismiss(id), ms)
}
