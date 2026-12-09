import { X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { t } from '@shared/i18n'
import { SHORTCUT_GROUPS } from '../../lib/shortcuts'
import { useUi } from '../../stores/ui'

function Key({ k }: { k: string }) {
  return <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-fg/[0.08] px-1.5 font-sans text-xs font-semibold text-fg ring-1 ring-inset ring-line">{k}</kbd>
}

/** Keyboard shortcuts sheet (?). Radix Dialog: focus trap, Esc and outside click close it. */
export function ShortcutsSheet() {
  const open = useUi((s) => s.shortcuts)
  return (
    <Dialog.Root open={open} onOpenChange={(v) => useUi.getState().setShortcuts(v)}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content className="dialog-content fixed left-1/2 top-1/2 z-[61] max-h-[85vh] w-[min(780px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-elevated/85 p-6 backdrop-blur-xl shadow-[0_24px_80px_-12px_rgb(0_0_0/0.6)] ring-1 ring-line outline-none">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-xl font-bold tracking-tight">{t('shortcuts.title')}</Dialog.Title>
            <Dialog.Close aria-label={t('shortcuts.close')} className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-fg/[0.08] hover:text-fg">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">{t('shortcuts.description')}</Dialog.Description>
          <div className="mt-5 grid gap-x-10 gap-y-6 sm:grid-cols-2">
            {/* Playback on the left; Navigation and View share the right column */}
            {[SHORTCUT_GROUPS.slice(0, 1), SHORTCUT_GROUPS.slice(1)].map((col, ci) => (
              <div key={ci} className="flex flex-col gap-6">
                {col.map((g) => (
                  <section key={g.title}>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-subtle">{t(g.title)}</h3>
                    <ul className="flex flex-col">
                      {g.items.map((it) => (
                        <li key={it.label} className="flex items-center justify-between gap-4 border-b border-line py-2 last:border-b-0">
                          <span className="text-sm text-fg/90">{t(it.label)}</span>
                          <span className="flex shrink-0 items-center gap-1.5 text-xs text-subtle">
                            {it.keys.map((combo, i) => (
                              <span key={i} className="flex items-center gap-1">
                                {i > 0 && <span className="px-0.5">/</span>}
                                {combo.map((k) => (
                                  <Key key={k} k={k} />
                                ))}
                              </span>
                            ))}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
