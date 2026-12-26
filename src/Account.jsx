import { startTransition, useState } from 'react'
import { Link, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { ArrowRight, CircleCheck, LockKeyhole, Mail, Ticket, Heart, ArrowLeft, UserRound } from 'lucide-react'
import { api, useSession, initials, Logo, money, useResource, Loading, eventDate } from './shared.jsx'
import './account.css'

const modes = {
  login: ['Welcome back', 'Sign in to pick up where you left off.', 'Sign in'],
  signup: ['Join SONIQ', 'Save concerts and keep your tickets together.', 'Create account'],
  'forgot-password': [
    'Forgot password?',
    'Enter your email to request a private reset link.',
    'Send reset link',
  ],
  'reset-password': ['New password', 'Choose a new password for your account.', 'Reset password'],
}

function NameField({ name }) {
  return (
    <label>
      Full name
      <input
        name="name"
        required
        minLength={2}
        maxLength={70}
        autoComplete="name"
        defaultValue={name}
        placeholder="Your full name"
      />
    </label>
  )
}
export function Account({ page }) {
  const { user, updateUser } = useSession()
  const { state, hash } = useLocation()
  const navigate = useNavigate()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [title, hint, button] = modes[page]
  const login = page === 'login'
  const reset = page === 'reset-password'
  const forgot = page === 'forgot-password'
  const next = /^\/(?![\\/])/.test(state?.from || '') ? state.from : '/'
  if (user && !reset && !forgot) return <Navigate to={next} replace />
  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    if (reset) fields.token = hash.slice(1)
    setPending(true)
    setError('')
    try {
      const result = await api('/auth/' + page, { method: 'POST', body: fields })
      if (forgot)
        setNotice(
          result.delivery === 'local'
            ? 'Local test mode. If this email is registered, run npm run recovery:link in a private terminal in the SONIQ folder. The link expires in 20 minutes. No email was sent.'
            : 'If this email is registered, a reset link will arrive shortly. It expires in 20 minutes.',
        )
      else if (reset)
        startTransition(() => {
          updateUser(null)
          navigate('/login', { replace: true, state: { reset: true } })
        })
      else
        startTransition(() => {
          updateUser(result.user)
          navigate(next, { replace: true, state: { seats: state?.seats } })
        })
    } catch (err) {
      setError(err.message)
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="container inner-page account-wrap">
      <div className="account-shell surface">
        <div className="account-art">
          <Logo />
          <div>
            <p className="eyebrow">SONIQ LIVE</p>
            <h2>
              Feel the music.
              <br />
              Own your seat.
            </h2>
          </div>
        </div>
        <div className="account-panel">
          <h1>{title}</h1>
          <p>{hint}</p>
          {notice ? (
            <div className="account-notice" role="status">
              <Mail />
              {notice}
            </div>
          ) : (
            <form className="account-form" onSubmit={submit}>
              {state?.reset && login && (
                <span role="status">Password changed. Sign in with your new password.</span>
              )}
              {page === 'signup' && <NameField />}
              {!reset && (
                <label>
                  Email address
                  <input
                    required
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    placeholder="you@example.com"
                  />
                </label>
              )}
              {!forgot && (
                <label>
                  Password
                  <input
                    name="password"
                    type="password"
                    required
                    minLength={login ? 1 : 12}
                    maxLength={128}
                    autoComplete={login ? 'current-password' : 'new-password'}
                    placeholder="Enter your password"
                  />
                  {!login && <small>12–128 characters with letters and numbers.</small>}
                </label>
              )}
              {login && (
                <Link className="text-link" to="/forgot-password">
                  Forgot password?
                </Link>
              )}
              {error && (
                <span className="account-error" role="alert">
                  {error}
                </span>
              )}
              <button className="btn btn-primary" disabled={pending}>
                {pending ? 'Please wait…' : button}
                <ArrowRight />
              </button>
            </form>
          )}
          {!forgot && !reset ? (
            <p>
              {login ? 'New to SONIQ?' : 'Have an account?'}{' '}
              <Link className="text-link" state={state} to={login ? '/signup' : '/login'}>
                {login ? 'Create account' : 'Sign in'}
              </Link>
            </p>
          ) : (
            <Link className="text-link" to="/login">
              <ArrowLeft /> Back to sign in
            </Link>
          )}
        </div>
      </div>
    </section>
  )
}

function Payments() {
  const { data, ...request } = useResource('/payments/history')
  if (!data) return <Loading {...request} />
  return (
    <section className="account-billing surface">
      <h2>Payment history</h2>
      {!data.length && <p>Your transactions will appear here after checkout.</p>}
      {data.map((p, i) => (
        <div key={i} className="account-payment">
          <div>
            {p.bookingId ? (
              <Link className="text-link" to={'/bookings/' + p.bookingId}>
                {p.bookingId}
              </Link>
            ) : (
              <strong>{p.paymentId || p.orderId}</strong>
            )}
            <p>
              {eventDate(p.createdAt)} · {p.status}
              {p.refundStatus && ' · Refund ' + p.refundStatus}
            </p>
          </div>
          <b>{money(p.amount)}</b>
        </div>
      ))}
    </section>
  )
}
export function Profile() {
  const { user, updateUser, toast } = useSession()
  const [busy, setBusy] = useState(false)
  async function save(e) {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.currentTarget))
    setBusy(true)
    try {
      const result = await api('/profile', { method: 'PATCH', body })
      updateUser(result.user)
      toast('Your profile has been updated.', 'success')
    } catch (err) {
      toast(err.message, 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="container inner-page profile-view">
      <h1>My Profile</h1>
      <div className="profile-grid">
        <aside className="surface">
          <span className="avatar">{initials(user.name)}</span>
          <h2>{user.name}</h2>
          <p>{user.email}</p>
          <span className="account-role">
            <CircleCheck size={15} />
            {user.role}
          </span>
          <Link to="/bookings">
            <Ticket /> My Bookings <ArrowRight />
          </Link>
          <Link to="/concerts?saved=1">
            <Heart /> Saved concerts <ArrowRight />
          </Link>
          <Link to="/forgot-password">
            <LockKeyhole /> Reset password <ArrowRight />
          </Link>
        </aside>
        <section className="surface">
          <h2>
            <UserRound size={22} /> Personal details
          </h2>
          <form onSubmit={save} className="account-form">
            <NameField name={user.name} />
            <label>
              Email address
              <input readOnly value={user.email} type="email" />
            </label>
            <label>
              Mobile number
              <input
                name="phone"
                type="tel"
                autoComplete="tel"
                defaultValue={user.phone}
                maxLength={24}
                placeholder="Optional"
              />
            </label>
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </form>
        </section>
      </div>
      <Payments />
    </section>
  )
}
