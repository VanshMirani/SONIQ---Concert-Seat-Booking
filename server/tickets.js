import { randomUUID } from 'node:crypto'
import { ApiError } from './catalog.js'
import { transaction } from './database.js'

export async function bookingDetails(client, id, user, now) {
  const {
    rows: [record],
  } = await client.query(
    `
    SELECT b.hold_id AS "holdId", b.created_at AS "createdAt", b.status, b.cancelled_at AS "cancelledAt",
      u.id AS owner,u.name AS attendee,u.email,u.phone,p.amount,p.method,p.provider,
      p.reference,p.created_at AS "paidAt",c.id,c.name,c.performer,c.starts_at AS "startsAt",
      c.city,c.venue,c.duration_minutes AS "durationMinutes",c.genre,c.artwork,
      c.cancellation_hours AS "cancellationHours",c.refund_percent AS "refundPercent"
    FROM bookings b JOIN holds h ON h.id=b.hold_id JOIN users u ON u.id=h.user_id
    JOIN concerts c ON c.id=b.concert_id JOIN payments p ON p.booking_id=b.id WHERE b.id=$1`,
    [id],
  )
  if (!record) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'Ticket not found.')
  const {
    owner,
    attendee,
    email,
    phone,
    holdId,
    createdAt,
    status,
    cancelledAt,
    amount,
    method,
    provider,
    reference,
    paidAt,
    ...concert
  } = record
  if (user && owner !== user.id)
    throw new ApiError(403, 'FORBIDDEN', 'This ticket belongs to a different user.')
  const { rows: seats } = await client.query(
    `SELECT s.id,s.row,s.number,s.category,bs.price,
    CASE WHEN bs.released_at IS NULL THEN bs.ticket_code END AS "ticketCode",ci.checked_in_at AS "checkedInAt"
    FROM booking_seats bs JOIN seats s ON s.concert_id=bs.concert_id AND s.id=bs.seat_id
    LEFT JOIN checkins ci ON ci.booking_id=bs.booking_id AND ci.seat_id=bs.seat_id
    WHERE bs.booking_id=$1 ORDER BY s.row,s.number`,
    [id],
  )
  const {
    rows: [refund],
  } = await client.query(
    `SELECT id,amount,status,reference,reason,updated_at AS "updatedAt"
    FROM refunds WHERE booking_id=$1`,
    [id],
  )
  const subtotal = seats.reduce((total, seat) => total + seat.price, 0)
  const deadline = concert.startsAt - concert.cancellationHours * 3600000
  const eligible =
    status === 'confirmed' && now() < deadline && !seats.some((s) => s.checkedInAt !== null) && !refund
  const refundable = refund?.amount ?? (eligible ? Math.floor((amount * concert.refundPercent) / 100) : 0)
  return {
    id,
    holdId,
    createdAt,
    status,
    cancelledAt,
    user: { id: owner, name: attendee, email, phone },
    method,
    concert,
    seats,
    subtotal,
    fee: amount - subtotal,
    total: amount,
    receipt: { reference: reference || 'SIM-' + id, paidAt, provider },
    paymentStatus:
      refund?.status === 'successful'
        ? refund.amount === amount
          ? 'refunded'
          : 'partially refunded'
        : 'paid',
    cancellation: { eligible, deadline, refundable, nonRefundable: amount - refundable },
    refund: refund ?? null,
  }
}

export async function queueRefund(client, now, { bookingId = null, paymentId, provider, amount, reason }) {
  if (!amount) return null
  const {
    rows: [refund],
  } = await client.query(
    `INSERT INTO refunds
    (id,booking_id,payment_id,provider,amount,status,reason,created_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,'requested',$6,$7,$7)
    ON CONFLICT (payment_id) DO NOTHING RETURNING id`,
    [randomUUID(), bookingId, paymentId, provider, amount, reason, now()],
  )
  return refund?.id
}

