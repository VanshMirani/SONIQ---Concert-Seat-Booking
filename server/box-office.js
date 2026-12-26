import { randomBytes, randomUUID } from 'node:crypto'
import { ApiError, getConcert } from './catalog.js'
import { transaction } from './database.js'
import { registerPayments } from './payments.js'
import { bookingDetails, registerTickets } from './tickets.js'

const HOLD_MS = 5 * 60 * 1000
const invalid = () => new ApiError(400, 'INVALID_PAYMENT', 'Please check your payment details.')
const unavailable = () =>
  new ApiError(409, 'SEAT_UNAVAILABLE', 'One or more seats are no longer available. Please choose again.')

function quote(seats) {
  const subtotal = seats.reduce((sum, seat) => sum + seat.price, 0)
  const fee = Math.round((subtotal * 5) / 100)
  return { seats, subtotal, fee, total: subtotal + fee }
}

// BEGIN IMMEDIATE serializes inventory changes. Both updates share the same
// transaction so no competing reservation can claim a partially released group.
async function releaseExpired(client, now, concertId = null) {
  const { rows: expired } = await client.query(
    `UPDATE holds SET status='expired' WHERE status='active' AND expires_at <= $1
      AND ($2 IS NULL OR concert_id=$2) RETURNING id`,
    [now, concertId],
  )
  if (expired.length)
    await client.query(
      'UPDATE seats SET hold_id=NULL WHERE booking_id IS NULL AND hold_id IN (SELECT value FROM json_each($1))',
      [JSON.stringify(expired.map((hold) => hold.id))],
    )
}

async function lockHold(client, id, user, now) {
  if (typeof id !== 'string' || !id || id.length > 100 || id.includes('\0')) throw invalid()
  const {
    rows: [event],
  } = await client.query(
    `SELECT c.status FROM concerts c JOIN holds h ON h.concert_id=c.id
    WHERE h.id=$1`,
    [id],
  )
  const {
    rows: [hold],
  } = await client.query(
    `
    SELECT id,status,user_id AS "userId",concert_id AS "concertId",expires_at AS "expiresAt"
    FROM holds WHERE id=$1`,
    [id],
  )
  if (!hold) throw new ApiError(404, 'HOLD_NOT_FOUND', 'Reservation not found.')
  if (user && hold.userId !== user.id)
    throw new ApiError(403, 'FORBIDDEN', 'This reservation belongs to a different user.')
  hold.published = event.status === 'published'
  if (hold.status === 'active' && hold.expiresAt <= now()) {
    await release(client, hold, 'expired')
  }
  if (hold.status === 'confirmed') {
    const {
      rows: [booking],
    } = await client.query('SELECT id FROM bookings WHERE hold_id=$1', [id])
    hold.bookingId = booking.id
  }
  return hold
}

async function release(client, hold, status) {
  await client.query('UPDATE holds SET status=$2 WHERE id=$1', [hold.id, status])
  await client.query('UPDATE seats SET hold_id=NULL WHERE hold_id=$1 AND booking_id IS NULL', [hold.id])
  hold.status = status
}

async function details(client, hold, now, gateway) {
  const { id, status, concertId, expiresAt, bookingId = null } = hold
  const { rows: seats } = await client.query(
    `
    SELECT s.id, s.row, s.number, s.category, hs.price
    FROM hold_seats hs JOIN seats s ON s.concert_id=hs.concert_id AND s.id=hs.seat_id
    WHERE hs.hold_id=$1 ORDER BY s.row,s.number`,
    [id],
  )
  const concert = await getConcert(client, now(), concertId, true)
  const payment = gateway
    ? (await client.query('SELECT status FROM payment_orders WHERE hold_id=$1', [id])).rows[0]
    : null
  return {
    id,
    status,
    bookingId,
    expiresAt,
    serverTime: now(),
    concert,
    ...quote(seats),
    paymentMode: gateway ? 'razorpay' : 'simulation',
    paymentStatus: payment?.status ?? null,
  }
}

