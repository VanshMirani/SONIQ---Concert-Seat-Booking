import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Check,
  Clock3,
  CreditCard,
  Landmark,
  MapPin,
  AlertCircle,
  ShieldCheck,
  Smartphone,
  LoaderCircle,
  UserRound,
} from 'lucide-react'
import { api, useSession, Loading, money, eventDate, eventTime } from './shared.jsx'

import { payTestOrder } from './razorpay.js'
const methods = [
  ['upi', Smartphone, 'UPI'],
  ['card', CreditCard, 'Card'],
  ['netbanking', Landmark, 'Net Banking'],
]
export const methodName = (id) => methods.find(([value]) => value === id)?.[2]
const HOLD_SECONDS = 5 * 60

function Countdown({ hold, verify }) {
  const [seconds, setSeconds] = useState(() =>
    Math.max(0, Math.ceil((hold.expiresAt - hold.serverTime) / 1000)),
  )
  useEffect(() => {
    let checked = false
    function tick() {
      const elapsed = performance.now() - hold.received
      const left = Math.max(0, Math.ceil((hold.expiresAt - hold.serverTime - elapsed) / 1000))
      setSeconds(left)
      if (left === 0 && !checked) {
        checked = true
        verify()
      }
    }
    tick()
    const interval = setInterval(tick, 250)
    return () => clearInterval(interval)
  }, [hold, verify])
  const urgent = seconds < 60
  return (
    <div className={'countdown ' + (urgent ? 'ending' : '')}>
      <svg className="hold-ring" viewBox="0 0 36 36" fill="none" stroke="currentColor" aria-hidden="true">
        <circle cx="18" cy="18" r="15" strokeWidth="3" opacity=".18" />
        <circle
          cx="18"
          cy="18"
          r="15"
          strokeWidth="3"
          strokeLinecap="round"
          pathLength={HOLD_SECONDS}
          strokeDasharray={HOLD_SECONDS}
          strokeDashoffset={Math.max(0, HOLD_SECONDS - seconds)}
          transform="rotate(-90 18 18)"
        />
        <path d="M18 10v8l5 3" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>Seats held for</span>
      <span className="checkout-announcement" role="status">
        {urgent && 'Less than a minute remains to complete payment.'}
      </span>
      <strong role="timer">
        {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
      </strong>
    </div>
  )
}

export default function Checkout() {
  const { holdId } = useParams()
  const navigate = useNavigate()
  const { user, toast } = useSession()
  const [hold, setHold] = useState(null)
  const [error, setError] = useState(null)
  const [action, setAction] = useState('')
  const [notice, setNotice] = useState('')
  const [method, setMethod] = useState('upi')
  const [attempt, setAttempt] = useState(0)
  const pending = useRef(false)
  const gatewayRequest = useRef(null)
  const alive = useRef(true)
  const verify = useRef(null)
  const path = '/holds/' + encodeURIComponent(holdId)

  useEffect(() => {
    alive.current = true
    let closed = false
    let checking = false
    async function refresh() {
      if ((pending.current && !gatewayRequest.current) || checking || closed) return
      checking = true
      try {
        const current = await api(path)
        if (closed || (pending.current && !gatewayRequest.current)) return
        if (current.paymentStatus === 'refund_requested') {
          toast('Seats could not be issued. A full refund was requested. See My Profile for updates.', 'info')
          navigate('/profile', { replace: true })
        } else if (current.status === 'confirmed') {
          navigate('/bookings/' + current.bookingId, { replace: true })
        } else if (current.status !== 'active') {
          toast(
            current.status === 'expired'
              ? 'Your hold expired. Choose seats again to continue.'
              : 'Your hold has been released.',
            'info',
          )
          navigate('/concerts/' + current.concert.id + '/seats', { replace: true })
        } else {
          setError(null)
          setHold({ ...current, received: performance.now() })
        }
      } catch (err) {
        if (!closed && !pending.current) setError(err)
      } finally {
        checking = false
      }
    }
    verify.current = refresh
    refresh()
    const interval = setInterval(refresh, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      closed = true
      alive.current = false
      gatewayRequest.current?.abort()
      clearInterval(interval)
      window.removeEventListener('focus', refresh)
    }
  }, [path, attempt, navigate, toast])

  async function submit(outcome) {
    if (pending.current || hold.paymentStatus === 'pending') return
    pending.current = true
    setAction(outcome)
    setNotice('')
    try {
      if (outcome === 'cancel') {
        await api(path, { method: 'DELETE' })
        if (!alive.current) return
        toast('Booking cancelled. Your seats have been released.')
        navigate('/concerts/' + hold.concert.id + '/seats', { replace: true })
        return
      }
      if (hold.paymentMode === 'razorpay') {
        const controller = new AbortController()
        gatewayRequest.current = controller
        const result = await payTestOrder(hold, user, controller.signal)
        if (!alive.current) return
        if (result.status === 'pending') {
          setHold((current) => ({ ...current, paymentStatus: 'pending' }))
          pending.current = false
          gatewayRequest.current = null
          setAction('')
          verify.current()
          return
        }
        if (result.status === 'refund_requested') {
          toast('Seats could not be issued. A full refund was requested. See My Profile for updates.', 'info')
          navigate('/profile', { replace: true })
          return
        }
        navigate('/bookings/' + result.id, { replace: true, state: { success: true } })
        return
      }
      // Reuse the success key even after a lost response or full reload.
      const body = {
        holdId,
        amount: hold.total,
        outcome,
        method,
        idempotencyKey: outcome === 'success' ? 'pay-' + holdId : crypto.randomUUID(),
      }
      const [result] = await Promise.allSettled([
        api('/payments/confirm', { method: 'POST', body }),
        new Promise((resolve) => setTimeout(resolve, 850)),
      ])
      if (!alive.current) return
      if (result.status === 'rejected') throw result.reason
      navigate('/bookings/' + result.value.id, { replace: true, state: { success: true } })
    } catch (err) {
      if (!alive.current) return
      setNotice(
        err.status === 402
          ? 'Payment failed. No charge was made. You can retry while your seats are held.'
          : err.message,
      )
      gatewayRequest.current = null
      pending.current = false
      setAction('')
      verify.current()
    }
  }
  if (!hold)
    return (
      <Loading
        error={error}
        retry={() => {
          setError(null)
          setAttempt((n) => n + 1)
        }}
      />
    )
  const { concert, seats, subtotal, fee, total } = hold
  const awaitingCapture = hold.paymentStatus === 'pending'
  const disabled = !!action || awaitingCapture
  return (
    <section className="container inner-page checkout">
      <div className="heading-row">
        <h1>Checkout</h1>
        <Countdown hold={hold} verify={verify.current} />
      </div>
      <div className="checkout-grid">
        <div className="checkout-main">
          <section className="surface contact">
            <h2>
              <UserRound /> Contact details
            </h2>
            <div className="contact-data">
              <div>
                <small>Name</small>
                {user.name}
              </div>
              <div>
                <small>Email</small>
                {user.email}
              </div>
              <div>
                <small>Mobile</small>
                {user.phone || 'Not added'}
              </div>
            </div>
          </section>
          <section className="surface pay">
            <h2>
              <CreditCard /> Payment method
            </h2>
            {hold.paymentMode === 'razorpay' ? (
              <p className="demo-hint">
                <ShieldCheck /> Razorpay Test Mode · Use test details only. No real charges.
              </p>
            ) : (
              <>
                <div className="methods" role="group" aria-label="Payment method">
                  {methods.map(([id, Icon, label]) => (
                    <button
                      key={id}
                      onClick={() => setMethod(id)}
                      disabled={disabled}
                      aria-pressed={method === id}
                    >
                      <Icon />
                      {label}
                      <span>{method === id && <Check size={13} />}</span>
                    </button>
                  ))}
                </div>
                <p className="demo-hint">
                  <ShieldCheck />
                  Demo payment only. No banking details or real charges.
                </p>
              </>
            )}
            {awaitingCapture && (
              <p role="status" className="demo-hint">
                Awaiting payment capture. We’ll update this reservation automatically.
              </p>
            )}
            {(notice || error) && (
              <p className="payment-error" role="alert">
                <AlertCircle />
                {notice || 'Could not refresh the reservation. Reconnecting…'}
              </p>
            )}
            <span className="checkout-announcement" role="status">
              {action === 'cancel'
                ? 'Releasing seats…'
                : action &&
                  (hold.paymentMode === 'razorpay'
                    ? 'Processing Razorpay test payment…'
                    : 'Processing demo payment via ' + methodName(method) + '…')}
            </span>
            <div className="pay-buttons" aria-busy={disabled}>
              <button
                className="btn btn-primary"
                aria-busy={action === 'success' || awaitingCapture}
                disabled={disabled}
                onClick={() => submit('success')}
              >
                {action === 'success' || awaitingCapture ? (
                  <>
                    <LoaderCircle className="rotate" />
                    {awaitingCapture ? 'Verifying test payment…' : 'Processing payment…'}
                  </>
                ) : (
                  <>
                    {hold.paymentMode === 'razorpay'
                      ? 'Pay with Razorpay (test)'
                      : 'Simulate Successful Payment'}{' '}
                    · {money(total)}
                  </>
                )}
              </button>
              {hold.paymentMode !== 'razorpay' && (
                <button
                  className="btn btn-outline"
                  aria-busy={action === 'failed'}
                  disabled={disabled}
                  onClick={() => submit('failed')}
                >
                  {action === 'failed' ? (
                    <>
                      <LoaderCircle className="rotate" />
                      Processing payment…
                    </>
                  ) : (
                    'Simulate Failed Payment'
                  )}
                </button>
              )}
              <button className="cancel" disabled={disabled} onClick={() => submit('cancel')}>
                {action === 'cancel' ? 'Releasing seats…' : 'Cancel Booking'}
              </button>
            </div>
          </section>
        </div>
        <aside className="surface order">
          <Link className="order-show" to={'/concerts/' + concert.id}>
            <img src={concert.artwork} alt="" />
            <div>
              <h2>{concert.name}</h2>
              <p>
                <Clock3 />
                {eventDate(concert.startsAt)} · {eventTime(concert.startsAt)}
              </p>
              <p>
                <MapPin />
                {concert.venue}, {concert.city}
              </p>
            </div>
          </Link>
          <h3>
            Order summary{' '}
            <span>
              ({seats.length} {seats.length === 1 ? 'seat' : 'seats'})
            </span>
          </h3>
          {seats.map((s) => (
            <div className="line order-seat" key={s.id}>
              <span>
                <strong>{s.id}</strong> {s.category}
              </span>
              <b>{money(s.price)}</b>
            </div>
          ))}
          <hr />
          <div className="line">
            <span>Subtotal</span>
            <b>{money(subtotal)}</b>
          </div>
          <div className="line">
            <span>Convenience fee (5%)</span>
            <b>{money(fee)}</b>
          </div>
          <hr />
          <div className="line total">
            <b>Total payable</b>
            <strong>{money(total)}</strong>
          </div>
        </aside>
      </div>
    </section>
  )
}