// Locking the booking also serializes cancellation with check-in, even across
// different seats on the same ticket. Keep the historical assignments intact.
async function cancelBooking(client, id, user, now, reason, refundedExternally = false) {
  const event = await client.query(
    `SELECT c.id FROM concerts c JOIN bookings b ON b.concert_id=c.id
    WHERE b.id=$1 FOR SHARE OF c`,
    [id],
  )
  if (!event.rowCount) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'Ticket not found.')
  await client.query('SELECT id FROM bookings WHERE id=$1 FOR UPDATE', [id])
  const booking = await bookingDetails(client, id, user, now)
  if (booking.status === 'cancelled') return null
  const customer = reason === 'customer'
  if (customer && !booking.cancellation.eligible)
    throw new ApiError(
      409,
      'NOT_CANCELLABLE',
      'The cancellation deadline has passed or a ticket has been used.',
    )
  if (!refundedExternally && reason !== 'concert' && booking.seats.some((s) => s.checkedInAt !== null))
    throw new ApiError(409, 'ALREADY_USED', 'A ticket from this booking has already been used.')
  const stamp = now()
  await client.query("UPDATE bookings SET status='cancelled',cancelled_at=$2 WHERE id=$1", [id, stamp])
  // A provider-side refund may occur after admission. Void all codes but keep
  // occupied seats out of the sale inventory until the end of the show.
  const occupied = refundedExternally
    ? booking.seats.filter((s) => s.checkedInAt !== null).map((s) => s.id)
    : []
  const freed = await client.query(
    'UPDATE seats SET booking_id=NULL WHERE booking_id=$1 AND id<>ALL($2::text[])',
    [id, occupied],
  )
  const invalidated = await client.query(
    'UPDATE booking_seats SET released_at=$2 WHERE booking_id=$1 AND released_at IS NULL',
    [id, stamp],
  )
  if (
    freed.rowCount + occupied.length !== booking.seats.length ||
    invalidated.rowCount !== booking.seats.length
  )
    throw new ApiError(409, 'INCONSISTENT_TICKETS', 'This booking requires staff review.')
  return queueRefund(client, now, {
    bookingId: id,
    paymentId: booking.receipt.reference,
    provider: booking.receipt.provider,
    amount: customer ? booking.cancellation.refundable : booking.total,
    reason,
  })
}

// A full refund issued through Razorpay's dashboard has no local job. Treat a
// signed, processed refund for the exact payment and amount as an admin
// cancellation. Persist the final provider reference before any worker can
// observe the job so no second refund can be submitted.
export async function recordProviderRefund(pool, now, refund) {
  await transaction(pool, async (client) => {
    const {
      rows: [payment],
    } = await client.query(
      `SELECT booking_id FROM payments WHERE provider='razorpay' AND reference=$1 AND amount=$2`,
      [refund.payment_id, refund.amount],
    )
    if (!payment) return
    const id = await cancelBooking(client, payment.booking_id, null, now, 'admin', true)
    if (id)
      await client.query("UPDATE refunds SET status='successful', reference=$2, updated_at=$3 WHERE id=$1", [
        id,
        refund.id,
        now(),
      ])
  })
}

async function cancelConcert(client, id, now) {
  const {
    rows: [concert],
  } = await client.query('SELECT * FROM concerts WHERE id=$1 FOR UPDATE', [id])
  if (!concert) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'Concert not found.')
  if (concert.status === 'cancelled') return { cancelledBookings: 0, refunds: [] }
  if (concert.starts_at + concert.duration_minutes * 60000 <= now())
    throw new ApiError(409, 'CONCERT_ENDED', 'This concert has ended.')
  await client.query("UPDATE concerts SET status='cancelled' WHERE id=$1", [id])
  await client.query("UPDATE holds SET status='cancelled' WHERE concert_id=$1 AND status='active'", [id])
  await client.query('UPDATE seats SET hold_id=NULL WHERE concert_id=$1 AND hold_id IS NOT NULL', [id])
  const { rows } = await client.query(
    "SELECT id FROM bookings WHERE concert_id=$1 AND status='confirmed' ORDER BY id",
    [id],
  )
  const refunds = []
  for (const row of rows) {
    const refund = await cancelBooking(client, row.id, null, now, 'concert')
    if (refund) refunds.push(refund)
  }
  return { cancelledBookings: rows.length, refunds }
}

