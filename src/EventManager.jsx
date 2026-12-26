import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, CalendarDays, ImageUp, MapPin, Pencil, Search } from 'lucide-react'
import { api, eventDate, eventTime, Loading, money, useResource, useSession } from './shared.jsx'
import { Status, useAction } from './AdminControls.jsx'

const posters = [
  'neon-nights',
  'electric-horizon',
  'midnight-frequencies',
  'bass-republic',
  'echoes-unplugged',
  'beyond-the-sound',
]
const poster = (name) => '/art/' + name + '.webp'
const sections = [
  { category: 'VIP', rows: 2, columns: 12, price: 499900 },
  { category: 'Premium', rows: 3, columns: 12, price: 299900 },
  { category: 'Gold', rows: 3, columns: 12, price: 199900 },
  { category: 'Silver', rows: 2, columns: 12, price: 99900 },
]

function stageOf(event) {
  if (event.status !== 'published') return event.status
  if (event.startsAt > Date.now()) return 'upcoming'
  return event.startsAt + event.durationMinutes * 60000 > Date.now() ? 'live' : 'completed'
}

export function Events() {
  const request = useResource('/admin/concerts')
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState('')
  const [confirm, dialog] = useAction(request.retry)
  if (!request.data) return <Loading {...request} />
  const visible = request.data.filter(
    (event) =>
      (!tab || stageOf(event) === tab || event[tab] === true) &&
      [event.name, event.performer, event.city, event.venue]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  function change(event, label, status) {
    return (
      <button
        className="ops-link"
        onClick={() =>
          confirm({
            label,
            message: label + ' “' + event.name + '”? This updates its visibility in the public catalogue.',
            path: '/admin/concerts/' + event.id,
            method: 'PUT',
            body: { version: event.version, status },
            success: 'Event visibility updated.',
          })
        }
      >
        {label}
      </button>
    )
  }
  return (
    <>
      <div className="ops-title">
        <h2>
          Events <small>({visible.length})</small>
        </h2>
        <div className="ops-filters">
          <label className="ops-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="Search events"
              placeholder="Event, artist or city"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select aria-label="Event status" value={tab} onChange={(e) => setTab(e.target.value)}>
            <option value="">All events</option>
            {['upcoming', 'featured', 'trending', 'live', 'completed', 'draft', 'archived', 'cancelled'].map(
              (value) => (
                <option key={value} value={value}>
                  {value[0].toUpperCase() + value.slice(1)}
                </option>
              ),
            )}
          </select>
        </div>
      </div>
      <div className="ops-events">
        {visible.map((event) => {
          const previous = event.startsAt <= Date.now()
          const ended = event.startsAt + event.durationMinutes * 60000 <= Date.now()
          const inactive = event.status === 'archived'
          const published = event.status === 'published'
          const cancelled = event.status === 'cancelled'
          const canHide = !event.reserved && (!event.sold || ended)
          return (
            <article className="ops-panel ops-event" key={event.id}>
              <img src={event.artwork} alt="" />
              <div className="ops-event-name">
                <div className="ops-actions">
                  <h3>{event.name}</h3>
                  <Status value={stageOf(event)} />
                </div>
                <p>
                  <CalendarDays size={14} />
                  {eventDate(event.startsAt)} · {eventTime(event.startsAt)} IST
                </p>
                <p>
                  <MapPin size={14} />
                  {event.venue}, {event.city}
                </p>
              </div>
              <div className="ops-event-capacity">
                <strong>
                  {event.sold} / {event.total}
                </strong>{' '}
                sold
                <progress value={event.sold} max={event.total} aria-label="Tickets sold" />
                <span>
                  {event.reserved} held · {event.checkedIn} admitted
                </span>
              </div>
              <div className="ops-event-actions">
                <div className="ops-actions">
                  {!cancelled && (
                    <Link
                      className="btn btn-outline"
                      aria-label={'Edit ' + event.name}
                      to={'/admin/events/' + event.id}
                    >
                      <Pencil />
                      Edit
                    </Link>
                  )}
                  <Link className="ops-link" to={'/admin/bookings?concertId=' + event.id}>
                    Bookings <ArrowUpRight size={14} />
                  </Link>
                </div>
                {!cancelled && (
                  <div className="ops-actions">
                    {!published && !previous && change(event, 'Publish', 'published')}
                    {published && canHide && !previous && change(event, 'Unpublish', 'draft')}
                    {!inactive && canHide && change(event, 'Archive', 'archived')}
                    {published && !ended && (
                      <button
                        className="ops-link danger"
                        onClick={() =>
                          confirm({
                            label: 'Cancel event',
                            message:
                              'Cancel “' +
                              event.name +
                              '”? This cannot be undone. Active holds will be released and all ' +
                              event.sold +
                              ' sold tickets will be invalidated for full refunds.',
                            path: '/admin/concerts/' + event.id + '/cancel',
                            success: 'Event cancelled. Check progress in Refunds.',
                          })
                        }
                      >
                        Cancel event
                      </button>
                    )}
                  </div>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {!visible.length && <p className="ops-state">No events match these filters.</p>}
      {dialog}
    </>
  )
}

export function Editor() {
  const { id } = useParams()
  const request = useResource('/admin/concerts')
  if (!request.data) return <Loading {...request} />
  const event = request.data.find((item) => item.id === id)
  if (id !== 'new' && (!event || event.status === 'cancelled'))
    return (
      <Link className="text-link" to="/admin/events">
        <ArrowLeft />
        Return to events
      </Link>
    )
  return <EventForm key={id} event={event} />
}

function EventForm({ event }) {
  const [draft, setDraft] = useState(
    event || {
      name: '',
      performer: '',
      city: '',
      venue: '',
      genre: '',
      durationMinutes: 120,
      description: '',
      featured: false,
      trending: false,
      artwork: poster(posters[0]),
      status: 'draft',
      cancellationHours: 24,
      refundPercent: 100,
      sections,
    },
  )
  const [start, setStart] = useState(
    event ? new Date(event.startsAt + 19800000).toISOString().slice(0, 16) : '',
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [posterError, setPosterError] = useState('')
  const [reading, setReading] = useState(false)
  const { toast } = useSession()
  const navigate = useNavigate()
  const past = event?.startsAt <= Date.now()
  const locked = Boolean(event?.hasBookings || event?.reserved || past)
  const structuralLock = event?.layoutLocked || past
  const priceLock = Boolean(event?.reserved || past)
  function update(key, value) {
    setDraft((d) => ({ ...d, [key]: value }))
  }
  function field(label, key, max, options = {}) {
    return (
      <label>
        {label}
        <input
          required
          maxLength={max}
          value={draft[key]}
          onChange={(e) => update(key, e.target.value)}
          {...options}
        />
      </label>
    )
  }
  function numeric(label, key, min, max, disabled) {
    return (
      <label>
        {label}
        <input
          type="number"
          required
          min={min}
          max={max}
          value={draft[key]}
          disabled={disabled}
          onChange={(e) => update(key, e.target.value)}
        />
      </label>
    )
  }
  function sectionInput(section, key, label, min, max, disabled) {
    return (
      <input
        required
        type="number"
        min={min}
        max={max}
        step={key === 'price' ? '0.01' : '1'}
        disabled={disabled}
        aria-label={section.category + ' ' + label}
        value={key === 'price' && typeof section.price === 'number' ? section.price / 100 : section[key]}
        onChange={(e) =>
          update(
            'sections',
            draft.sections.map((item) => (item === section ? { ...item, [key]: e.target.value } : item)),
          )
        }
      />
    )
  }
  async function upload(input) {
    const file = input.files[0]
    if (!file) return
    input.value = ''
    setReading(true)
    setPosterError('')
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3145728)
        throw new Error()
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = reject
        reader.readAsDataURL(file)
      })
      const image = new Image()
      image.src = encoded
      await image.decode()
      if (!image.naturalWidth || !image.naturalHeight) throw new Error()
      update('artwork', encoded)
    } catch {
      setPosterError('Choose a valid JPEG, PNG or WebP image up to 3 MB.')
    } finally {
      setReading(false)
    }
  }
  async function save(e) {
    e.preventDefault()
    if (pending || reading) return
    setError('')
    setPending(true)
    try {
      const body = {
        ...draft,
        startsAt: locked ? event.startsAt : Date.parse(start + ':00+05:30'),
        durationMinutes: Number(draft.durationMinutes),
        cancellationHours: Number(draft.cancellationHours),
        refundPercent: Number(draft.refundPercent),
        sections: draft.sections.map((s) => ({
          ...s,
          rows: Number(s.rows),
          columns: Number(s.columns),
          price: typeof s.price === 'number' ? s.price : Math.round(Number(s.price) * 100),
        })),
      }
      const saved = await api('/admin/concerts' + (event ? '/' + event.id : ''), {
        method: event ? 'PUT' : 'POST',
        body,
      })
      toast(saved.name + ' saved.', 'success')
      navigate('/admin/events')
    } catch (err) {
      setError(err.message)
    } finally {
      setPending(false)
    }
  }
  const capacity = draft.sections.reduce((n, s) => n + Number(s.rows) * Number(s.columns), 0)
  const totalRows = draft.sections.reduce((n, s) => n + Number(s.rows), 0)
  const minPrice = Math.min(
    ...draft.sections.map((s) => (typeof s.price === 'number' ? s.price : Number(s.price) * 100)),
  )
  return (
    <form className="ops-editor" onSubmit={save}>
      <Link className="text-link" to="/admin/events">
        <ArrowLeft />
        All events
      </Link>
      <div className="ops-title">
        <h2>{event ? 'Edit event' : 'Create event'}</h2>
        <Status value={draft.status} />
      </div>
      <div className="ops-edit-grid">
        <div>
          <section className="ops-panel">
            <h3>Show details</h3>
            {locked && (
              <p className="ops-notice">
                Existing sales, reservations or show times protect ticket details and terms.
              </p>
            )}
            <div className="ops-fields">
              {field('Event name', 'name', 100, { disabled: locked })}
              {field('Artist', 'performer', 100, { disabled: locked })}
              {field('Venue', 'venue', 150, { disabled: locked })}
              {field('City', 'city', 80, { disabled: locked })}
              <label>
                Date and time (IST)
                <input
                  type="datetime-local"
                  required
                  value={start}
                  disabled={locked}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              {numeric('Duration in minutes', 'durationMinutes', 15, 1440, locked)}
              {field('Genre', 'genre', 40)}
              <label>
                Visibility
                <select
                  value={draft.status}
                  disabled={Boolean(event?.reserved) || (event?.sold && !past) || past}
                  onChange={(e) => update('status', e.target.value)}
                >
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
              <label className="ops-full">
                Description
                <textarea
                  required
                  rows={4}
                  maxLength={4000}
                  value={draft.description}
                  onChange={(e) => update('description', e.target.value)}
                />
              </label>
            </div>
            <div className="ops-actions">
              {['featured', 'trending'].map((key) => (
                <label key={key} className="ops-checkbox">
                  <input
                    type="checkbox"
                    checked={draft[key]}
                    onChange={(e) => update(key, e.target.checked)}
                  />
                  {key === 'featured' ? 'Featured' : 'Trending'}
                </label>
              ))}
            </div>
          </section>
          <section className="ops-panel">
            <div className="ops-title">
              <h3>Seats &amp; pricing</h3>
              <strong>{capacity} seats</strong>
            </div>
            <p className="ops-sub">
              {structuralLock
                ? 'Seat layout is locked to preserve ticket and hold history.'
                : 'Set up to 26 rows across four sections, with 3–24 seats per row.'}
            </p>
            <div className="ops-matrix">
              <span>Section</span>
              <span>Rows</span>
              <span>Seats/row</span>
              <span>Price (₹)</span>
              {draft.sections.map((s) => (
                <div key={s.category}>
                  <strong>{s.category}</strong>
                  {sectionInput(s, 'rows', 'rows', 1, 23, structuralLock)}
                  {sectionInput(s, 'columns', 'seats per row', 3, 24, structuralLock)}
                  {sectionInput(s, 'price', 'price', 1, 100000, priceLock)}
                </div>
              ))}
            </div>
            {totalRows > 26 && <p role="alert">Reduce the total rows to 26 or fewer.</p>}
          </section>
        </div>
        <div>
          <section className="ops-panel">
            <h3>Concert artwork</h3>
            <img className="ops-art" src={draft.artwork} alt="Selected concert poster" />
            <div className="ops-posters" role="group" aria-label="Concert posters">
              {posters.map((name) => (
                <button
                  type="button"
                  key={name}
                  aria-label={'Use ' + name.replaceAll('-', ' ') + ' poster'}
                  aria-pressed={draft.artwork === poster(name)}
                  disabled={reading}
                  onClick={() => {
                    update('artwork', poster(name))
                    setPosterError('')
                  }}
                >
                  <img alt="" src={poster(name)} />
                </button>
              ))}
            </div>
            <label className="btn btn-outline ops-upload">
              <ImageUp /> {reading ? 'Reading poster…' : 'Upload poster'}
              <input
                type="file"
                accept="image/png,image/webp,image/jpeg"
                aria-label="Upload poster"
                disabled={reading}
                onChange={(e) => upload(e.target)}
              />
            </label>
            <p className="ops-sub">JPEG, PNG or WebP · up to 3 MB</p>
            {posterError && <p role="alert">{posterError}</p>}
          </section>
          <section className="ops-panel">
            <h3>Cancellation policy</h3>
            <div className="ops-fields single">
              {numeric('Deadline in hours before show', 'cancellationHours', 0, 720, locked)}
              {numeric('Refund percentage', 'refundPercent', 0, 100, locked)}
            </div>
          </section>
          <section className="ops-panel">
            <div className="ops-title">
              <span>From {money(minPrice)}</span>
              <span>{totalRows} rows</span>
            </div>
            {error && <p role="alert">{error}</p>}
            <button className="btn btn-primary" disabled={pending || reading || totalRows > 26}>
              {pending ? 'Saving…' : event ? 'Save changes' : 'Create event'}
            </button>
          </section>
        </div>
      </div>
    </form>
  )
}