async function reserve(client, now, user, { concertId, seatIds }) {
  if (
    typeof concertId !== 'string' ||
    !concertId ||
    concertId.includes('\0') ||
    !Array.isArray(seatIds) ||
    seatIds.length < 1 ||
    seatIds.length > 6 ||
    new Set(seatIds).size !== seatIds.length ||
    seatIds.some((id) => typeof id !== 'string' || !/^[A-Z][1-9][0-9]?$/.test(id))
  ) {
    throw new ApiError(400, 'INVALID_SEATS', 'Choose a concert and one to six distinct seats.')
  }
  const {
    rows: [concert],
  } = await client.query("SELECT starts_at FROM concerts WHERE id=$1 AND status='published'", [
    concertId,
  ])
  if (!concert) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'Concert unavailable.')
  await releaseExpired(client, now(), concertId)
  const requested = JSON.stringify(seatIds)
  const { rows: seats } = await client.query(
    `SELECT id FROM seats WHERE concert_id=$1 AND id IN (SELECT value FROM json_each($2))
      AND hold_id IS NULL AND booking_id IS NULL`,
    [concertId, requested],
  )
  if (seats.length !== seatIds.length) throw unavailable()
  const start = now()
  if (concert.starts_at <= start) throw new ApiError(409, 'SALES_CLOSED', 'This concert has already started.')
  const id = randomUUID(),
    expiresAt = Math.min(start + HOLD_MS, concert.starts_at)
  await client.query(
    `INSERT INTO holds(id,user_id,concert_id,status,created_at,expires_at)
    VALUES ($1,$2,$3,'active',$4,$5)`,
    [id, user.id, concertId, start, expiresAt],
  )
  const claimed = await client.query(
    `UPDATE seats SET hold_id=$1 WHERE concert_id=$2 AND id IN (SELECT value FROM json_each($3))
      AND booking_id IS NULL AND hold_id IS NULL`,
    [id, concertId, requested],
  )
  if (claimed.rowCount !== seatIds.length) throw unavailable()
  const assigned = await client.query(
    `INSERT INTO hold_seats (hold_id,concert_id,seat_id,price)
    SELECT hold_id,concert_id,id,price FROM seats WHERE hold_id=$1 AND concert_id=$2`,
    [id, concertId],
  )
  if (assigned.rowCount !== seatIds.length) throw unavailable()
  return { id, concertId, status: 'active', expiresAt }
}

function ensureActive(hold, now) {
  if (hold.status === 'expired' || (hold.status === 'active' && hold.expiresAt <= now()))
    throw new ApiError(410, 'HOLD_EXPIRED', 'Your reservation has expired. Please choose seats again.')
  if (hold.status !== 'active' || !hold.published)
    throw new ApiError(409, 'HOLD_INACTIVE', 'This reservation is no longer active.')
}

async function pricedSeats(client, hold, now) {
  ensureActive(hold, now)
  const { rows: seats } = await client.query(
    `SELECT hs.seat_id,hs.price,s.hold_id,s.booking_id FROM hold_seats hs
    JOIN seats s ON s.concert_id=hs.concert_id AND s.id=hs.seat_id
    WHERE hs.hold_id=$1 ORDER BY s.id`,
    [hold.id],
  )
  ensureActive(hold, now)
  if (!seats.length || seats.some((s) => s.hold_id !== hold.id || s.booking_id !== null)) throw unavailable()
  return quote(seats)
}