async function checkIn(client, now, user, { concertId, code }) {
  if (
    typeof concertId !== 'string' ||
    !concertId ||
    typeof code !== 'string' ||
    code.length > 120 ||
    !code.trim()
  )
    throw new ApiError(400, 'INVALID_TICKET', 'Choose an event and enter the ticket code.')
  const {
    rows: [concert],
  } = await client.query('SELECT * FROM concerts WHERE id=$1 FOR SHARE', [concertId])
  if (!concert) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'Concert not found.')
  const {
    rows: [ticket],
  } = await client.query(
    `SELECT bs.booking_id AS "bookingId",bs.seat_id AS "seatId",
      bs.concert_id,bs.released_at,b.status,u.name AS attendee,s.category
    FROM booking_seats bs JOIN bookings b ON b.id=bs.booking_id
    JOIN holds h ON h.id=b.hold_id JOIN users u ON u.id=h.user_id
    JOIN seats s ON s.concert_id=bs.concert_id AND s.id=bs.seat_id
    WHERE bs.ticket_code=$1 FOR UPDATE OF b`,
    [code.trim().toLowerCase()],
  )
  if (!ticket) throw new ApiError(404, 'INVALID_TICKET', 'No ticket matches this code.')
  if (ticket.concert_id !== concertId)
    throw new ApiError(409, 'WRONG_EVENT', 'This ticket is for another concert.')
  const refund = await client.query('SELECT 1 FROM refunds WHERE booking_id=$1', [ticket.bookingId])
  if (
    concert.status === 'cancelled' ||
    ticket.status !== 'confirmed' ||
    ticket.released_at !== null ||
    refund.rowCount
  )
    throw new ApiError(409, 'TICKET_INACTIVE', 'This ticket has been cancelled or refunded.')
  const checkedInAt = now()
  if (concert.starts_at + concert.duration_minutes * 60000 <= checkedInAt)
    throw new ApiError(409, 'CONCERT_ENDED', 'This concert has ended.')
  const { bookingId, seatId, attendee, category } = ticket
  const saved = await client.query(
    `INSERT INTO checkins(booking_id,seat_id,validator_id,checked_in_at)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [bookingId, seatId, user.id, checkedInAt],
  )
  if (!saved.rowCount) throw new ApiError(409, 'ALREADY_USED', 'This ticket has already been checked in.')
  return { bookingId, seatId, attendee, category, checkedInAt }
}

export function registerTickets(api, { pool, roles, session, now }, processRefund) {
  const staff = roles('admin', 'validator')
  const admin = roles('admin')
  api.get('/bookings', session, async (req, res) => {
    const list = await transaction(pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const { rows } = await client.query(
        `SELECT b.id FROM bookings b JOIN holds h ON h.id=b.hold_id
        WHERE h.user_id=$1 ORDER BY b.created_at DESC,b.id`,
        [req.user.id],
      )
      const bookings = []
      for (const row of rows) bookings.push(await bookingDetails(client, row.id, req.user, now))
      return bookings
    })
    res.json(list)
  })
  api.get('/bookings/:id', session, async (req, res) => {
    res.json(
      await transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return bookingDetails(client, req.params.id, req.user, now)
      }),
    )
  })
  function cancel(reason) {
    return async (req, res) => {
      const user = reason === 'customer' ? req.user : null
      const refund = await transaction(pool, (client) =>
        cancelBooking(client, req.params.id, user, now, reason),
      )
      if (refund) await processRefund(refund)
      res.json(await bookingDetails(pool, req.params.id, user, now))
    }
  }
  api.post('/bookings/:id/cancel', session, cancel('customer'))
  api.post('/admin/bookings/:id/cancel', admin, cancel('admin'))
  api.post('/admin/concerts/:id/cancel', admin, async (req, res) => {
    const { cancelledBookings, refunds } = await transaction(pool, (client) =>
      cancelConcert(client, req.params.id, now),
    )
    // Process small batches immediately. A durable queue handles large events.
    for (const id of refunds.slice(0, 3)) await processRefund(id)
    res.json({ cancelledBookings })
  })
  api.post('/scanner/check-in', staff, async (req, res) => {
    res.json(await transaction(pool, (client) => checkIn(client, now, req.user, req.body ?? {})))
  })
  api.get('/scanner/events', staff, async (req, res) => {
    const { rows } =
      await pool.query(`SELECT id,name,starts_at AS "startsAt",duration_minutes AS "durationMinutes",status,venue,city FROM concerts c
      WHERE c.status='published' OR EXISTS(SELECT 1 FROM bookings b WHERE b.concert_id=c.id)
      ORDER BY c.starts_at`)
    res.json(rows)
  })
  api.get('/scanner/attendance', staff, async (req, res) => {
    const id = req.query.concertId
    if (typeof id !== 'string' || !id) throw new ApiError(400, 'INVALID_INPUT', 'Choose a concert.')
    const {
      rows: [stats],
    } = await pool.query(
      `SELECT count(*) FILTER(WHERE released_at IS NULL)::int AS sold,
      count(ci.booking_id) FILTER (WHERE released_at IS NULL)::int AS "checkedIn" FROM booking_seats bs
      LEFT JOIN checkins ci ON ci.booking_id=bs.booking_id AND ci.seat_id=bs.seat_id WHERE bs.concert_id=$1`,
      [id],
    )
    const { rows: history } = await pool.query(
      `SELECT ci.seat_id AS "seatId",u.name AS attendee,ci.checked_in_at AS "checkedInAt",
      v.name AS validator,b.id AS "bookingId" FROM checkins ci JOIN users v ON v.id=ci.validator_id
      JOIN bookings b ON b.id=ci.booking_id JOIN holds h ON h.id=b.hold_id JOIN users u ON u.id=h.user_id
      WHERE b.concert_id=$1 ORDER BY ci.checked_in_at DESC LIMIT 100`,
      [id],
    )
    res.json({ ...stats, history })
  })
}
