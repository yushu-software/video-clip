import type { ReactElement } from 'react'
import { useEditor } from '@renderer/store/editor'
import { Icon } from './Icon'

const icons = {
  info: 'info',
  success: 'check',
  error: 'alert'
} as const

export function Toasts(): ReactElement {
  const toasts = useEditor((s) => s.toasts)
  const dismiss = useEditor((s) => s.dismissToast)

  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.kind}`} data-testid="toast">
          <span className="toast-icon">
            <Icon name={icons[toast.kind]} size={15} />
          </span>
          <span className="toast-message">{toast.message}</span>
          {toast.action && (
            <button
              className="toast-action"
              onClick={() => {
                toast.action?.run()
                dismiss(toast.id)
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button className="icon-btn small toast-close" onClick={() => dismiss(toast.id)} title="关闭">
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
