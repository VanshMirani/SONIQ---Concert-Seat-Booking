import { lazy, Suspense, useState, useEffect } from 'react'
import { Link, useNavigationType, useParams, useSearchParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  ArrowDown,
  ArrowRight,
  ArrowLeft,
  Box,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Heart,
  MapPin,
  Music2,
  Search,
  SearchX,
  Ticket,
  X,
  ArrowUpDown,
  AudioLines,
  Image as ImageIcon,
} from 'lucide-react'
import { eventDate, eventTime, money, Loading, EventInfo, useResource, useSession, Logo } from './shared.jsx'
import './discovery.css'

// If the optional chunk fails to load, keep the photo and booking controls usable.
const Stage = lazy(() =>
  import('./Stage.jsx').catch(() => ({
    default: () => <div className="stage-load">Stage preview unavailable</div>,
  })),
)

function EventCountdown({ start }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])
  const left = Math.max(0, Math.floor((start - now) / 1000))
  const numbers = [
    Math.floor(left / 86400),
    Math.floor(left / 3600) % 24,
    Math.floor(left / 60) % 60,
    left % 60,
  ]
  return (
    <div className="event-countdown" role="timer" aria-label="Time until the show">
      {['Days', 'Hours', 'Mins', 'Secs'].map((label, i) => (
        <div key={label}>
          <b>{String(numbers[i]).padStart(2, '0')}</b>
          <span>{label}</span>
        </div>
      ))}
    </div>
  )
}

function Hero({ featured }) {
  const [index, setIndex] = useState(0)
  const [stage, setStage] = useState(false)
  const concert = featured[index]
  const [first, ...rest] = concert.name.split(' ')
  function change(n) {
    setIndex((featured.length + n) % featured.length)
    setStage(false)
  }
  return (
    <section
      className={'hero' + (stage ? ' stage-view' : '')}
      aria-label="Featured concerts"
      aria-roledescription="carousel"
    >
      <div className="hero-media">
        <img
          key={concert.id}
          fetchPriority="high"
          src={concert.artwork}
          alt=""
          className={index === 0 ? 'primary-art' : ''}
        />
        {stage && (
          <Suspense fallback={<div className="stage-load">Loading stage…</div>}>
            <Stage />
          </Suspense>
        )}
      </div>
      <div className="container hero-layout">
        <motion.div
          className={'hero-copy slide-' + index}
          key={concert.id}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38 }}
        >
          <div className="eyebrow">
            <AudioLines size={24} />
            SONIQ PRESENTS
          </div>
          <h1 aria-live="polite">
            {first} <span>{rest.join(' ')}</span>
          </h1>
          <div className="hero-info">
            <span>
              <CalendarDays />
              {eventDate(concert.startsAt)}
            </span>
            <span>
              <MapPin />
              {concert.venue}, {concert.city}
            </span>
            <span>
              <Ticket />
              From {money(concert.startingPrice)}
            </span>
          </div>
          <div className="hero-actions">
            <Link to={'/concerts/' + concert.id} className="btn btn-primary">
              <Ticket />
              Book Now
            </Link>
            <Link to="/concerts" className="btn btn-outline">
              Explore Concerts
              <ArrowDown />
            </Link>
          </div>
        </motion.div>
        <div className="hero-bottom">
          <div className="hero-controls">
            <button aria-label="Previous concert" onClick={() => change(index - 1)}>
              <ChevronLeft />
            </button>
            <button aria-label="Next concert" onClick={() => change(index + 1)}>
              <ChevronRight />
            </button>
            <div className="slide-selector">
              {featured.map((item, i) => (
                <button
                  key={item.id}
                  aria-label={'Show ' + item.name}
                  aria-pressed={index === i}
                  onClick={() => change(i)}
                />
              ))}
            </div>
            <button className="stage-toggle" aria-pressed={stage} onClick={() => setStage((value) => !value)}>
              {stage ? (
                <>
                  <ImageIcon />
                  Photo
                </>
              ) : (
                <>
                  <Box />
                  3D Stage
                </>
              )}
            </button>
          </div>
          <EventCountdown start={concert.startsAt} />
        </div>
      </div>
    </section>
  )
}

