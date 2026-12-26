import { useState, useEffect } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { ArrowLeft, ArrowRight, Check, Download, Home, Ticket, TicketCheck, Tickets } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import {
  api,
  useSession,
  useResource,
  money,
  eventDate,
  eventTime,
  Logo,
  Loading,
  EventInfo,
  isPast,
} from './shared.jsx'
import { methodName } from './Checkout.jsx'

function ticketSeatGroups(seats) {
  return [...new Set(seats.map((s) => s.category))].map((category) => {
    const labels = seats.filter((s) => s.category === category).map((s) => s.id)
    return category + ' · ' + labels.join(', ')
  })
}

function TicketWave() {
  return (
    <svg
      viewBox="0 0 53 32"
      width="53"
      height="32"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    >
      <path d="M2 15v2 M7 12v8 M12 10v12 M17 13v6 M22 8v16 M27 3v26 M32 9v14 M37 7v18 M42 13v6 M47 11v10 M52 15v2" />
    </svg>
  )
}

function Paid({ booking }) {
  return (
    <span className="paid">
      <Check />
      {booking.paymentStatus === 'paid' ? 'Paid' : booking.paymentStatus}
    </span>
  )
}

function Confetti() {
  return (
    <div className="confetti" aria-hidden>
      {Array.from({ length: 52 }, (_, i) => (
        <i
          key={i}
          style={{
            left: ((i * 43) % 100) + '%',
            background: ['#8b5cf6', '#22d3ee', '#ec4899', '#d8c7ff'][i % 4],
            animationDelay: ((i * 127) % 820) + 'ms',
            animationDuration: 1700 + ((i * 53) % 1200) + 'ms',
          }}
        />
      ))}
    </div>
  )
}

