import { startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes, Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion'
import {
  ChevronDown,
  ChevronRight,
  Check,
  Menu,
  X,
  Info,
  AlertCircle,
  Compass,
  Music2,
  Tickets,
  CircleCheck,
} from 'lucide-react'
import { api, initials, Loading, Logo, Session, useSession, getSession, startSession } from './shared.jsx'
import { Discovery, Details } from './Discovery.jsx'
import Splash from './Splash.jsx'
import Seats from './Seats.jsx'
import Checkout from './Checkout.jsx'
import { Bookings, DigitalTicket } from './Bookings.jsx'
import './base.css'
import './booking.css'

const nav = [
  ['/', 'Explore', Compass],
  ['/concerts', 'Concerts', Music2],
  ['/bookings', 'My Bookings', Tickets],
]
function Header({ users, switchUser }) {
  const { user } = useSession()
  const [open, setOpen] = useState('')
  const [scrolled, setScrolled] = useState(false)
  const { pathname } = useLocation()
  const header = useRef()
  const menu = useRef()
  const userButton = useRef()
  const navigation = useRef()
  useEffect(() => {
    function scroll() {
      setScrolled(window.scrollY > 15)
    }
    function close(evt) {
      if (evt.key === 'Escape') {
        if (menu.current?.getAttribute('aria-expanded') === 'true') menu.current.focus()
        if (userButton.current?.getAttribute('aria-expanded') === 'true') userButton.current.focus()
        setOpen('')
      } else if (evt.type === 'pointerdown' && !header.current?.contains(evt.target)) setOpen('')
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
  useEffect(() => {
    if (open === 'nav')
      (navigation.current.querySelector('a.active') || navigation.current.querySelector('a'))?.focus({
        preventScroll: true,
      })
  }, [open])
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
        {open === 'nav' && <div className="menu-scrim" aria-hidden onClick={() => setOpen('')} />}
        <nav
          ref={navigation}
          id="primary-navigation"
          aria-label="Main navigation"
          className={open === 'nav' ? 'nav-open' : ''}
        >
          {nav.map(([url, label, Icon]) => (
            <NavLink
              key={url}
              to={url}
              onClick={() => {
                setOpen('')
                window.scrollTo(0, 0)
              }}
            >
              <Icon aria-hidden size={19} />
              {label}
              <ChevronRight aria-hidden size={17} />
            </NavLink>
          ))}
        </nav>
        <div className="profile">
          <button
            ref={userButton}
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
          ref={menu}
          className="mobile-menu"
          aria-controls="primary-navigation"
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
  const reduced = useReducedMotion()
  const messageId = useRef(0)
  const toast = useCallback((text, type = 'info') => {
    const duration = type === 'success' ? 3000 : 5200
    setMessage({ text, type, id: ++messageId.current, duration })
    clearTimeout(timeout.current)
    timeout.current = setTimeout(() => setMessage(null), duration)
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
      // Switch identity and leave the private route together. Otherwise the new
      // user briefly mounts the previous user's checkout and requests its hold.
      startTransition(() => {
        if (/^\/(checkout|bookings)\//.test(location.pathname)) navigate('/bookings', { replace: true })
        setUser(next)
      })
      toast('Browsing as ' + next.name, 'success')
    } catch (err) {
      toast(err.message, 'error')
    } finally {
      switching.current = false
    }
  }
  useEffect(() => {
    window.scrollTo(0, 0)
    setMessage((prev) => (prev?.type === 'success' ? null : prev))
  }, [location.pathname])
  const seatRoute = /^\/concerts\/[^/]+\/seats\/?$/.test(location.pathname)
  const revealSeatNotice = useCallback((node) => {
    if (node && node.getBoundingClientRect().top < 92) {
      node.scrollIntoView({ block: 'start' })
    }
  }, [])
  const notification = (
    <AnimatePresence>
      {message && (
        <motion.div
          key={message.id}
          ref={seatRoute ? revealSeatNotice : undefined}
          style={{ '--toast-duration': message.duration + 'ms' }}
          className={'toast ' + message.type}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 10 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          role={message.type === 'error' ? 'alert' : 'status'}
        >
          {message.type === 'error' ? (
            <AlertCircle />
          ) : message.type === 'success' ? (
            <CircleCheck />
          ) : (
            <Info />
          )}
          <span>{message.text}</span>
          <button aria-label="Dismiss" onClick={() => setMessage(null)}>
            <X size={16} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
  return (
    <Session.Provider value={{ user, toast, seatNotice: seatRoute ? notification : null }}>
      <Splash />
      {user && !error ? (
        <>
          <Header users={users} switchUser={switchUser} />
          <motion.main
            key={location.pathname + ':' + user.id + ':' + attempt}
            initial={reduced ? false : { opacity: 0.3 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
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
      {!seatRoute && notification}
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
