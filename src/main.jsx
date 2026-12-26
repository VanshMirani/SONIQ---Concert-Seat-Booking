import { lazy, Suspense, startTransition, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  Link,
  NavLink,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion'
import {
  ChevronDown,
  ChevronRight,
  LogOut,
  UserRound,
  ScanLine,
  LayoutDashboard,
  Heart,
  Menu,
  X,
  Info,
  AlertCircle,
  Compass,
  Music2,
  Tickets,
  CircleCheck,
} from 'lucide-react'
import { api, initials, Loading, Logo, Session, useSession } from './shared.jsx'
import { Discovery, Details } from './Discovery.jsx'
import Splash from './Splash.jsx'
import Seats from './Seats.jsx'
import Checkout from './Checkout.jsx'
import { Bookings, DigitalTicket } from './Bookings.jsx'
import './base.css'
import './booking.css'

import { Account, Profile } from './Account.jsx'
const Admin = lazy(() => import('./Admin.jsx'))
const Scanner = lazy(() => import('./Scanner.jsx'))

function Private({ children, roles }) {
  const { user } = useSession()
  const location = useLocation()
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  if (roles && !roles.includes(user.role))
    return <Loading error={{ status: 403, message: 'This area is restricted to event staff.' }} />
  return <Suspense fallback={<Loading />}>{children}</Suspense>
}

const nav = [
  ['/', 'Explore', Compass],
  ['/concerts', 'Concerts', Music2],
  ['/bookings', 'My Bookings', Tickets],
]
function Header({ logout }) {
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
          {user ? (
            <>
              <button
                ref={userButton}
                className="user-button"
                aria-label={'Account menu for ' + user.name}
                aria-expanded={open === 'user'}
                onClick={() => setOpen(open === 'user' ? '' : 'user')}
              >
                <span className="avatar">{initials(user.name)}</span>
                <span>{user.name}</span>
                <ChevronDown size={16} />
              </button>
              {open === 'user' && (
                <motion.div
                  className="switcher"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                >
                  <small>{user.role} account</small>
                  <Link to="/profile" onClick={() => setOpen('')}>
                    <UserRound size={17} /> My Profile
                  </Link>
                  <Link to="/concerts?saved=1" onClick={() => setOpen('')}>
                    <Heart size={17} /> Saved concerts
                  </Link>
                  {user.role === 'admin' && (
                    <Link to="/admin" onClick={() => setOpen('')}>
                      <LayoutDashboard size={17} /> Admin dashboard
                    </Link>
                  )}
                  {user.role !== 'user' && (
                    <Link to="/scanner" onClick={() => setOpen('')}>
                      <ScanLine size={17} /> Scan tickets
                    </Link>
                  )}
                  <button
                    onClick={() => {
                      setOpen('')
                      logout()
                    }}
                  >
                    <LogOut size={17} /> Sign out
                  </button>
                </motion.div>
              )}
            </>
          ) : (
            <Link
              className="btn btn-primary login-link"
              to="/login"
              state={{
                from:
                  pathname === '/login' || pathname === '/signup' ? '/' : pathname + window.location.search,
              }}
            >
              Sign in
            </Link>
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
  const [user, setUser] = useState(undefined)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [attempt, setAttempt] = useState(0)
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
    let active = true
    const refresh = () => setAttempt((n) => n + 1)
    const sync = (e) => {
      if (e.key === 'soniq.account-change') refresh()
    }
    window.addEventListener('soniq:renew', refresh)
    window.addEventListener('storage', sync)
    setError(null)
    api('/auth/me')
      .then((data) => {
        if (active) setUser(data.user)
      })
      .catch((err) => {
        if (active) setError(err)
      })
    return () => {
      active = false
      window.removeEventListener('soniq:renew', refresh)
      window.removeEventListener('storage', sync)
    }
  }, [attempt])

  function updateUser(viewer) {
    setUser(viewer)
    try {
      localStorage.setItem('soniq.account-change', String(Date.now()))
    } catch {
      /* storage may be disabled */
    }
  }
  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' })
      startTransition(() => {
        updateUser(null)
        navigate('/', { replace: true })
      })
    } catch (err) {
      toast(err.message, 'error')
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
    <Session.Provider value={{ user, updateUser, toast, seatNotice: seatRoute ? notification : null }}>
      <Splash />
      {user !== undefined && !error ? (
        <>
          <Header logout={logout} />
          <motion.main
            key={location.pathname + ':' + (user?.id || 'guest') + ':' + attempt}
            initial={reduced ? false : { opacity: 0.3 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
          >
            <Routes>
              <Route path="/" element={<Discovery home />} />
              {['login', 'signup', 'forgot-password', 'reset-password'].map((page) => (
                <Route key={page} path={'/' + page} element={<Account page={page} />} />
              ))}
              <Route
                path="/profile"
                element={
                  <Private>
                    <Profile />
                  </Private>
                }
              />
              <Route
                path="/admin/*"
                element={
                  <Private roles={['admin']}>
                    <Admin />
                  </Private>
                }
              />
              <Route
                path="/scanner"
                element={
                  <Private roles={['admin', 'validator']}>
                    <Scanner />
                  </Private>
                }
              />
              <Route path="/concerts" element={<Discovery />} />
              <Route path="/concerts/:id" element={<Details />} />
              <Route path="/concerts/:id/seats" element={<Seats />} />
              <Route
                path="/checkout/:holdId"
                element={
                  <Private>
                    <Checkout />
                  </Private>
                }
              />
              <Route
                path="/bookings"
                element={
                  <Private>
                    <Bookings />
                  </Private>
                }
              />
              <Route
                path="/bookings/:id"
                element={
                  <Private>
                    <DigitalTicket />
                  </Private>
                }
              />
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
