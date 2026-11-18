import { useEffect, useRef } from 'react'
import { cn } from '../../lib/utils'

export function Modal({ as: Component = 'section', open, onClose, className, scrimClassName, children, ...props }) {
  const panelRef = useRef(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return undefined
    const previouslyFocused = document.activeElement
    const focusableSelector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    const focusFirst = requestAnimationFrame(() => {
      // Start on the first real control, not the header's Close button.
      if (!panelRef.current?.contains(document.activeElement)) {
        const controls = [...(panelRef.current?.querySelectorAll(focusableSelector) || [])]
        ;(controls.find((element) => !element.hasAttribute('data-dialog-close')) || controls[0])?.focus()
      }
    })
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onCloseRef.current?.()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = [...(panelRef.current?.querySelectorAll(focusableSelector) || [])]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!panelRef.current?.contains(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      cancelAnimationFrame(focusFirst)
      window.removeEventListener('keydown', onKeyDown, true)
      requestAnimationFrame(() => previouslyFocused?.focus?.())
    }
  }, [open])

  if (!open) return null
  return <div
    className={cn('fixed inset-0 z-[120] flex items-center justify-center bg-[var(--overlay-scrim)] p-4', scrimClassName)}
    onMouseDown={(event) => {
      if (event.button === 0 && event.target === event.currentTarget) onClose?.()
    }}
  >
    <Component
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      className={cn('w-full rounded-lg border border-divider bg-surface-1 shadow-elevation-3', className)}
      onMouseDown={(event) => event.stopPropagation()}
      {...props}
    >
      {children}
    </Component>
  </div>
}

export function ModalHeader({ className, ...props }) {
  return <header className={cn('border-b border-divider px-5 py-4', className)} {...props} />
}

// The one header every dialog uses: optional small caption, the title, optional description, and a
// Close (×) button on the right. Footers follow one order too: Cancel first, the main action last (right).
export function DialogHeader({ caption, title, titleId, description, onClose, closeDisabled = false }) {
  return (
    <ModalHeader className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        {caption && <div className="font-code text-very-small text-text-muted">{caption}</div>}
        <h2 id={titleId} className={cn('text-large font-semibold text-text', caption && 'mt-1')}>{title}</h2>
        {description && <p className="mt-1 text-small text-text-muted">{description}</p>}
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          disabled={closeDisabled}
          aria-label="Close"
          data-dialog-close
          title="Close (Esc)"
          className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-2 hover:text-text disabled:opacity-50"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
        </button>
      )}
    </ModalHeader>
  )
}

export function ModalContent({ className, ...props }) {
  return <div className={cn('p-5', className)} {...props} />
}

export function ModalFooter({ className, ...props }) {
  return <footer className={cn('flex justify-end gap-2 border-t border-divider px-5 py-3', className)} {...props} />
}
