import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes, Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, MotionConfig } from 'framer-motion'
import { ChevronDown, Check, Menu, X, Info, AlertCircle } from 'lucide-react'
import { api, initials, Loading, Logo, Session, useSession, getSession, startSession } from './shared.jsx'
import { Discovery, Details } from './Discovery.jsx'
import Splash from './Splash.jsx'
import Seats from './Seats.jsx'
import Checkout from './Checkout.jsx'
import { Bookings, DigitalTicket } from './Bookings.jsx'
import './base.css'
import './booking.css'

const nav = [
  ['/', 'Explore'],
  ['/concerts', 'Concerts'],
  ['/bookings', 'My Bookings'],
]
function Header({ users, switchUser }) {
  const { user } = useSession()
  const [open, setOpen] = useState('')
  const [scrolled, setScrolled] = useState(false)
  const { pathname } = useLocation()
  const header = useRef()
  useEffect(() => {
    function scroll() {
      setScrolled(window.scrollY > 15)
    }
    function close(evt) {
      if (evt.key === 'Escape' || !header.current?.contains(evt.target)) setOpen('')
    }
    scroll()
    window.addEventListener('scroll', scroll, { passive: true })
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('scroll', scroll)
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [])
  useEffect(() => {
    setOpen('')
  }, [pathname])
  return (
    <header ref={header} className={'header ' + (scrolled || open || pathname !== '/' ? 'opaque' : '')}>
      <div className="container header-inner">
        <Link
          to="/"
          aria-label="SONIQ home"
          onClick={() => {
            setOpen('')
            window.scrollTo(0, 0)
          }}
        >
          <Logo />
        </Link>
        <nav className={open === 'nav' ? 'nav-open' : ''}>
          {nav.map(([url, label]) => (
            <NavLink
              key={url}
              to={url}
              onClick={() => {
                setOpen('')
                window.scrollTo(0, 0)
              }}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="profile">
          <button
            className="user-button"
            aria-label={'Switch demo user, current user ' + user.name}
            aria-expanded={open === 'user'}
            onClick={() => setOpen(open === 'user' ? '' : 'user')}
          >
            <span className={'avatar avatar-' + user.id}>{initials(user.name)}</span>
            <span>{user.name}</span>
            <ChevronDown size={16} />
          </button>
          {open === 'user' && (
            <motion.div className="switcher" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}>
              <small>Switch demo user</small>
              {users.map((person) => (
                <button
                  key={person.id}
                  aria-pressed={user.id === person.id}
                  onClick={() => {
                    setOpen('')
                    if (person.id !== user.id) switchUser(person)
                  }}
                >
                  <span className={'avatar avatar-' + person.id}>{initials(person.name)}</span>
                  {person.name}
                  {person.id === user.id && <Check size={18} />}
                </button>
              ))}
              <p>Your selection applies to this tab.</p>
            </motion.div>
          )}
        </div>
        <button
          className="mobile-menu"
          aria-label="Toggle navigation"
          aria-expanded={open === 'nav'}
          onClick={() => setOpen(open === 'nav' ? '' : 'nav')}
        >
          {open === 'nav' ? <X /> : <Menu />}
        </button>
      </div>
    </header>
  )
}

function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const [users, setUsers] = useState([])
  const [user, setUser] = useState(null)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const switching = useRef(false)
  const timeout = useRef()
  const toast = useCallback((text, type = 'info') => {
    setMessage({ text, type })
    clearTimeout(timeout.current)
    timeout.current = setTimeout(() => setMessage(null), 5200)
  }, [])
  useEffect(() => {
    let alive = true
    function renew() {
      setAttempt((n) => n + 1)
    }
    window.addEventListener('soniq:renew', renew)
    async function bootstrap() {
      try {
        setError(null)
        const list = await api('/users')
        const saved = getSession()
        const previous = saved?.token && list.find((u) => u.id === saved.user?.id)
        const viewer = previous || (await startSession(list[0].id))
        if (alive) {
          setUsers(list)
          setUser(viewer)
        }
      } catch (err) {
        if (alive) setError(err)
      }
    }
    bootstrap()
    return () => {
      alive = false
      window.removeEventListener('soniq:renew', renew)
    }
  }, [attempt])
  async function switchUser(person) {
    if (switching.current) return
    switching.current = true
    try {
      const next = await startSession(person.id)
      if (/^\/(checkout|bookings)\//.test(location.pathname)) navigate('/bookings', { replace: true })
      setUser(next)
      toast('Browsing as ' + next.name)
    } catch (err) {
      toast(err.message, 'error')
    } finally {
      switching.current = false
    }
  }
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [location.pathname])
  return (
    <Session.Provider value={{ user, toast }}>
      <Splash />
      {user && !error ? (
        <>
          <Header users={users} switchUser={switchUser} />
          <motion.main
            key={location.pathname + ':' + user.id + ':' + attempt}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.24 }}
          >
            <Routes>
              <Route path="/" element={<Discovery home />} />
              <Route path="/concerts" element={<Discovery />} />
              <Route path="/concerts/:id" element={<Details />} />
              <Route path="/concerts/:id/seats" element={<Seats />} />
              <Route path="/checkout/:holdId" element={<Checkout />} />
              <Route path="/bookings" element={<Bookings />} />
              <Route path="/bookings/:id" element={<DigitalTicket />} />
              <Route
                path="*"
                element={<Loading error={{ status: 404, message: 'This page could not be found.' }} />}
              />
            </Routes>
          </motion.main>
        </>
      ) : (
        <Loading error={error} retry={() => setAttempt((n) => n + 1)} />
      )}
      <AnimatePresence>
        {message && (
          <motion.div
            className={'toast ' + message.type}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            role="status"
          >
            {message.type === 'error' ? <AlertCircle /> : <Info />}
            {message.text}
            <button aria-label="Dismiss" onClick={() => setMessage(null)}>
              <X size={16} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </Session.Provider>
  )
}
createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </BrowserRouter>,
)