function Cancellation({ booking, onChange }) {
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const { toast } = useSession()
  const { cancellation, refund, status } = booking
  async function cancel() {
    if (busy) return
    setBusy(true)
    try {
      const result = await api('/bookings/' + booking.id + '/cancel', { method: 'POST', body: {} })
      setReview(false)
      onChange(result)
      toast('Booking cancelled. The tickets have been invalidated.')
    } catch (e) {
      toast(e.message, 'error')
    } finally {
      setBusy(false)
    }
  }
  if (status === 'cancelled')
    return (
      <div className="ticket-policy">
        Cancelled · {eventDate(booking.cancelledAt)}{' '}
        {refund ? ' · ' + money(refund.amount) + ' refund ' + refund.status : ' · No refund due'}{' '}
        {refund?.reference && <p>Refund reference {refund.reference}</p>}
      </div>
    )
  if (!cancellation.eligible)
    return <p className="ticket-policy">This booking is no longer eligible for cancellation.</p>
  return (
    <div className="ticket-policy">
      {!review ? (
        <>
          <span>
            Cancel before {eventDate(cancellation.deadline)} · {eventTime(cancellation.deadline)} IST
          </span>
          <button className="text-link" onClick={() => setReview(true)}>
            Cancel booking
          </button>
        </>
      ) : (
        <>
          <h3>
            Cancel all {booking.seats.length} {booking.seats.length === 1 ? 'ticket' : 'tickets'}?
          </h3>
          <p>All entry codes will stop working. Released seats can be booked by others.</p>
          <div>
            <b>Refundable {money(cancellation.refundable)}</b> · Non-refundable{' '}
            {money(cancellation.nonRefundable)}
          </div>
          <div className="cancel-controls">
            <button className="btn btn-outline" disabled={busy} onClick={() => setReview(false)}>
              Keep tickets
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={cancel}>
              {busy ? 'Cancelling…' : 'Confirm cancellation'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
export function DigitalTicket() {
  const { id } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { data, ...request } = useResource('/bookings/' + encodeURIComponent(id), 5000)
  const [cancelled, setCancelled] = useState(null)
  // A completed cancellation must take precedence over any older GET in flight.
  const booking = cancelled && data?.status !== 'cancelled' ? cancelled : data
  const active = booking?.status === 'confirmed'
  const celebrate = active && location.state?.success
  useEffect(() => {
    if (!active || !location.state?.print) return
    const timer = setTimeout(() => {
      // Consume the one-time download action so reload and Forward won't print again.
      navigate(location.pathname, { replace: true })
      window.print()
    }, 450)
    return () => clearTimeout(timer)
  }, [active, booking, location.pathname, location.state, navigate])
  if (!booking) return <Loading {...request} />
  const { concert, seats, user } = booking
  return (
    <section className="container inner-page confirmation">
      {celebrate ? (
        <div className="confirm-message" role="status">
          <Confetti />
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: 'spring', stiffness: 270, damping: 17 }}
          >
            <Check />
          </motion.span>
          <h1>Booking confirmed!</h1>
          <p>Your digital ticket is ready, {user.name.split(' ')[0]}.</p>
        </div>
      ) : (
        <h1 className="ticket-heading">
          {active ? (seats.length > 1 ? 'Your tickets' : 'Your ticket') : 'Booking cancelled'}
        </h1>
      )}
      {seats.map((seat) => (
        <motion.article
          key={seat.id}
          className="ticket"
          whileHover={{ rotateX: 1, rotateY: -1 }}
          style={{ transformPerspective: 850 }}
        >
          <div className="ticket-main">
            <div
              className="ticket-cover"
              style={{
                backgroundImage: 'url(' + concert.artwork + ')',
              }}
            >
              <Logo />
              <h2>{concert.name}</h2>
              <p>{concert.performer}</p>
            </div>
            <dl>
              <div>
                <dt>Date and time</dt>
                <dd>
                  {eventDate(concert.startsAt)} · {eventTime(concert.startsAt)} IST
                </dd>
              </div>
              <div>
                <dt>Venue</dt>
                <dd>
                  {concert.venue}, {concert.city}
                </dd>
              </div>
              <div className="ticket-seats">
                <dt>Seat</dt>
                <dd>
                  <span>
                    {seat.category} · {seat.id}
                  </span>
                  {seat.checkedInAt && ' · Checked in'}
                </dd>
              </div>
              <div>
                <dt>Ticket holder</dt>
                <dd>{user.name}</dd>
              </div>
              <div>
                <dt>Order total · {methodName(booking.method) || booking.method}</dt>
                <dd>
                  {money(booking.total)} <Paid booking={booking} />
                </dd>
              </div>
            </dl>
          </div>
          <div className="ticket-stub">
            <div className="ticket-seal" aria-hidden="true">
              <TicketWave />
              <TicketCheck size={30} />
              <TicketWave />
            </div>
            {active && seat.ticketCode && !seat.checkedInAt ? (
              <QRCodeSVG
                className="ticket-qr"
                value={seat.ticketCode}
                size={154}
                level="M"
                marginSize={4}
                title={'Entry code for seat ' + seat.id}
              />
            ) : (
              <b>{active ? 'Checked in' : 'Cancelled'}</b>
            )}
            {seat.ticketCode && !seat.checkedInAt && <code>{seat.ticketCode}</code>}
            <small>Booking ID</small>
            <b>{booking.id}</b>
          </div>
        </motion.article>
      ))}
      <div className="ticket-policy">
        <b>
          {booking.receipt.provider === 'razorpay' ? 'Razorpay Test Mode' : 'Simulated payment'} ·{' '}
          {booking.paymentStatus}
        </b>
        <span>
          Receipt {booking.receipt.reference} · {eventDate(booking.receipt.paidAt)}{' '}
          {eventTime(booking.receipt.paidAt)} IST
        </span>
        <span>
          Tickets {money(booking.subtotal)} + fee {money(booking.fee)} = {money(booking.total)}
        </span>
      </div>
      <div className="ticket-actions">
        {active && (
          <button className="btn btn-primary" onClick={() => window.print()}>
            <Download />
            Download Ticket
          </button>
        )}
        <Link to="/bookings" className="btn btn-outline">
          <Tickets />
          View My Bookings
        </Link>
        <Link to="/" className="btn text-link">
          <Home />
          Back to Home
        </Link>
      </div>
      {active && <p className="print-tip">Choose “Save as PDF” for a copy. Each QR admits one attendee.</p>}
      <Cancellation booking={booking} onChange={setCancelled} />
    </section>
  )
}

export function Bookings() {
  const { data, ...request } = useResource('/bookings', 15000)
  const [tab, setTab] = useState('Upcoming')
  if (!data) return <Loading {...request} />
  const rows = data.filter(
    (b) =>
      tab === 'All bookings' ||
      (b.status === 'cancelled' ? tab === 'Cancelled' : isPast(b.concert) === (tab === 'Past')),
  )
  if (tab === 'Upcoming') rows.sort((a, b) => a.concert.startsAt - b.concert.startsAt)
  return (
    <section className="container inner-page history">
      <h1>My Bookings</h1>
      <div className="tabs" role="group" aria-label="Booking history">
        {['Upcoming', 'Past', 'Cancelled', 'All bookings'].map((item) => (
          <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </div>
      {!rows.length ? (
        <section className="empty surface">
          <div className="empty-icon">
            <Ticket />
          </div>
          <h2>{tab === 'All bookings' ? 'No bookings yet' : 'No ' + tab.toLowerCase() + ' bookings'}</h2>
          <p>
            {tab === 'Past'
              ? 'Tickets move here after the show.'
              : 'Pick a show and choose your seats to get started.'}
          </p>
          <Link to="/concerts" className="btn btn-primary">
            Explore Concerts
            <ArrowRight />
          </Link>
        </section>
      ) : (
        rows.map((b) => (
          <article key={b.id} className="surface history-item">
            <img src={b.concert.artwork} alt="" />
            <div>
              <p className="reference">
                {b.id} {b.status === 'cancelled' && ' · Cancelled'}
              </p>
              <h2>{b.concert.name}</h2>
              <EventInfo concert={b.concert} />
              <p className="booked-seats">{ticketSeatGroups(b.seats).join('  /  ')}</p>
            </div>
            <div className="history-actions">
              <div>
                {money(b.total)} <Paid booking={b} />
              </div>
              <Link className="btn btn-primary" to={'/bookings/' + b.id}>
                {b.status === 'cancelled' ? 'View details' : 'View Ticket'}
                <ArrowRight />
              </Link>
              {b.status !== 'cancelled' && (
                <Link className="text-link" to={'/bookings/' + b.id} state={{ print: true }}>
                  <Download />
                  Download Ticket
                </Link>
              )}
            </div>
          </article>
        ))
      )}
      <Link to="/" className="text-link">
        <ArrowLeft />
        Back to Home
      </Link>
    </section>
  )
}
