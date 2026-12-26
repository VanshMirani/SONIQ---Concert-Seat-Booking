import { randomUUID } from 'node:crypto'
import { ApiError } from './catalog.js'
import { transaction } from './database.js'

const tiers = ['VIP', 'Premium', 'Gold', 'Silver']
const statuses = ['draft', 'published', 'archived']
const posterPaths = new Set(
  [
    'neon-nights',
    'electric-horizon',
    'midnight-frequencies',
    'bass-republic',
    'echoes-unplugged',
    'beyond-the-sound',
  ].map((id) => '/art/' + id + '.webp'),
)

function invalid(message) {
  throw new ApiError(400, 'INVALID_INPUT', message)
}

function locked(message) {
  throw new ApiError(409, 'EVENT_LOCKED', message)
}

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    invalid(`${name} must be between ${min} and ${max}.`)
  return value
}

function clean(value, length, name) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > length ||
    /\p{Cc}/u.test(value.replace(/[\n\r\t]/g, ''))
  ) {
    invalid(`Provide a valid ${name} of up to ${length} characters.`)
  }
  return value.trim()
}

function parseSections(sections) {
  if (!Array.isArray(sections) || sections.length !== tiers.length)
    invalid('Include all four ticket sections.')
  let rows = 0
  const parsed = tiers.map((category) => {
    const section = sections.find((s) => s?.category === category)
    if (!section) invalid('Each ticket section must appear once.')
    const count = integer(section.rows, 1, 23, 'Rows')
    rows += count
    return {
      category,
      rows: count,
      columns: integer(section.columns, 3, 24, 'Seats per row'),
      price: integer(section.price, 100, 10000000, 'Price in paise'),
    }
  })
  if (rows > 26) invalid('The seating plan can contain up to 26 rows.')
  return parsed
}

// Store only raster images. No filenames, scripts, remote URLs or arbitrary data URLs.
async function artwork(client, input, previous) {
  if (typeof input !== 'string') invalid('Choose a concert poster.')
  if (posterPaths.has(input) || (previous && previous === input)) return input
  const prefix = /^data:image\/(jpeg|png|webp);base64,/.exec(input)
  if (!prefix) invalid('Use a JPEG, WebP or PNG poster.')
  const bytes = Buffer.from(input.slice(prefix[0].length), 'base64')
  const mime = prefix[1]
  const validType = {
    png:
      bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.subarray(12, 16).toString() === 'IHDR',
    jpeg: bytes.subarray(0, 3).toString('hex') === 'ffd8ff' && bytes.subarray(-2).toString('hex') === 'ffd9',
    webp: bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP',
  }
  if (!validType[mime] || bytes.length < 32 || bytes.length > 3 * 1024 ** 2)
    invalid('Choose a valid image up to 3 MB.')
  const id = randomUUID()
  await client.query('INSERT INTO artwork(id, mime, bytes) VALUES ($1,$2,$3)', [id, 'image/' + mime, bytes])
  return '/api/artwork/' + id
}

// Compute the editor state from actual inventory. xmin changes on every concert edit.
async function concerts(client, now, id = null) {
  const result = await client.query(
    `
    SELECT c.id, c.name, c.performer, c.starts_at AS "startsAt", c.city, c.venue,
      c.duration_minutes AS "durationMinutes", c.genre, c.description, c.artwork, c.featured, c.trending,
      c.status, c.cancellation_hours AS "cancellationHours", c.refund_percent AS "refundPercent",
      c.xmin::text AS version, EXISTS(SELECT 1 FROM holds h WHERE h.concert_id = c.id) AS "layoutLocked",
      EXISTS(SELECT 1 FROM bookings b WHERE b.concert_id = c.id) AS "hasBookings",
      a.sections, a.total, a.reserved, a.sold, a."checkedIn"
    FROM concerts c
    JOIN LATERAL (
      SELECT json_agg(json_build_object('category', category, 'rows', rows, 'columns', columns, 'price', price)
        ORDER BY firstrow) AS sections,
        sum(capacity)::int AS total, sum(reserved)::int AS reserved, sum(sold)::int AS sold,
        sum(checked_in)::int AS "checkedIn"
      FROM (
        SELECT s.category, min(s.row) AS firstrow, count(DISTINCT s.row) AS rows, max(s.number) AS columns,
          min(s.price) AS price, count(*) AS capacity,
          count(*) FILTER (WHERE h.status='active' AND h.expires_at > $1) AS reserved,
          count(s.booking_id) AS sold, count(ci.booking_id) AS checked_in
        FROM seats s LEFT JOIN holds h ON h.id=s.hold_id
        LEFT JOIN checkins ci ON ci.booking_id=s.booking_id AND ci.seat_id=s.id
        WHERE s.concert_id=c.id GROUP BY s.category
      ) stats
    ) a ON true
    WHERE ($2::text IS NULL OR c.id=$2)
    ORDER BY c.starts_at, c.id`,
    [now, id],
  )
  return result.rows
}