// Called only for a validated simulation or a verified Razorpay capture.
// The deferred payment FK, booking, held-seat conversion and ticket issuance
// all commit together. Never contact the gateway with these locks held.
async function confirm(client, now, hold, { amount, method, outcome, idempotencyKey, provider, reference }) {
  const {
    rows: [prior],
  } = await client.query('SELECT * FROM payments WHERE idempotency_key=$1', [idempotencyKey])
  if (prior) {
    if (
      prior.booking_id !== hold.bookingId ||
      prior.amount !== amount ||
      prior.method !== method ||
      prior.provider !== provider ||
      outcome !== 'success'
    )
      throw new ApiError(409, 'KEY_REUSED', 'This payment key has already been used for a different request.')
    return prior.booking_id
  }
  const { total, seats } = await pricedSeats(client, hold, now)
  if (amount !== total)
    throw new ApiError(400, 'AMOUNT_MISMATCH', 'The amount does not match your reservation.')
  if (outcome === 'failed')
    throw new ApiError(
      402,
      'PAYMENT_FAILED',
      'Demo payment failed. Your seats are still held. Try again before time runs out.',
    )
  const id = 'SQ-' + randomBytes(8).toString('hex').toUpperCase()
  const stamp = now()
  const payment = await client.query(
    `INSERT INTO payments(idempotency_key,booking_id,amount,method,created_at,provider,reference)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(idempotency_key) DO NOTHING`,
    [idempotencyKey, id, amount, method, stamp, provider, reference || 'SIM-' + id],
  )
  if (!payment.rowCount) throw new ApiError(409, 'KEY_REUSED', 'This payment key has already been used.')
  await client.query('INSERT INTO bookings(id,hold_id,concert_id,created_at) VALUES($1,$2,$3,$4)', [
    id,
    hold.id,
    hold.concertId,
    stamp,
  ])
  const assigned = await client.query(
    `INSERT INTO booking_seats(booking_id,concert_id,seat_id,price,ticket_code)
    SELECT $1,concert_id,seat_id,price,soniq_ticket() FROM hold_seats WHERE hold_id=$2 ON CONFLICT DO NOTHING`,
    [id, hold.id],
  )
  const sold = await client.query(
    `UPDATE seats SET booking_id=$1, hold_id=NULL WHERE concert_id=$2
    AND hold_id=$3 AND booking_id IS NULL`,
    [id, hold.concertId, hold.id],
  )
  const converted = await client.query(
    `UPDATE holds SET status='confirmed' WHERE id=$1 AND status='active' AND expires_at>$2`,
    [hold.id, now()],
  )
  if (assigned.rowCount !== seats.length || sold.rowCount !== seats.length || converted.rowCount !== 1)
    throw unavailable()
  return id
}

export function registerCommerce(api, options) {
  const { pool, session, now, gateway, cleanupIntervalMs } = options
  const write = (fn) => transaction(pool, fn)
  const readHold = (client, hold) => details(client, hold, now, gateway)
  api.post('/holds', session, async (req, res) => {
    const result = await write(async (client) =>
      readHold(client, await reserve(client, now, req.user, req.body ?? {})),
    )
    res.status(201).json(result)
  })
  api.get('/holds/:id', session, async (req, res) => {
    res.json(
      await write(async (client) => readHold(client, await lockHold(client, req.params.id, req.user, now))),
    )
  })
  api.delete('/holds/:id', session, async (req, res) => {
    res.json(
      await write(async (client) => {
        const hold = await lockHold(client, req.params.id, req.user, now)
        if (hold.status === 'confirmed')
          throw new ApiError(409, 'ALREADY_BOOKED', 'This reservation has already been paid.')
        if (hold.status === 'active') await release(client, hold, 'cancelled')
        return readHold(client, hold)
      }),
    )
  })
  api.post('/payments/confirm', session, async (req, res) => {
    if (gateway)
      throw new ApiError(403, 'SIMULATION_DISABLED', 'Use Razorpay Test Mode to pay for this reservation.')
    const { holdId, amount, method, outcome, idempotencyKey } = req.body ?? {}
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !['upi', 'card', 'netbanking'].includes(method) ||
      !['success', 'failed'].includes(outcome) ||
      typeof idempotencyKey !== 'string' ||
      !/^[\w.:-]{1,128}$/.test(idempotencyKey)
    )
      throw invalid()
    const result = await write(async (client) => {
      const hold = await lockHold(client, holdId, req.user, now)
      const id = await confirm(client, now, hold, {
        amount,
        method,
        outcome,
        idempotencyKey,
        provider: 'simulation',
      })
      return bookingDetails(client, id, req.user, now)
    })
    res.json(result)
  })
  const { processRefund, maintain } = registerPayments(api, options, {
    lockHold,
    pricedSeats,
    confirm,
    release,
  })
  registerTickets(api, options, processRefund)

  if (!cleanupIntervalMs) return () => {}
  // A slow gateway must never starve inventory cleanup. Prevent overlap within
  // each worker and let shutdown finish in-flight work before closing the pool.
  function schedule(work, label) {
    let running
    const timer = setInterval(() => {
      if (running) return
      running = work()
        .catch(() => console.error(label + ' sweep failed. Retrying on next interval.'))
        .finally(() => {
          running = null
        })
    }, cleanupIntervalMs).unref()
    return () => {
      clearInterval(timer)
      return running
    }
  }
  const stopInventory = schedule(() => write((client) => releaseExpired(client, now())), 'Inventory')
  const stopPayments = schedule(maintain, 'Reconciliation')
  return () => Promise.all([stopInventory(), stopPayments()])
}
