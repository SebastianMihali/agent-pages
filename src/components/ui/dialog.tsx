import type { ReactNode } from 'react'
import { cn } from './cn'

const widths = { md: 'max-w-md', lg: 'max-w-lg', '2xl': 'max-w-2xl' }

/**
 * Modal confirmation built on the native `<dialog>`: it traps focus, makes the page inert and closes on Escape.
 * While `busy`, Escape cannot dismiss it; `onCancelWhileBusy` lets the caller react, for example by aborting an upload.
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
  return <dialog aria-label={label}
    className={cn('m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-6 text-left shadow-xl backdrop:bg-slate-950/40', widths[size], className)}
    ref={(dialog) => { if (dialog && !dialog.open) dialog.showModal() }}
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
