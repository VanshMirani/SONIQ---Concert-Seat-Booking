import { createContext, useContext, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { AlertCircle, RefreshCw, CalendarDays, MapPin, Clock3 } from 'lucide-react'

export const Session = createContext(null)
export const useSession = () => useContext(Session)
const storageKey = 'soniq.session'
export function getSession() {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey))
  } catch {
    return null
  }
}
export async function startSession(userId) {
  const session = await api('/demo-session', { method: 'POST', body: { userId } })
  sessionStorage.setItem(storageKey, JSON.stringify(session))
  return session.user
}

export async function api(path, { body, signal, ...settings } = {}) {
  const token = getSession()?.token
  const response = await fetch('/api' + path, {
    ...settings,
    signal,
    cache: 'no-store',
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || data === null) {
    if (response.status === 401 && token && token === getSession()?.token) {
      sessionStorage.removeItem(storageKey)
      window.dispatchEvent(new Event('soniq:renew'))
    }
    throw Object.assign(
      new Error(data?.error?.message || 'Cannot reach SONIQ right now. Please try again.'),
      {
        code: data?.error?.code,
        status: response.status,
      },
    )
  }
  return data
}

export function useResource(path) {
  const [snapshot, setSnapshot] = useState({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSnapshot({ path, data })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSnapshot({ path, error })
      })
    return () => controller.abort()
  }, [path, attempt])
  function retry() {
    setSnapshot({})
    setAttempt((n) => n + 1)
  }
  return { ...(snapshot.path === path ? snapshot : {}), retry }
}

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  trailingZeroDisplay: 'stripIfInteger',
})
export const money = (paise) => inr.format(paise / 100)
const ist = { timeZone: 'Asia/Kolkata' }
const date = new Intl.DateTimeFormat('en-GB', { ...ist, day: 'numeric', month: 'short', year: 'numeric' })
const time = new Intl.DateTimeFormat('en-US', { ...ist, hour: 'numeric', minute: '2-digit', hour12: true })
export const eventDate = (value) => date.format(value)
export const eventTime = (value) => time.format(value)
export const initials = (name) =>
  name
    .split(' ')
    .map((part) => part[0])
    .join('')
export const isPast = (concert) => concert.startsAt + concert.durationMinutes * 60000 < Date.now()

export function Logo() {
  return (
    <span className="logo">
      <img src="/wave.svg" alt="" width="40" height="38" />
      SONIQ
    </span>
  )
}

export function EventInfo({ concert, showTime = true }) {
  return (
    <div className="event-info">
      <span>
        <CalendarDays />
        {eventDate(concert.startsAt)}
      </span>
      {showTime && (
        <span>
          <Clock3 />
          {eventTime(concert.startsAt)}
        </span>
      )}
      <span>
        <MapPin />
        {concert.venue}, {concert.city}
      </span>
    </div>
  )
}

export function Loading({ error, retry }) {
  const { pathname } = useLocation()
  if (!error) {
    const catalog = pathname === '/' || pathname === '/concerts'
    const map = pathname.endsWith('/seats')
    return (
      <div className="container inner-page skeleton" role="status" aria-label="Loading SONIQ">
        <div className="sk-title" />
        {catalog && <div className="sk-banner" />}
        <div className={catalog ? 'sk-row' : 'sk-columns'} aria-hidden="true">
          {Array.from({ length: catalog ? 4 : 2 }, (_, i) => (
            <div key={i} className="sk-panel">
              {map && !i ? (
                <div className="sk-venue" />
              ) : (
                <>
                  <div />
                  <i />
                  <i />
                  <i />
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="loading" role="status">
      <AlertCircle size={35} />
      <h2>{error.status === 404 ? 'Page unavailable' : 'Something went wrong'}</h2>
      <p>{error.message}</p>
      {retry && error.status !== 404 && (
        <button className="btn btn-primary" onClick={retry}>
          <RefreshCw />
          Try again
        </button>
      )}
      <Link className="text-link" to="/">
        Back to Home
      </Link>
    </div>
  )
}
