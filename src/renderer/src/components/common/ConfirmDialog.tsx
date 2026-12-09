import { AlertDialog } from 'radix-ui'
import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { Button } from './controls'

/**
 * Confirmation for irreversible actions (D51: clear history, clear cache). Radix AlertDialog: focus starts
 * on Cancel, Esc cancels, an outside click does nothing.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel: string
  onConfirm: () => void
  children?: ReactNode
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px]" />
        <AlertDialog.Content className="dialog-content fixed left-1/2 top-1/2 z-[61] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-elevated p-6 shadow-[0_24px_80px_-12px_rgb(0_0_0/0.6)] ring-1 ring-line outline-none">
          <AlertDialog.Title className="text-lg font-bold tracking-tight">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm text-muted">{description}</AlertDialog.Description>
          {children}
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost">{t('common.cancel')}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant="primary" className="bg-red-600 text-white hover:brightness-110" onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