async function saveConcert(pool, now, id, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Provide a concert.')
  return transaction(pool, async (client) => {
    let prev
    if (id) {
      // Match the lock order used by reservations and cancellations.
      await client.query('SELECT id FROM concerts WHERE id=$1 FOR UPDATE', [id])
      ;[prev] = await concerts(client, now(), id)
      if (!prev) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'Concert not found.')
      if (prev.status === 'cancelled') locked('Cancelled concerts cannot be edited.')
      if (input.version !== prev.version) locked('This event was updated. Refresh before saving.')
    }
    const data = { ...prev, ...input }
    if (!statuses.includes(data.status)) invalid('Choose a publication status.')
    if (typeof data.featured !== 'boolean' || typeof data.trending !== 'boolean')
      invalid('Invalid event flags.')
    const sections = parseSections(data.sections)
    const event = {
      name: clean(data.name, 100, 'concert name'),
      performer: clean(data.performer, 100, 'artist'),
      startsAt: integer(data.startsAt, 1, 4102444799999, 'Start time'),
      city: clean(data.city, 80, 'city'),
      venue: clean(data.venue, 150, 'venue'),
      durationMinutes: integer(data.durationMinutes, 15, 1440, 'Duration in minutes'),
      genre: clean(data.genre, 40, 'genre'),
      description: clean(data.description, 4000, 'description'),
      cancellationHours: integer(data.cancellationHours, 0, 720, 'Cancellation deadline'),
      refundPercent: integer(data.refundPercent, 0, 100, 'Refund percentage'),
    }
    const rebuild =
      !prev ||
      sections.some((s, i) =>
        ['category', 'rows', 'columns'].some((key) => s[key] !== prev.sections[i]?.[key]),
      )
    const priceChange = prev && sections.some((s, i) => s.price !== prev.sections[i]?.price)
    const past = prev && prev.startsAt <= now()
    if (!past && event.startsAt <= now()) invalid('Choose a future start time.')
    if (prev) {
      if (prev.layoutLocked && rebuild) locked('Seat labels are locked by reservation history.')
      const protectedChange = [
        'name',
        'performer',
        'startsAt',
        'city',
        'venue',
        'durationMinutes',
        'cancellationHours',
        'refundPercent',
      ].some((key) => prev[key] !== event[key])
      if (prev.reserved && (protectedChange || priceChange || data.status !== prev.status))
        locked('Wait for active reservations to clear before changing prices, terms or availability.')
      if (prev.hasBookings && protectedChange)
        locked('Ticket details and cancellation terms are locked after a sale.')
      if (prev.sold && prev.startsAt + prev.durationMinutes * 60000 > now() && data.status !== 'published')
        locked('Use concert cancellation to release and refund sold seats.')
      if (
        past &&
        (protectedChange ||
          priceChange ||
          rebuild ||
          (data.status !== prev.status && data.status !== 'archived'))
      )
        locked('Only archival and editorial updates are allowed after a show begins.')
    }
    const concertId = id || 'show-' + randomUUID()
    const poster = await artwork(client, data.artwork, prev?.artwork)
    const values = [
      concertId,
      event.name,
      event.performer,
      event.startsAt,
      event.city,
      event.venue,
      event.durationMinutes,
      event.genre,
      event.description,
      poster,
      data.featured,
      data.trending,
      data.status,
      event.cancellationHours,
      event.refundPercent,
    ]
    if (prev) {
      await client.query(
        `UPDATE concerts SET name=$2, performer=$3, starts_at=$4, city=$5, venue=$6,
        duration_minutes=$7, genre=$8, description=$9, artwork=$10, featured=$11, trending=$12, status=$13,
        cancellation_hours=$14, refund_percent=$15 WHERE id=$1`,
        values,
      )
      if (rebuild) await client.query('DELETE FROM seats WHERE concert_id=$1', [concertId])
    } else {
      await client.query(
        `INSERT INTO concerts (id,name,performer,starts_at,city,venue,duration_minutes,genre,
        description,artwork,featured,trending,status,cancellation_hours,refund_percent)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        values,
      )
    }
    if (rebuild) {
      let start = 65
      for (const section of sections) {
        await client.query(
          `INSERT INTO seats (concert_id,id,row,number,category,price)
          SELECT $1, chr(r)||n::text, chr(r), n, $2, $3
          FROM generate_series($4::int,$5::int) AS r CROSS JOIN generate_series(1,$6::int) AS n`,
          [concertId, section.category, section.price, start, start + section.rows - 1, section.columns],
        )
        start += section.rows
      }
    } else if (priceChange) {
      // Prior hold and booking snapshots keep their original prices.
      for (const section of sections) {
        await client.query('UPDATE seats SET price=$1 WHERE concert_id=$2 AND category=$3', [
          section.price,
          concertId,
          section.category,
        ])
      }
    }
    return (await concerts(client, now(), concertId))[0]
  })
}

async function overview(pool, time, days) {
  const day = 86400000
  const offset = 19800000 // Align the daily aggregation with concert dates in IST.
  const start = Math.floor((time + offset) / day) * day - offset - (days - 1) * day
  const {
    rows: [stats],
  } = await pool.query(
    `
    SELECT
      (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM concerts) AS concerts,
      (SELECT count(*) FROM bookings) AS bookings,
      (SELECT count(*) FROM booking_seats WHERE released_at IS NOT NULL) AS cancelled,
      (SELECT count(*) FROM checkins JOIN booking_seats USING (booking_id, seat_id)
        WHERE released_at IS NULL) AS attendance,
      (SELECT coalesce(sum(amount),0)::bigint FROM payments) AS gross,
      (SELECT coalesce(sum(amount),0)::bigint FROM refunds
        WHERE status='successful' AND booking_id IS NOT NULL) AS refunded,
      count(*) FILTER (WHERE c.status='published' AND c.starts_at>$1 AND s.booking_id IS NULL
        AND (h.id IS NULL OR h.status<>'active' OR h.expires_at<=$1)) AS available,
      count(*) FILTER (WHERE h.status='active' AND h.expires_at>$1) AS reserved,
      count(s.booking_id) AS sold
    FROM seats s JOIN concerts c ON c.id=s.concert_id LEFT JOIN holds h ON h.id=s.hold_id`,
    [time],
  )
  const daily = await pool.query(
    `
    SELECT ((created_at-$1::bigint)/86400000)::int AS idx, count(*) AS bookings,
      sum(amount)::bigint AS revenue FROM payments WHERE created_at >= $1
      GROUP BY idx ORDER BY idx`,
    [start],
  )
  const series = Array.from({ length: days }, (_, i) => ({ date: start + i * day, bookings: 0, revenue: 0 }))
  for (const { idx, bookings, revenue } of daily.rows)
    if (series[idx]) Object.assign(series[idx], { bookings, revenue })
  return { ...stats, series, serverTime: time }
}

const reportSort = new Map([
  ['recent', 'b.created_at DESC'],
  ['oldest', 'b.created_at ASC'],
  ['highest', 'p.amount DESC'],
  ['lowest', 'p.amount ASC'],
  ['concert', 'c.name ASC'],
])

async function report(pool, query) {
  const { search = '', concertId = '', status = '', sort = 'recent' } = query
  if (
    ![search, concertId, status].every((x) => typeof x === 'string' && x.length <= 140) ||
    !reportSort.has(sort) ||
    !['', 'confirmed', 'cancelled'].includes(status)
  )
    invalid('Invalid report filters.')
  return (
    await pool.query(
      `
    SELECT b.id, b.status, b.created_at AS "createdAt", b.cancelled_at AS "cancelledAt", c.id AS "concertId",
      c.name AS concert, u.name AS customer, u.email, p.provider, p.reference, p.method, p.amount,
      a.seats, a.checked, r.amount AS "refundAmount", r.status AS "refundStatus"
    FROM bookings b JOIN holds h ON h.id=b.hold_id JOIN concerts c ON c.id=b.concert_id
    JOIN users u ON u.id=h.user_id JOIN payments p ON p.booking_id=b.id
    JOIN LATERAL (
      SELECT string_agg(bs.seat_id, ', ' ORDER BY bs.seat_id) AS seats, count(ci.seat_id) AS checked
      FROM booking_seats bs LEFT JOIN checkins ci ON ci.booking_id=bs.booking_id AND ci.seat_id=bs.seat_id
      WHERE bs.booking_id=b.id
    ) a ON true
    LEFT JOIN refunds r ON r.booking_id=b.id
    WHERE ($1 = '' OR strpos(lower(concat_ws(' ',b.id,c.name,u.name,u.email,p.reference)),lower($1)) > 0)
      AND ($2 = '' OR c.id=$2) AND ($3 = '' OR b.status=$3)
    ORDER BY ${reportSort.get(sort)}, b.id`,
      [search.trim(), concertId, status],
    )
  ).rows
}

// Quote every cell and neutralize spreadsheet formulas in user-supplied fields.
function csvValue(value) {
  const text = String(value ?? '').replace(/[\r\n\t]/g, ' ')
  return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"'
}

function sendCsv(res, rows) {
  const headings = [
    'id',
    'concert',
    'customer',
    'email',
    'seats',
    'status',
    'createdAt',
    'cancelledAt',
    'provider',
    'method',
    'reference',
    'amount',
    'refundAmount',
    'refundStatus',
    'checked',
  ]
  const lines = [headings.map((key) => (['amount', 'refundAmount'].includes(key) ? key + 'Paise' : key))]
  for (const row of rows)
    lines.push(
      headings.map((key) =>
        ['createdAt', 'cancelledAt'].includes(key) && row[key] ? new Date(row[key]).toISOString() : row[key],
      ),
    )
  return res
    .attachment('soniq-bookings.csv')
    .type('text/csv')
    .send(lines.map((line) => line.map(csvValue).join(',')).join('\r\n'))
}

export function registerAdmin(api, { pool, now, roles }) {
  const admin = roles('admin')
  api.get('/artwork/:id', async (req, res) => {
    const {
      rows: [image],
    } = await pool.query('SELECT mime,bytes FROM artwork WHERE id=$1', [req.params.id])
    if (!image) throw new ApiError(404, 'NO_POSTER', 'Poster not found.')
    res
      .set({
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      })
      .type(image.mime)
      .send(image.bytes)
  })
  api.get('/admin/overview', admin, async (req, res) => {
    const days = Number(req.query.days ?? 7)
    if (![7, 30, 90].includes(days)) invalid('Select 7, 30 or 90 days.')
    res.json(await overview(pool, now(), days))
  })
  api.get('/admin/concerts', admin, async (req, res) => res.json(await concerts(pool, now())))
  api.post('/admin/concerts', admin, async (req, res) =>
    res.status(201).json(await saveConcert(pool, now, null, req.body)),
  )
  api.put('/admin/concerts/:id', admin, async (req, res) =>
    res.json(await saveConcert(pool, now, req.params.id, req.body)),
  )
  api.get('/admin/holds', admin, async (req, res) => {
    const result = await pool.query(
      `
      SELECT h.id, c.name AS concert, u.name AS owner, u.email, h.expires_at AS "expiresAt",
        string_agg(hs.seat_id, ', ' ORDER BY hs.seat_id) AS seats, sum(hs.price)::bigint AS subtotal
      FROM holds h JOIN concerts c ON c.id=h.concert_id JOIN users u ON u.id=h.user_id
      JOIN hold_seats hs ON hs.hold_id=h.id WHERE h.status='active' AND h.expires_at>$1
      GROUP BY h.id,c.name,u.id ORDER BY h.expires_at`,
      [now()],
    )
    res.json(result.rows)
  })
  api.get('/admin/bookings', admin, async (req, res) => {
    const rows = await report(pool, req.query)
    if (req.query.format === 'csv') return sendCsv(res, rows)
    res.json(rows)
  })
  api.get('/admin/users', admin, async (req, res) => {
    res.json(
      (
        await pool.query(
          'SELECT id,name,email,role,disabled,(password_hash IS NULL) AS legacy,created_at AS "createdAt" FROM users ORDER BY created_at DESC, id DESC',
        )
      ).rows,
    )
  })
  api.patch('/admin/users/:id', admin, async (req, res) => {
    const id = integer(Number(req.params.id), 1, 2147483647, 'Account ID')
    const { role, disabled } = req.body || {}
    if (!['user', 'admin', 'validator'].includes(role) || typeof disabled !== 'boolean')
      invalid('Invalid account settings.')
    if (req.user.id === id) locked('You cannot change your own role or suspend your own account.')
    const user = await transaction(pool, async (client) => {
      // Lock both accounts in the same order so concurrent administrators
      // cannot revoke one another and leave the site without an administrator.
      const { rows } = await client.query(
        'SELECT id, role, disabled FROM users WHERE id IN ($1,$2) AND password_hash IS NOT NULL ORDER BY id FOR UPDATE',
        [id, req.user.id],
      )
      if (!rows.some((row) => row.id === req.user.id && !row.disabled && row.role === 'admin'))
        throw new ApiError(403, 'FORBIDDEN', 'Your permissions changed. Sign in again.')
      if (!rows.some((row) => row.id === id))
        throw new ApiError(404, 'INVALID_USER', 'This account is unavailable.')
      await client.query('DELETE FROM sessions WHERE user_id=$1', [id])
      await client.query('DELETE FROM password_resets WHERE user_id=$1', [id])
      return (
        await client.query(
          'UPDATE users SET role=$1,disabled=$2 WHERE id=$3 RETURNING id,name,email,role,disabled',
          [role, disabled, id],
        )
      ).rows[0]
    })
    res.json(user)
  })
}
