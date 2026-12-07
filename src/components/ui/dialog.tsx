import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { cn } from './cn'

const widths = { md: 'max-w-md', lg: 'max-w-lg', '2xl': 'max-w-2xl' }

/**
 * Modal confirmation built on the native `<dialog>`: it traps focus, makes the page inert and closes on Escape.
 * While `busy`, Escape cannot dismiss it; `onCancelWhileBusy` lets the caller react, for example by aborting an upload.
 * Mark the safe action with `data-autofocus` to focus it on open; focus returns to the trigger on close.
 */
export function Dialog({ label, title, size = 'lg', busy = false, onClose, onCancelWhileBusy, actions, className, children }: {
  label: string
  title: ReactNode
  size?: keyof typeof widths
  busy?: boolean
  onClose: () => void
  onCancelWhileBusy?: () => void
  actions: ReactNode
  className?: string
  children?: ReactNode
}) {
  // Stable, so React runs the cleanup only when the dialog unmounts.
  const open = useCallback((dialog: HTMLDialogElement | null) => {
    if (!dialog || dialog.open) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    // React's autoFocus runs before this ref, while the dialog is still closed, so it would not stick.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => {
      // While the dialog is modal the rest of the page is inert, so close it before moving focus back.
      if (dialog.open) dialog.close()
      if (trigger?.isConnected) trigger.focus()
    }
  }, [])
  return <dialog aria-label={label}
    className={cn('m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-6 text-left shadow-xl backdrop:bg-slate-950/40', widths[size], className)}
    ref={open}
    onCancel={(event) => {
      if (!busy) return onClose()
      event.preventDefault()
      onCancelWhileBusy?.()
    }}>
    <h2 className="break-words text-lg font-semibold text-slate-950">{title}</h2>
    {children}
    <div className="mt-5 flex flex-wrap gap-2">{actions}</div>
  </dialog>
}
