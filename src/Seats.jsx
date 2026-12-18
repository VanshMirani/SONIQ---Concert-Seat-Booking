import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  ArrowLeft,
  ArrowRight,
  ChevronUp,
  CircleAlert,
  Clock3,
  LoaderCircle,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  Ticket,
  X,
} from 'lucide-react'
import { api, eventDate, eventTime, Loading, money, useSession } from './shared.jsx'
import SeatPreview from './SeatPreview.jsx'
import './seats.css'

const seatStates = {
  available: 'Available',
  selected: 'Selected',
  mine: 'Your hold',
  held: 'On hold',
  booked: 'Booked',
}
const LIMIT = 6

function groupedSeats(items, key) {
  const groups = new Map()
  for (const seat of items) {
    if (!groups.has(seat[key])) groups.set(seat[key], [])
    groups.get(seat[key]).push(seat)
  }
  return [...groups]
}

// Apply a snapshot to the latest local choices, including clicks made during the request.
function reconcile(previous, snapshot) {
  const available = new Set(snapshot.seats.filter((s) => s.status === 'available').map((s) => s.id))
  const lost = previous.selection.filter((id) => !available.has(id))
  const expired = previous.snapshot?.seats.some(
    (s) => s.status === 'mine' && s.expiresAt <= snapshot.serverTime && available.has(s.id),
  )
  let notice = previous.notice
  if (expired) notice = 'Your previous hold expired. Choose seats again to continue.'
  if (lost.length)
    notice = `${lost.join(', ')} ${lost.length === 1 ? 'is' : 'are'} no longer available. Please choose again.`
  return {
    snapshot,
    selection: previous.selection.filter((id) => available.has(id)),
    notice,
  }
}

function Stage() {
  return (
    <svg className="sm-stage" viewBox="0 0 640 110" role="img" aria-label="Stage">
      <defs>
        <linearGradient id="sm-rim">
          <stop stopColor="#7c3aed" />
          <stop offset=".35" stopColor="#bc95ff" />
          <stop offset=".68" stopColor="#eefaff" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
        <linearGradient id="sm-platform" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#14112e" />
          <stop offset=".52" stopColor="#362565" />
          <stop offset="1" stopColor="#261e42" />
        </linearGradient>
        {['#b07aff', '#51e4ff'].map((color, i) => (
          <linearGradient id={`sm-beam-${i}`} key={color} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor={color} />
            <stop offset=".5" stopColor={color} stopOpacity=".37" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        ))}
        <path id="sm-edge" d="M64 66 Q320 22 576 66" />
        <g id="sm-stack">
          <rect width="23" height="40" rx="4" fill="#0c0b1e" stroke="#ffffff55" />
          {[6, 14, 22, 30].map((y) => (
            <path key={y} d={`M4 ${y} h15`} stroke="#393855" strokeWidth="4" />
          ))}
          <path d="M6 37 h11" stroke="#ded6ff" />
        </g>
        <g id="sm-meter">
          {[5, 10, 15, 7, 12, 5, 8, 16, 20, 12, 6, 11, 5, 8, 15, 10, 5].map((h, i) => (
            <rect key={i} x={i * 6} y={-h / 2} width="3" height={h} rx="1.5" />
          ))}
        </g>
      </defs>
      <use href="#sm-stack" transform="translate(41 24) rotate(10)" />
      <use href="#sm-stack" transform="translate(599 24) scale(-1 1) rotate(10)" />
      <path
        d="M64 66 L87 25 Q320 -17 553 25 L576 66 Q320 22 64 66Z"
        fill="url(#sm-platform)"
        stroke="url(#sm-rim)"
        strokeOpacity=".48"
      />
      <use href="#sm-meter" transform="translate(148 31) rotate(-4)" fill="#b996ff" />
      <use href="#sm-meter" transform="translate(492 31) scale(-1 1) rotate(-4)" fill="#9feeff" />
      <path d="M64 66 Q320 22 576 66 V77 Q320 33 64 77Z" fill="#100c2a" stroke="#4a3b82" />
      <use href="#sm-edge" y="6" stroke="url(#sm-rim)" fill="none" strokeWidth="2" strokeDasharray="2 5" />
      <use href="#sm-edge" stroke="url(#sm-rim)" fill="none" strokeWidth="9" className="sm-glow" />
      <use href="#sm-edge" stroke="url(#sm-rim)" fill="none" strokeWidth="2.5" />
      <g className="sm-rig">
        {[82, 128, 174, 220, 420, 466, 512, 558].map((x, index) => (
          <g key={x} transform={`translate(${x} ${44 + 22 * ((x - 320) / 256) ** 2})`}>
            <path
              d="M-2 0 L-37 49 H37 L2 0 Z"
              fill={`url(#sm-beam-${index < 4 ? 0 : 1})`}
              style={{ animationDelay: `-${index * 1.3}s` }}
            />
            <ellipse rx="4" ry="2.25" fill="#fff" />
          </g>
        ))}
      </g>
      <text
        x="323"
        y="31"
        fill="#f1edff"
        textAnchor="middle"
        fontWeight="700"
        fontSize="19"
        letterSpacing="6"
      >
        STAGE
      </text>
    </svg>
  )
}

