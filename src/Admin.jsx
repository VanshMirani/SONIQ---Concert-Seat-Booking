import { useEffect, useState } from 'react'
import { Link, NavLink, Routes, Route, useSearchParams } from 'react-router-dom'
import {
  Activity,
  ArrowUpRight,
  CalendarDays,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CreditCard,
  Download,
  IndianRupee,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Ticket,
  Users,
  Wallet,
} from 'lucide-react'
import { api, eventDate, eventTime, money, useResource, useSession } from './shared.jsx'
import { Events, Editor } from './EventManager.jsx'
import { Status, useAction } from './AdminControls.jsx'
import './admin.css'

const navigation = [
  ['', 'Overview', ChartNoAxesCombined],
  ['/events', 'Events', CalendarDays],
  ['/bookings', 'Bookings', Ticket],
  ['/holds', 'Holds', Clock3],
  ['/payments', 'Payments', CreditCard],
  ['/refunds', 'Refunds', Wallet],
  ['/users', 'Users', Users],
]
const count = (n) => n.toLocaleString('en-IN')
const dateLabel = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
})
const timeStamp = (ms) => eventDate(ms) + ' · ' + eventTime(ms)
const pretty = (value) => value.replaceAll('_', ' ')

export default function Admin() {
  return (
    <section className="container inner-page ops">
      <div className="ops-lead">
        <div>
          <p className="ops-kicker">
            <Activity size={17} />
            Administration
          </p>
          <h1>Box office</h1>
        </div>
        <div className="ops-actions">
          <Link className="btn btn-outline" to="/scanner">
            <ScanLine />
            Scan tickets
          </Link>
          <Link className="btn btn-primary" to="/admin/events/new">
            <Plus />
            New event
          </Link>
        </div>
      </div>
      <nav aria-label="Admin sections" className="ops-nav">
        {navigation.map(([to, label, Icon]) => (
          <NavLink key={label} to={'/admin' + to} end={!to}>
            <Icon size={16} />
            {label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Dashboard />} />
        <Route path="events" element={<Events />} />
        <Route path="events/:id" element={<Editor />} />
        <Route path="bookings" element={<BookingsReport />} />
        <Route path="holds" element={<Holds />} />
        <Route path="payments" element={<Payments />} />
        <Route path="refunds" element={<Refunds />} />
        <Route path="users" element={<UsersPanel />} />
        <Route
          path="*"
          element={
            <p>
              Section unavailable.{' '}
              <Link className="text-link" to="/admin">
                Open overview
              </Link>
            </p>
          }
        />
      </Routes>
    </section>
  )
}

function ActivityChart({ series }) {
  const [metric, setMetric] = useState('revenue')
  const [focus, setFocus] = useState(null)
  const [selected, setSelected] = useState(null)
  const max = Math.max(1, ...series.map((item) => item[metric]))
  const active = focus ?? selected ?? series.length - 1
  const sum = series.reduce((total, item) => total + item[metric], 0)
  const format = (n) => (metric === 'revenue' ? money(n) : count(n))
  return (
    <section className="ops-panel ops-chart">
      <div className="ops-title">
        <div>
          <p className="ops-sub">
            {metric === 'revenue' ? 'Gross sales' : 'Bookings'} in {series.length} days
          </p>
          <h2>{format(sum)}</h2>
        </div>
        <div role="group" aria-label="Chart metric" className="ops-switch">
          {['revenue', 'bookings'].map((name) => (
            <button key={name} aria-pressed={metric === name} onClick={() => setMetric(name)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <p className="ops-insight">
        {eventDate(series[active].date)} <strong>{format(series[active][metric])}</strong>
      </p>
      <div className="ops-bars" onPointerLeave={() => setFocus(null)} onBlur={() => setFocus(null)}>
        {series.map((d, i) => (
          <button
            key={i}
            aria-label={eventDate(d.date) + ' · ' + format(d[metric])}
            aria-pressed={active === i}
            onClick={() => setSelected(i)}
            onPointerEnter={() => setFocus(i)}
            onFocus={() => setFocus(i)}
          >
            <span style={{ height: (100 * d[metric]) / max + '%' }} />
          </button>
        ))}
      </div>
      <div className="ops-dates">
        {series
          .filter(
            (_, i) =>
              series.length === 7 || i === series.length - 1 || i % Math.ceil(series.length / 5) === 0,
          )
          .map((d) => (
            <span key={d.date}>{dateLabel.format(d.date)}</span>
          ))}
      </div>
    </section>
  )
}

function Dashboard() {
  const [days, setDays] = useState(7)
  const { data: stats, error, retry } = useResource('/admin/overview?days=' + days)
  const programs = useResource('/admin/concerts')
  if (!stats) return <State error={error} retry={retry} />
  const cards = [
    [Users, 'Total users', count(stats.users), '/admin/users'],
    [CalendarDays, 'Concerts', count(stats.concerts), '/admin/events'],
    [Ticket, 'Bookings', count(stats.bookings), '/admin/bookings'],
    [IndianRupee, 'Gross revenue', money(stats.gross), '/admin/payments'],
  ]
  const inventory = [
    ['Available', stats.available, '#8b5cf6'],
    ['Reserved', stats.reserved, '#fbbf24'],
    ['Sold', stats.sold, '#22d3ee'],
    ['Cancelled', stats.cancelled, '#ec4899'],
  ]
  const occupancy = stats.sold ? Math.round((100 * stats.attendance) / stats.sold) : 0
  return (
    <>
      <div className="ops-cards">
        {cards.map(([Icon, label, value, path]) => (
          <Link className="ops-panel ops-card" key={label} to={path}>
            <div>
              <Icon size={18} />
              {label}
              <ArrowUpRight size={16} />
            </div>
            <strong>{value}</strong>
          </Link>
        ))}
      </div>
      <div className="ops-title ops-analytics">
        <h2>Sales &amp; attendance</h2>
        <div className="ops-actions">
          <label>
            <span className="ops-sr">Chart period</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[7, 30, 90].map((range) => (
                <option key={range} value={range}>
                  Last {range} days
                </option>
              ))}
            </select>
          </label>
          <button
            className="ops-icon"
            aria-label="Refresh analytics"
            onClick={() => {
              retry()
              programs.retry()
            }}
          >
            <RefreshCw size={17} />
          </button>
        </div>
      </div>
      <div className="ops-split">
        <ActivityChart key={days} series={stats.series} />
        <section className="ops-panel">
          <div className="ops-title">
            <h3>Ticket activity</h3>
            <Link className="text-link" to="/scanner">
              Attendance <ArrowUpRight />
            </Link>
          </div>
          <div className="ops-ticket-stats">
            <div className="ops-ring" style={{ '--attendance': occupancy + '%' }}>
              <strong>{occupancy}%</strong>
              <span>Checked in</span>
            </div>
            <div className="ops-legend">
              {inventory.map(([label, value, color]) => (
                <p key={label}>
                  <i style={{ background: color }} />
                  {label}
                  <b>{count(value)}</b>
                </p>
              ))}
            </div>
          </div>
          <div className="ops-caption">
            <span>
              {stats.attendance} of {stats.sold} admitted
            </span>
            <span>{money(stats.refunded)} refunded</span>
          </div>
        </section>
      </div>
      <div className="ops-title ops-analytics">
        <h2>Upcoming shows</h2>
        <Link className="text-link" to="/admin/events">
          All events <ArrowUpRight />
        </Link>
      </div>
      {programs.data ? (
        <div className="ops-shows">
          {programs.data
            .filter((c) => c.status === 'published' && c.startsAt > stats.serverTime)
            .slice(0, 3)
            .map((c) => (
              <Link key={c.id} to={'/admin/events/' + c.id} className="ops-show ops-panel">
                <img src={c.artwork} alt="" />
                <div>
                  <h3>{c.name}</h3>
                  <p>
                    {eventDate(c.startsAt)} · {c.city}
                  </p>
                  <progress value={c.sold} max={c.total} aria-label="Seats sold" />
                  <p>
                    {c.sold} sold · {c.checkedIn} admitted
                  </p>
                </div>
              </Link>
            ))}
          {!programs.data.some((c) => c.status === 'published' && c.startsAt > stats.serverTime) && (
            <p>No upcoming shows.</p>
          )}
        </div>
      ) : (
        <State error={programs.error} retry={programs.retry} />
      )}
    </>
  )
}

function State({ error, retry }) {
  return (
    <p className="ops-state" role={error ? 'alert' : 'status'}>
      {error ? error.message : 'Loading records…'}{' '}
      {error && (
        <button className="text-link" onClick={retry}>
          Retry
        </button>
      )}
    </p>
  )
}

function List({ request, headings, empty, render }) {
  const [page, setPage] = useState(0)
  const { data, error, retry } = request
  if (!data) return <State error={error} retry={retry} />
  if (!data.length) return <p className="ops-state">{empty}</p>
  const limit = 15
  const last = Math.ceil(data.length / limit) - 1
  const index = Math.min(page, last)
  return (
    <>
      <div className="ops-table" tabIndex={0} role="region" aria-label="Records">
        <table>
          <thead>
            <tr>
              {headings.map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{data.slice(index * limit, (index + 1) * limit).map(render)}</tbody>
        </table>
      </div>
      {last > 0 && (
        <div className="ops-pages">
          <button
            aria-label="Previous page"
            className="ops-icon"
            disabled={index === 0}
            onClick={() => setPage(index - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {index + 1} / {last + 1} · {data.length} records
          </span>
          <button
            aria-label="Next page"
            className="ops-icon"
            disabled={index === last}
            onClick={() => setPage(index + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </>
  )
}

function SearchBox({ value, setValue, placeholder }) {
  return (
    <label className="ops-search">
      <Search size={16} />
      <input
        type="search"
        maxLength={140}
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    </label>
  )
}

function BookingsReport() {
  const [search, setSearch] = useState('')
  const [params, setParams] = useSearchParams()
  const programs = useResource('/admin/concerts')
  const query = new URLSearchParams(params)
  query.delete('format')
  query.set('search', search.trim())
  const path = '/admin/bookings?' + query
  const request = useResource(path)
  const [confirm, dialog] = useAction(request.retry)
  function filter(name, options) {
    return (
      <select
        aria-label={name}
        value={params.get(name) || options[0][0]}
        onChange={(e) => {
          const next = new URLSearchParams(params)
          next.set(name, e.target.value)
          setParams(next, { replace: true })
        }}
      >
        {options.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    )
  }
  return (
    <>
      <div className="ops-title">
        <h2>Booking reports</h2>
        <a className="btn btn-outline" download href={'/api' + path + '&format=csv'}>
          <Download /> Export CSV
        </a>
      </div>
      <div className="ops-filters">
        <SearchBox value={search} setValue={setSearch} placeholder="Customer, booking or payment" />
        {filter('concertId', [['', 'All concerts'], ...(programs.data || []).map((p) => [p.id, p.name])])}
        {filter('status', [
          ['', 'All bookings'],
          ['confirmed', 'Confirmed'],
          ['cancelled', 'Cancelled'],
        ])}
        {filter('sort', [
          ['recent', 'Newest first'],
          ['oldest', 'Oldest first'],
          ['highest', 'Highest value'],
          ['lowest', 'Lowest value'],
          ['concert', 'Concert name'],
        ])}
      </div>
      <List
        key={path}
        request={request}
        headings={['Booking', 'Customer', 'Show & seats', 'Payment', 'Status', 'Action']}
        empty="No matching bookings."
        render={(row) => (
          <tr key={row.id}>
            <td>
              {row.id}
              <small>{timeStamp(row.createdAt)}</small>
            </td>
            <td>
              {row.customer}
              <small>{row.email}</small>
            </td>
            <td>
              {row.concert}
              <small>{row.seats}</small>
            </td>
            <td>
              {money(row.amount)}
              <small>
                {row.provider} · {row.method}
              </small>
              {row.reference && <small>{row.reference}</small>}
            </td>
            <td>
              <Status value={row.status} />
              {row.refundStatus && (
                <small>
                  Refund {money(row.refundAmount)} · {row.refundStatus}
                </small>
              )}
              {row.cancelledAt && <small>{timeStamp(row.cancelledAt)}</small>}
            </td>
            <td>
              {row.status === 'confirmed' && !row.checked ? (
                <button
                  className="ops-link danger"
                  onClick={() =>
                    confirm({
                      label: 'Cancel booking',
                      message:
                        'Invalidate all tickets for ' +
                        row.customer +
                        ' at ' +
                        row.concert +
                        ' and request a full refund of ' +
                        money(row.amount) +
                        '?',
                      path: '/admin/bookings/' + row.id + '/cancel',
                      success: 'Booking cancelled. Check refund progress in Refunds.',
                    })
                  }
                >
                  Cancel
                </button>
              ) : row.checked ? (
                'Admitted'
              ) : (
                'Closed'
              )}
            </td>
          </tr>
        )}
      />
      {dialog}
    </>
  )
}

function Holds() {
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    async function read() {
      try {
        const rows = await api('/admin/holds', { signal: controller.signal })
        if (controller.signal.aborted) return
        setResult(rows)
        setError(null)
      } catch (e) {
        if (controller.signal.aborted) return
        setError(e)
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 3000)
    }
    read()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [])
  return (
    <>
      <div className="ops-title">
        <h2>Active reservations</h2>
        <p className="ops-sub">Updates every 3 seconds</p>
      </div>
      {error ? (
        <p role="alert" className="ops-state">
          Couldn’t refresh holds. Reconnecting…
        </p>
      ) : (
        <List
          request={{ data: result }}
          headings={['Owner', 'Concert', 'Seats', 'Subtotal', 'Expires (IST)']}
          empty="No seats are currently held."
          render={(row) => (
            <tr key={row.id}>
              <td>
                {row.owner}
                <small>{row.email}</small>
              </td>
              <td>{row.concert}</td>
              <td>{row.seats}</td>
              <td>{money(row.subtotal)}</td>
              <td>{timeStamp(row.expiresAt)}</td>
            </tr>
          )}
        />
      )}
    </>
  )
}

function Payments() {
  const orders = useResource('/admin/payment-orders')
  const sales = useResource('/admin/bookings')
  const [confirm, dialog] = useAction(() => {
    orders.retry()
    sales.retry()
  })
  return (
    <>
      <div className="ops-title">
        <h2>Razorpay test orders</h2>
        <button
          className="ops-icon"
          aria-label="Refresh payments"
          onClick={() => {
            orders.retry()
            sales.retry()
          }}
        >
          <RefreshCw size={17} />
        </button>
      </div>
      <List
        request={orders}
        headings={['Order', 'Customer', 'Last update', 'Value', 'Status', 'Action']}
        empty="No Razorpay test orders yet. Offline simulations appear in the payment ledger."
        render={(row) => (
          <tr key={row.holdId}>
            <td>{row.orderId || 'Awaiting provider'}</td>
            <td>
              {row.name}
              <small>{row.email}</small>
            </td>
            <td>{timeStamp(row.updatedAt)}</td>
            <td>{money(row.amount)}</td>
            <td>
              <Status value={row.status} />
            </td>
            <td>
              {row.orderId && !['paid', 'refund_requested'].includes(row.status) ? (
                <button
                  className="ops-link"
                  onClick={() =>
                    confirm({
                      label: 'Reconcile order',
                      message:
                        'Check ' + row.orderId + ' with Razorpay Test Mode and apply any verified capture?',
                      path: '/admin/payment-orders/' + encodeURIComponent(row.orderId) + '/reconcile',
                      success: 'Reconciliation finished.',
                    })
                  }
                >
                  Reconcile
                </button>
              ) : (
                row.bookingId || '—'
              )}
            </td>
          </tr>
        )}
      />
      <h2 className="ops-analytics">Payment ledger</h2>
      <List
        request={sales}
        headings={['Receipt', 'Booking', 'Method', 'Captured', 'Value', 'Refund']}
        empty="No payments yet."
        render={(row) => (
          <tr key={row.id}>
            <td>{row.reference || row.provider}</td>
            <td>{row.id}</td>
            <td>{row.method}</td>
            <td>{timeStamp(row.createdAt)}</td>
            <td>{money(row.amount)}</td>
            <td>{row.refundStatus ? <Status value={row.refundStatus} /> : '—'}</td>
          </tr>
        )}
      />
      {dialog}
    </>
  )
}

function Refunds() {
  const request = useResource('/admin/refunds')
  const [confirm, dialog] = useAction(request.retry)
  return (
    <>
      <div className="ops-title">
        <h2>Refunds</h2>
        <button className="ops-icon" aria-label="Refresh refunds" onClick={request.retry}>
          <RefreshCw size={17} />
        </button>
      </div>
      <List
        request={request}
        headings={['Booking', 'Payment', 'Reason', 'Amount', 'Last update', 'Status', 'Action']}
        empty="No refunds to review."
        render={(row) => (
          <tr key={row.id}>
            <td>{row.bookingId || 'Unallocated'}</td>
            <td>
              {row.paymentId}
              <small>{row.reference}</small>
            </td>
            <td>{pretty(row.reason)}</td>
            <td>{money(row.amount)}</td>
            <td>{timeStamp(row.updatedAt)}</td>
            <td>
              <Status value={row.status} />
              {row.error && <small>{row.error}</small>}
            </td>
            <td>
              {row.status !== 'successful' ? (
                <button
                  className="ops-link"
                  onClick={() =>
                    confirm({
                      label: 'Review refund',
                      message:
                        'Check the status for ' +
                        money(row.amount) +
                        ' and retry if needed? This uses the original refund reference.',
                      path: '/admin/refunds/' + row.id + '/retry',
                      success: 'Refund status refreshed.',
                    })
                  }
                >
                  {row.status === 'processing' ? 'Check status' : 'Retry'}
                </button>
              ) : (
                'Closed'
              )}
            </td>
          </tr>
        )}
      />
      {dialog}
    </>
  )
}

function UsersPanel() {
  const { user } = useSession()
  const [search, setSearch] = useState('')
  const request = useResource('/admin/users')
  const [confirm, dialog] = useAction(request.retry)
  const rows = request.data?.filter((r) =>
    (r.name + ' ' + r.email + ' ' + r.role).toLowerCase().includes(search.toLowerCase().trim()),
  )
  return (
    <>
      <div className="ops-title">
        <h2>Accounts &amp; access</h2>
        <SearchBox value={search} setValue={setSearch} placeholder="Name, email or role" />
      </div>
      <List
        key={search}
        request={{ ...request, data: rows }}
        headings={['Account', 'Joined', 'Role', 'Access', 'Manage']}
        empty="No matching accounts."
        render={(row) => {
          const current = row.id === user.id
          const canManage = !current && !row.legacy
          const change = (patch) =>
            confirm({
              label: 'Update access',
              message:
                'Change ' +
                row.email +
                ' to ' +
                (patch.role || row.role) +
                ' with ' +
                ((patch.disabled ?? row.disabled) ? 'suspended' : 'active') +
                ' access? This will sign them out.',
              path: '/admin/users/' + row.id,
              method: 'PATCH',
              body: { role: row.role, disabled: row.disabled, ...patch },
              success: 'Account access updated.',
            })
          return (
            <tr key={row.id}>
              <td>
                {row.name}
                {current && ' (you)'}
                <small>{row.email}</small>
              </td>
              <td>{eventDate(row.createdAt)}</td>
              <td>
                <select
                  aria-label={'Role for ' + row.name}
                  value={row.role}
                  disabled={!canManage}
                  onChange={(e) => change({ role: e.target.value })}
                >
                  <option value="user">Customer</option>
                  <option value="validator">Validator</option>
                  <option value="admin">Administrator</option>
                </select>
              </td>
              <td>
                <Status value={row.disabled ? 'suspended' : 'active'} />
              </td>
              <td>
                {canManage ? (
                  <button className="ops-link" onClick={() => change({ disabled: !row.disabled })}>
                    {row.disabled ? 'Restore' : 'Suspend'}
                  </button>
                ) : row.legacy ? (
                  'Legacy'
                ) : (
                  'Protected'
                )}
              </td>
            </tr>
          )
        }}
      />
      {dialog}
    </>
  )
}