function ConcertCard({ concert, saved, toggle }) {
  const { id, name, performer, venue, city, startsAt, artwork, genre, availableSeats, startingPrice } =
    concert
  const [day, month] = eventDate(startsAt).split(' ')
  const url = '/concerts/' + id
  return (
    <motion.article
      className="concert-card"
      style={{ transformPerspective: 1100 }}
      whileHover={{ y: -5, rotateX: 1.6, rotateY: -1.8 }}
    >
      <div className="card-art">
        <img src={artwork} alt="" fetchPriority="low" className={id === 'neon-nights' ? 'focus-right' : ''} />
        <time dateTime={new Date(startsAt).toISOString()}>
          {day}
          <b>{month}</b>
        </time>
        <button
          className="save"
          aria-label={(saved ? 'Unsave ' : 'Save ') + name}
          aria-pressed={saved}
          onClick={() => toggle(id)}
        >
          <Heart />
        </button>
        <span>{genre}</span>
      </div>
      <div className="card-copy">
        <h3>
          <Link to={url}>{name}</Link>
        </h3>
        <p>{performer}</p>
        <div className="card-meta">
          <CalendarDays />
          {eventDate(startsAt)} · {eventTime(startsAt)}
        </div>
        <div className="card-meta">
          <MapPin />
          {venue}, {city}
        </div>
        <div className="card-price">
          <div>
            From <b>{money(startingPrice)}</b>
            <small className={availableSeats ? 'available' : 'sold-out'}>
              {availableSeats ? availableSeats + ' available' : 'Sold out'}
            </small>
          </div>
          {availableSeats > 0 && (
            <Link to={url + '/seats'} className="btn btn-outline" aria-label={'Book Now for ' + name}>
              Book Now
            </Link>
          )}
        </div>
      </div>
    </motion.article>
  )
}

