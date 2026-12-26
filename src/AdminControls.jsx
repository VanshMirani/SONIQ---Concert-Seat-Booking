import { useEffect, useRef, useState } from 'react'
import { CircleHelp, X } from 'lucide-react'
import { api, useSession } from './shared.jsx'
export function Status({ value }) {
  return <span className={'ops-tag tag-' + value}>{value.replaceAll('_', ' ')}</span>
}

export function useAction(refresh) {
  const [action, setAction] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { toast } = useSession()
  const ref = useRef(null)
  useEffect(() => {
    if (action) ref.current.showModal()
  }, [action])
  function close() {
    if (busy) return
    ref.current?.close()
    setError('')
    setAction(null)
  }
  async function apply() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api(action.path, { method: action.method || 'POST', body: action.body || {} })
      toast(action.success, 'success')
      ref.current?.close()
      setAction(null)
      refresh()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  const dialog = action && (
    <dialog
      ref={ref}
      className="ops-confirm"
      aria-labelledby="action-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="ops-title">
        <CircleHelp />
        <button className="ops-icon" disabled={busy} aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <h2 id="action-title">{action.label}</h2>
      <p>{action.message}</p>
      {error && <p role="alert">{error}</p>}
      <div className="ops-actions">
        <button className="btn btn-outline" disabled={busy} onClick={close}>
          Go back
        </button>
        <button className="btn btn-primary" disabled={busy} onClick={apply}>
          {busy ? 'Working…' : action.label}
        </button>
      </div>
    </dialog>
  )
  return [setAction, dialog]
}
