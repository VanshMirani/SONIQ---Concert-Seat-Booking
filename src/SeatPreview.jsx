import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { Armchair, ChevronRight, Info, ScanEye, X } from 'lucide-react'
import { money } from './shared.jsx'
import './seat-preview.css'

// Keep Three.js off the booking path. Stage has its own perspective fallback
// for WebGL failures. Keep the artwork visible if the chunk itself is offline.
const Stage = lazy(() => import('./Stage.jsx').catch(() => ({ default: () => null })))

function PreviewDialog({ seats, concert, dismiss }) {
  const dialog = useRef(null)
  const reduced = useReducedMotion()
  const [closing, setClosing] = useState(false)
  const [seatId, setSeatId] = useState(seats[0].id)
  // Polling can remove a contested seat or replace the seat objects.
  const seat = seats.find((s) => s.id === seatId) || seats[0]

  useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])

  return (
    <motion.dialog
      ref={dialog}
      className="seat-preview"
      aria-labelledby="preview-title"
      aria-describedby="preview-disclaimer"
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={closing ? { opacity: 0, y: 8, scale: 0.99 } : { opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: reduced ? 0 : closing ? 0.15 : 0.25, ease: 'easeOut' }}
      onAnimationComplete={() => {
        if (closing) dialog.current?.close()
      }}
      onClose={dismiss}
      onCancel={(event) => {
        event.preventDefault()
        setClosing(true)
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) setClosing(true)
      }}
    >
      <div className="preview-content">
        <div className="preview-heading">
          <ScanEye size={24} />
          <div>
            <h2 id="preview-title">View From Your Seat</h2>
            <p>
              {concert.name} · {concert.venue}
            </p>
          </div>
          <button type="button" aria-label="Close preview" onClick={() => setClosing(true)}>
            <X size={21} />
          </button>
        </div>
        <div className="preview-scene" style={{ '--preview-art': 'url(' + concert.artwork + ')' }}>
          <Suspense
            fallback={
              <span className="preview-loading" role="status">
                Preparing the stage…
              </span>
            }
          >
            <Stage seat={seat} />
          </Suspense>
        </div>
        <div className="preview-footer">
          <div className="preview-seat" aria-live="polite" aria-atomic="true">
            <Armchair size={23} />
            <h3>Seat {seat.id}</h3>
            <span>{seat.category}</span>
            <strong>{money(seat.price)}</strong>
          </div>
          {seats.length > 1 && (
            <div className="preview-options" role="group" aria-label="Compare selected seats">
              {seats.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-label={'Preview seat ' + item.id}
                  aria-pressed={seat.id === item.id}
                  onClick={() => setSeatId(item.id)}
                >
                  {item.id}
                </button>
              ))}
            </div>
          )}
          <small id="preview-disclaimer">
            <Info size={13} /> Illustrative seat preview
          </small>
        </div>
      </div>
    </motion.dialog>
  )
}

export default function SeatPreview({ seats, concert, disabled }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn seat-preview-trigger"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <ScanEye />
        View From Your Seat
        <ChevronRight />
      </button>
      {open &&
        createPortal(
          <PreviewDialog seats={seats} concert={concert} dismiss={() => setOpen(false)} />,
          document.body,
        )}
    </>
  )
}