function Seat({ seat, selected, busy, onChoose, tabStop, onFocus }) {
  const state = selected ? 'selected' : seat.status
  const blocked = state === 'held' || state === 'booked'
  const description = `${seat.id} · ${money(seat.price)}`
  return (
    <button
      type="button"
      className={`sm-seat sm-${state}`}
      disabled={blocked || busy}
      tabIndex={tabStop ? 0 : -1}
      onFocus={() => onFocus(seat.id)}
      aria-label={`${description} · ${seat.category} · ${seatStates[state]}${state === 'mine' ? ' · Resume payment' : ''}`}
      aria-pressed={selected}
      onClick={() => onChoose(seat)}
    >
      <span className="sm-surface">{state === 'booked' ? <X size={12} /> : seat.number}</span>
      <span className="sm-tooltip" aria-hidden="true">
        {seat.id} · {seat.category}
        <small>
          {money(seat.price)} · {state === 'mine' ? 'Resume payment' : seatStates[state]}
        </small>
      </span>
    </button>
  )
}

function Venue({ seats, selection, busy, onChoose, zoom }) {
  const viewport = useRef(null)
  const lastZoom = useRef(1)
  const [cursor, setCursor] = useState(null)
  const enabled = seats.filter((s) => s.status === 'mine' || s.status === 'available')
  const tabStop = enabled.find((s) => s.id === cursor) || enabled[0]
  useLayoutEffect(() => {
    // Keep the same part of the venue in view as the diagram grows or shrinks.
    const el = viewport.current
    const center = el.clientWidth / 2
    el.scrollLeft = ((el.scrollLeft + center) * zoom) / lastZoom.current - center
    lastZoom.current = zoom
  }, [zoom])

  // Keep all 120 seats reachable without trapping keyboard users in 120 tab stops.
  function moveFocus(e) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -12, ArrowDown: 12 }[e.key]
    if (!step || e.altKey || e.metaKey || e.ctrlKey) return
    const buttons = [...viewport.current.querySelectorAll('.sm-seat')]
    const current = buttons.indexOf(e.target)
    if (current < 0) return
    e.preventDefault()
    for (let next = current + step; buttons[next]; next += step) {
      if (!buttons[next].disabled) {
        buttons[next].focus()
        break
      }
    }
  }

  const tiers = groupedSeats(seats, 'category')
  return (
    <section className="sm-venue" aria-label="Seat map">
      <div className="sm-legend">
        {Object.entries(seatStates).map(([state, label]) => (
          <span key={state} className={`sm-${state}`}>
            <i className="sm-surface">{state === 'booked' && <X size={10} />}</i>
            {label}
          </span>
        ))}
      </div>
      <div
        className="sm-viewport"
        ref={viewport}
        role="group"
        aria-label="Use the arrow keys to move between seats"
        onKeyDown={moveFocus}
      >
        <div className="sm-diagram" style={{ '--sm-scale': zoom }}>
          <Stage />
          {tiers.map(([category, seats]) => (
            <div className="sm-tier" role="group" aria-label={category} key={category}>
              <h2>
                <strong>{category}</strong> <span>{money(seats[0].price)}</span>
              </h2>
              {groupedSeats(seats, 'row').map(([row, rowSeats]) => (
                <div className="sm-row" key={row} role="group" aria-label={`Row ${row}`}>
                  <span>{row}</span>
                  {rowSeats.map((seat) => (
                    <Seat
                      key={seat.id}
                      seat={seat}
                      selected={selection.includes(seat.id)}
                      tabStop={seat === tabStop}
                      onFocus={setCursor}
                      busy={busy}
                      onChoose={onChoose}
                    />
                  ))}
                  <span aria-hidden="true">{row}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function Summary({ concert, chosen, subtotal, fee, busy, remove, submit, close }) {
  return (
    <div className="sm-summary">
      <div className="sm-summary-heading">
        <h2>Booking summary</h2>
        {close && (
          <button type="button" aria-label="Close summary" onClick={close}>
            <X size={20} />
          </button>
        )}
      </div>
      <div className="sm-event">
        <img src={concert.artwork} alt="" />
        <div>
          <h3>{concert.name}</h3>
          <p>
            {eventDate(concert.startsAt)} · {eventTime(concert.startsAt)}
          </p>
          <p>
            <MapPin size={13} />
            {concert.venue}, {concert.city}
          </p>
        </div>
      </div>
      <div className="sm-order">
        <div className="sm-line sm-order-heading">
          <strong>Selected seats</strong>
          <span>
            {chosen.length} / {LIMIT}
          </span>
        </div>
        {!chosen.length && (
          <div className="sm-placeholder">
            <Ticket size={30} strokeWidth={1.5} />
            Choose up to six seats on the map
          </div>
        )}
        <AnimatePresence initial={false}>
          {chosen.map((s) => (
            <motion.div
              className="sm-line sm-item"
              key={s.id}
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }}
            >
              <b>{s.id}</b> {s.category}
              <span>{money(s.price)}</span>
              <button
                type="button"
                aria-label={`Remove seat ${s.id}`}
                onClick={() => remove(s)}
                disabled={busy}
              >
                <X size={15} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
        {chosen.length > 0 && <SeatPreview seats={chosen} concert={concert} disabled={busy} />}
      </div>
      <div className="sm-line sm-charge">
        <span>Subtotal</span>
        {money(subtotal)}
      </div>
      <div className="sm-line sm-charge">
        <span>Convenience fee (5%)</span>
        {money(fee)}
      </div>
      <div className="sm-summary-actions">
        <div className="sm-line sm-total">
          <strong>Total</strong>
          <strong>{money(subtotal + fee)}</strong>
        </div>
        {submit}
      </div>
      <p className="sm-hint">
        <Clock3 size={14} /> Seats held for 5 minutes at checkout
      </p>
    </div>
  )
}

function SeatPicker({ id }) {
  const navigate = useNavigate()
  const { toast, seatNotice } = useSession()
  const [{ snapshot, selection, notice }, setMap] = useState({ selection: [] })
  const [busy, setBusy] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState(null)
  const [retry, setRetry] = useState(0)
  const sheet = useRef(null)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (notice) sheet.current?.close()
  }, [notice])

  useEffect(() => {
    if (busy) return
    const controller = new AbortController()
    const { signal } = controller
    let timer
    async function poll() {
      try {
        const data = await api(`/concerts/${encodeURIComponent(id)}/seats`, { signal })
        if (signal.aborted) return
        setMap((prev) => reconcile(prev, data))
        setError(null)
      } catch (err) {
        if (signal.aborted) return
        setError(err)
        if ([401, 404].includes(err.status)) return
      }
      timer = setTimeout(poll, 2500)
    }
    poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [busy, id, retry])

  if (!snapshot)
    return (
      <Loading
        error={error}
        retry={() => {
          setError(null)
          setRetry((n) => n + 1)
        }}
      />
    )
  if (snapshot.serverTime >= snapshot.concert.startsAt) {
    return <Loading error={{ status: 404, message: 'This concert has started. Ticket sales are closed.' }} />
  }

  const { concert, seats } = snapshot
  const chosen = seats.filter((s) => selection.includes(s.id))
  const holds = groupedSeats(
    seats.filter((s) => s.status === 'mine'),
    'holdId',
  )
  const subtotal = chosen.reduce((sum, s) => sum + s.price, 0)
  const fee = Math.round((subtotal * 5) / 100)

  function choose(seat) {
    if (busy) return
    if (seat.status === 'mine') return navigate(`/checkout/${seat.holdId}`)
    if (seat.status !== 'available') return
    const removing = selection.includes(seat.id)
    if (!removing && selection.length >= LIMIT) {
      toast('Six-seat limit reached. Remove a seat to add another.')
      return
    }
    setMap((prev) => ({
      ...prev,
      notice: '',
      selection: removing ? prev.selection.filter((s) => s !== seat.id) : [...prev.selection, seat.id],
    }))
  }

  async function reserve() {
    if (request.current || !selection.length) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const hold = await api('/holds', {
        method: 'POST',
        body: { concertId: id, seatIds: selection },
        signal: controller.signal,
      })
      if (!controller.signal.aborted) navigate(`/checkout/${hold.id}`)
    } catch (err) {
      if (controller.signal.aborted) return
      sheet.current?.close()
      setMap((prev) => ({
        ...prev,
        notice:
          err.status === 409
            ? 'Someone just reserved a seat you chose. No seats were held for you. Check the updated map.'
            : 'Couldn’t confirm your hold. Check your seats before trying again.',
      }))
      request.current = null
      setBusy(false)
      // Request a fresh snapshot even when React batches both busy updates.
      setRetry((n) => n + 1)
    }
  }

  const submit = (
    <button className="btn btn-primary sm-continue" onClick={reserve} disabled={busy || !chosen.length}>
      {busy ? (
        <>
          <LoaderCircle className="sm-spin" size={16} /> Holding seats…
        </>
      ) : (
        <>
          Continue to Payment <ArrowRight size={17} />
        </>
      )}
    </button>
  )
  const order = { concert, chosen, subtotal, fee, busy, remove: choose, submit }

  return (
    <div className="container sm-page">
      <div className="sm-heading">
        <Link to={`/concerts/${concert.id}`} aria-label="Back to concert" className="sm-back">
          <ArrowLeft size={21} />
        </Link>
        <div>
          <h1>Select your seats</h1>
          <p>
            {concert.name} · {eventDate(concert.startsAt)}
          </p>
        </div>
        <span className={`sm-live ${error ? 'sm-offline' : ''}`}>
          {error ? 'Reconnecting…' : `${concert.availableSeats} available`}
        </span>
        <div className="sm-zoom" aria-label="Seat map zoom" role="group">
          <button aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => z - 0.25)}>
            <Minus size={15} />
          </button>
          <span>{zoom * 100}%</span>
          <button aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((z) => z + 0.25)}>
            <Plus size={15} />
          </button>
          <button aria-label="Reset zoom" title="Reset zoom" disabled={zoom === 1} onClick={() => setZoom(1)}>
            <RotateCcw size={14} />
          </button>
        </div>
      </div>

      {seatNotice}
      {notice && (
        <div className="sm-message" role="alert">
          <CircleAlert size={17} /> {notice}
          <button aria-label="Dismiss" onClick={() => setMap((prev) => ({ ...prev, notice: '' }))}>
            <X size={15} />
          </button>
        </div>
      )}
      {holds.map(([holdId, items]) => (
        <Link className="sm-message sm-hold" key={holdId} to={`/checkout/${holdId}`}>
          <Clock3 size={17} /> Holding {items.map((s) => s.id).join(', ')} for you
          <strong>
            Resume payment <ArrowRight size={15} />
          </strong>
        </Link>
      ))}

      <div className="sm-layout">
        <Venue seats={seats} selection={selection} busy={busy} onChoose={choose} zoom={zoom} />
        <aside className="sm-desktop-summary">
          <Summary {...order} />
        </aside>
      </div>
      <div className="sm-mobile-bar">
        <button
          className="sm-view-summary"
          aria-label="View booking summary"
          aria-haspopup="dialog"
          onClick={() => sheet.current.showModal()}
        >
          <span aria-live="polite">
            Summary ({chosen.length}) <ChevronUp size={14} />
          </span>
          <strong>{money(subtotal + fee)}</strong>
        </button>
        {submit}
      </div>
      <dialog
        className="sm-sheet"
        ref={sheet}
        aria-label="Booking summary"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.target.close()
        }}
      >
        <Summary {...order} close={() => sheet.current.close()} />
      </dialog>
    </div>
  )
}

export default function Seats() {
  const { id } = useParams()
  return <SeatPicker id={id} key={id} />
}
