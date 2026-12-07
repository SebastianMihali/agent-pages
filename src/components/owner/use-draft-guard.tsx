import { useBlocker } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/button'
import { Dialog } from '../ui/dialog'

export function useDraftGuard() {
  const dirty = useRef(false)
  const pending = useRef<((leave: boolean) => void) | null>(null)
  const [open, setOpen] = useState(false)
  const onDirtyChange = useCallback((value: boolean) => { dirty.current = value }, [])
  const hasDrafts = useCallback(() => dirty.current, [])
  const confirmLeave = useCallback(async () => {
    if (!dirty.current) return true
    if (pending.current) return false
    setOpen(true)
    return new Promise<boolean>((resolve) => { pending.current = resolve })
  }, [])
  useBlocker({ shouldBlockFn: async () => !(await confirmLeave()), enableBeforeUnload: () => dirty.current })
  useEffect(() => () => { pending.current?.(false) }, [])

  function decide(leave: boolean) {
    if (leave) dirty.current = false
    pending.current?.(leave)
    pending.current = null
    setOpen(false)
  }

  const dialog = open ? <Dialog label="Leave unsaved changes" title="Leave your unsaved changes?" size="md" onClose={() => decide(false)}
    actions={<><Button variant="danger" onClick={() => decide(true)}>Discard and leave</Button><Button data-autofocus variant="secondary" onClick={() => decide(false)}>Keep editing</Button></>}>
    <p className="mt-2 text-sm leading-6 text-slate-500">Your file drafts are kept in this tab. Leaving this site will discard them.</p>
  </Dialog> : null

  return { onDirtyChange, confirmLeave, dialog, hasDrafts }
}