function Filters({ items, params, query, change, reset, count }) {
  const genres = [...new Set(items.map((c) => c.genre))].sort()
  const cities = [...new Set(items.map((c) => c.city))].sort()
  return (
    <div className="filters">
      <label className="search-field">
        <Search />
        <input
          placeholder="Search concerts or artists"
          aria-label="Search concerts or artists"
          value={query}
          onChange={(e) => change('q', e.target.value)}
        />
        {query && (
          <button aria-label="Clear search" onClick={() => change('q', '')}>
            <X />
          </button>
        )}
      </label>
      {[
        ['genre', 'All genres', Music2, genres],
        ['city', 'All cities', MapPin, cities],
        ['sort', 'Date: earliest', ArrowUpDown, ['Date: latest', 'Price: low to high', 'Price: high to low']],
      ].map(([name, label, Icon, options]) => (
        <label className="filter-field" key={name}>
          <Icon />
          <select
            aria-label={name}
            value={params.get(name) || ''}
            onChange={(e) => change(name, e.target.value)}
          >
            <option value="">{label}</option>
            {options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <ChevronDown />
        </label>
      ))}
      <button
        className="filter-field"
        onClick={() => change('saved', params.has('saved') ? '' : '1')}
        aria-pressed={params.has('saved')}
      >
        <Heart />
        Saved
      </button>
      <span className="result-count" role="status">
        {count} {count === 1 ? 'concert' : 'concerts'}
      </span>
      <button className="text-link" disabled={!params.size && !query} onClick={reset}>
        Clear filters
      </button>
    </div>
  )
}

export function Discovery({ home = false }) {
  const { user, toast } = useSession()
  const { data: items, ...request } = useResource('/concerts')
  const [params, setParams] = useSearchParams()
  const navigationType = useNavigationType()
  const [query, setQuery] = useState(params.get('q') || '')
  useEffect(() => {
    // Filter edits replace the URL asynchronously. Only sync external navigation
    // so a late URL update cannot overwrite the next keystroke.
    if (navigationType !== 'REPLACE') setQuery(params.get('q') || '')
  }, [navigationType, params])
  const storageKey = 'soniq.saved.' + user.id
  const [saved, setSaved] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey)) || []
    } catch {
      return []
    }
  })
  function toggle(id) {
    const remove = saved.includes(id)
    const next = remove ? saved.filter((value) => value !== id) : [...saved, id]
    setSaved(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      toast(
        remove ? 'Removed from saved concerts.' : 'Concert saved. Find it in Concerts → Saved.',
        'success',
      )
    } catch {
      toast('Storage unavailable. Changes will only last on this page.')
    }
  }
  function change(key, value) {
    if (key === 'q') setQuery(value)
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  function reset() {
    setQuery('')
    setParams({}, { replace: true })
  }
  if (!items) return <Loading {...request} />
  const upcoming = items.filter((c) => c.startsAt > Date.now())
  const featured = upcoming.filter((c) => c.featured)
  const sort = params.get('sort') || ''
  const shown = home
    ? upcoming.filter((c) => c !== featured[0]).slice(0, 4)
    : upcoming
        .filter(
          (c) =>
            (!params.has('saved') || saved.includes(c.id)) &&
            (!params.get('genre') || params.get('genre') === c.genre) &&
            (!params.get('city') || params.get('city') === c.city) &&
            (c.name + ' ' + c.performer).toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort((a, b) =>
          sort.startsWith('Price')
            ? (a.startingPrice - b.startingPrice) * (sort.includes('high to') ? -1 : 1)
            : (a.startsAt - b.startsAt) * (sort.includes('latest') ? -1 : 1),
        )
  return (
    <>
      {home && featured.length > 0 && <Hero featured={featured} />}
      <section className={'container discovery ' + (home && featured.length ? 'home-list' : 'inner-page')}>
        {home ? (
          <div className="heading-row">
            <h2>Upcoming Concerts</h2>
            <Link className="text-link" to="/concerts">
              View all <ArrowRight />
            </Link>
          </div>
        ) : (
          <>
            <h1>Concerts</h1>
            <Filters {...{ items, params, query, change, reset }} count={shown.length} />
          </>
        )}
        {shown.length ? (
          <div className="card-grid">
            {shown.map((c) => (
              <ConcertCard key={c.id} concert={c} saved={saved.includes(c.id)} toggle={toggle} />
            ))}
          </div>
        ) : (
          <div className="empty surface">
            <div className="empty-icon">
              <SearchX />
            </div>
            <h2>{params.has('saved') ? 'No saved concerts match' : 'No concerts found'}</h2>
            <p>Try another city, genre or artist.</p>
            <button onClick={reset} className="btn btn-outline">
              Clear filters
            </button>
          </div>
        )}
      </section>
      <footer className="container">
        <Logo />
        <span>Feel the music. Own your seat.</span>
      </footer>
    </>
  )
}

export function Details() {
  const { id } = useParams()
  const { data: concert, ...request } = useResource('/concerts/' + encodeURIComponent(id))
  if (!concert) return <Loading {...request} />
  const { name, artwork, genre, performer, availableSeats, durationMinutes, description, categories } =
    concert
  const duration =
    Math.floor(durationMinutes / 60) + 'h ' + (durationMinutes % 60 ? (durationMinutes % 60) + 'm' : '')
  return (
    <div className="detail-page">
      <section className="detail-hero" data-show={id} style={{ backgroundImage: 'url(' + artwork + ')' }}>
        <div className="container">
          <Link to="/concerts" className="back-link">
            <ArrowLeft /> All concerts
          </Link>
          <div className="eyebrow">
            {genre} <span>·</span>
            <Clock3 />
            {duration}
          </div>
          <h1>{name}</h1>
          <p>Live with {performer}</p>
          <EventInfo concert={concert} />
        </div>
      </section>
      <div className="container detail-content">
        <div className="about">
          <h2>About the show</h2>
          <p>{description}</p>
          <h2>Event guidelines</h2>
          <ul>
            <li>Gates open one hour before the show. All times are in IST.</li>
            <li>Bring your digital ticket and a valid photo ID for entry.</li>
            <li>Keep your group together at entry. One QR code covers all seats on a booking.</li>
            <li>Leave outside food, drinks and professional cameras at home.</li>
          </ul>
        </div>
        <aside className="surface pricing">
          <div className="heading-row">
            <h2>Tickets</h2>
            <small className="available">{availableSeats} available</small>
          </div>
          {categories.map((c) => (
            <div className="tier" key={c.name}>
              <span>{c.name}</span>
              <small>{c.availableSeats} left</small>
              <b>{money(c.price)}</b>
            </div>
          ))}
          <div className="detail-cta">
            {concert.startsAt > Date.now() ? (
              <Link className="btn btn-primary" to={'/concerts/' + id + '/seats'}>
                <Ticket />
                Book Tickets
                <ArrowRight />
              </Link>
            ) : (
              <button className="btn btn-outline" disabled>
                Sales closed
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
