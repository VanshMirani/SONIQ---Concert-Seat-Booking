import { useState, useEffect } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { ArrowLeft, ArrowRight, Check, Download, Home, Ticket, TicketCheck, Tickets } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useResource, money, eventDate, eventTime, Logo, Loading, EventInfo, isPast } from './shared.jsx'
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

export function DigitalTicket() {
  const { id } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { data: booking, ...request } = useResource('/bookings/' + encodeURIComponent(id))
  const celebrate = location.state?.success
  useEffect(() => {
    if (!booking || !location.state?.print) return
    const timer = setTimeout(() => {
      // Consume the one-time download action so reload and Forward won't print again.
      navigate(location.pathname, { replace: true })
      window.print()
    }, 450)
    return () => clearTimeout(timer)
  }, [booking, location.pathname, location.state, navigate])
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
        <h1 className="ticket-heading">Your ticket</h1>
      )}
      <motion.article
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
              <dt>Seats ({seats.length})</dt>
              <dd>
                {ticketSeatGroups(seats).map((group) => (
                  <span key={group}>{group}</span>
                ))}
              </dd>
            </div>
            <div>
              <dt>Ticket holder</dt>
              <dd>{user.name}</dd>
            </div>
            <div>
              <dt>Total · {methodName(booking.method)}</dt>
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
          <QRCodeSVG
            className="ticket-qr"
            value={booking.id}
            size={154}
            level="M"
            marginSize={4}
            title="Booking reference QR code"
          />
          <small>Booking ID</small>
          <b>{booking.id}</b>
        </div>
      </motion.article>
      <div className="ticket-actions">
        <button className="btn btn-primary" onClick={() => window.print()}>
          <Download />
          Download Ticket
        </button>
        <Link to="/bookings" className="btn btn-outline">
          <Tickets />
          View My Bookings
        </Link>
        <Link to="/" className="btn text-link">
          <Home />
          Back to Home
        </Link>
      </div>
      <p className="print-tip">Choose “Save as PDF” in the print dialog to keep a copy.</p>
    </section>
  )
}

export function Bookings() {
  const { data, ...request } = useResource('/bookings')
  const [tab, setTab] = useState('Upcoming')
  if (!data) return <Loading {...request} />
  const rows = data.filter((b) => tab === 'All bookings' || isPast(b.concert) === (tab === 'Past'))
  if (tab === 'Upcoming') rows.sort((a, b) => a.concert.startsAt - b.concert.startsAt)
  return (
    <section className="container inner-page history">
      <h1>My Bookings</h1>
      <div className="tabs" role="group" aria-label="Booking history">
        {['Upcoming', 'Past', 'All bookings'].map((item) => (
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
              <p className="reference">{b.id}</p>
              <h2>{b.concert.name}</h2>
              <EventInfo concert={b.concert} />
              <p className="booked-seats">{ticketSeatGroups(b.seats).join('  /  ')}</p>
            </div>
            <div className="history-actions">
              <div>
                {money(b.total)} <Paid booking={b} />
              </div>
              <Link className="btn btn-primary" to={'/bookings/' + b.id}>
                View Ticket
                <ArrowRight />
              </Link>
              <Link className="text-link" to={'/bookings/' + b.id} state={{ print: true }}>
                <Download />
                Download Ticket
              </Link>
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
