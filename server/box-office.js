import { randomBytes, randomUUID } from 'node:crypto'
import { ApiError, getConcert } from './catalog.js'
import { transaction } from './database.js'

const HOLD_MS = 5 * 60 * 1000

function quote(seats) {
  const subtotal = seats.reduce((sum, seat) => sum + seat.price, 0)
  const fee = Math.round((subtotal * 5) / 100)
  return { seats, subtotal, fee, total: subtotal + fee }
}

function unavailable() {
  throw new ApiError(
    409,
    'SEAT_UNAVAILABLE',
    'One or more seats are no longer available. Please choose again.',
  )
}

function expireHolds(db, now) {
  const expired = db
    .prepare(
      `
    UPDATE holds SET status = 'expired'
    WHERE status = 'active' AND expires_at <= ? RETURNING id`,
    )
    .all(now)
  if (expired.length) {
    const release = db.prepare('UPDATE seats SET hold_id = NULL WHERE hold_id = ? AND booking_id IS NULL')
    for (const { id } of expired) release.run(id)
  }
}

function ownedHold(db, id, userId) {
  const hold = db
    .prepare(
      `
    SELECT h.id, h.status, h.concert_id AS concertId, h.user_id AS userId,
      h.expires_at AS expiresAt, b.id AS bookingId
    FROM holds h LEFT JOIN bookings b ON b.hold_id = h.id WHERE h.id = ?`,
    )
    .get(id)
  if (!hold) throw new ApiError(404, 'HOLD_NOT_FOUND', 'Reservation not found.')
  if (hold.userId !== userId)
    throw new ApiError(403, 'FORBIDDEN', 'This reservation belongs to a different user.')
  return hold
}

function holdDetails(db, now, hold) {
  const { id, status, concertId, expiresAt, bookingId } = hold
  const seats = db
    .prepare(
      `
    SELECT s.id, s.row, s.number, s.category, hs.price
    FROM hold_seats hs JOIN seats s ON s.concert_id = hs.concert_id AND s.id = hs.seat_id
    WHERE hs.hold_id = ? ORDER BY s.row, s.number`,
    )
    .all(id)
  return {
    id,
    status,
    bookingId,
    expiresAt,
    serverTime: now,
    concert: getConcert(db, now, concertId),
    ...quote(seats),
  }
}

function bookingDetails(db, id, user) {
  // Tickets omit live inventory so idempotent replays stay stable as other
  // visitors book seats at the same concert.
  const booking = db
    .prepare(
      `
    SELECT b.hold_id AS holdId, b.created_at AS createdAt, h.user_id AS userId,
      p.amount, p.method, c.id, c.name, c.performer, c.starts_at AS startsAt,
      c.city, c.venue, c.duration_minutes AS durationMinutes, c.genre, c.artwork
    FROM bookings b JOIN holds h ON h.id = b.hold_id
    JOIN concerts c ON c.id = b.concert_id
    JOIN payments p ON p.booking_id = b.id WHERE b.id = ?`,
    )
    .get(id)
  if (!booking) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'Ticket not found.')
  const { userId, holdId, amount, method, createdAt, ...concert } = booking
  if (userId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'This ticket belongs to a different user.')
  const seats = db
    .prepare(
      `
    SELECT s.id, s.row, s.number, s.category, bs.price
    FROM booking_seats bs JOIN seats s ON s.concert_id = bs.concert_id AND s.id = bs.seat_id
    WHERE bs.booking_id = ? ORDER BY s.row, s.number`,
    )
    .all(id)
  const { subtotal } = quote(seats)
  return {
    id,
    user,
    holdId,
    method,
    createdAt,
    status: 'confirmed',
    paymentStatus: 'paid',
    concert,
    seats,
    subtotal,
    fee: amount - subtotal,
    total: amount,
  }
}

function reserve(db, now, user, { concertId, seatIds }) {
  if (
    typeof concertId !== 'string' ||
    !concertId ||
    !Array.isArray(seatIds) ||
    seatIds.length < 1 ||
    seatIds.length > 6 ||
    new Set(seatIds).size !== seatIds.length ||
    seatIds.some((id) => typeof id !== 'string' || !/^[A-Z][1-9][0-9]?$/.test(id))
  ) {
    throw new ApiError(400, 'INVALID_SEATS', 'Choose a concert and one to six distinct seats.')
  }

  const concert = getConcert(db, now, concertId)
  if (concert.startsAt <= now) throw new ApiError(409, 'SALES_CLOSED', 'This concert has already started.')
  const findSeat = db.prepare(`
    SELECT id, price FROM seats WHERE concert_id = ? AND id = ?
      AND booking_id IS NULL AND hold_id IS NULL`)
  const seats = seatIds.map((id) => findSeat.get(concertId, id))
  if (seats.some((seat) => !seat)) unavailable()

  const id = randomUUID()
  const expiresAt = Math.min(now + HOLD_MS, concert.startsAt)
  db.prepare(
    `
    INSERT INTO holds (id, user_id, concert_id, status, created_at, expires_at)
    VALUES (?, ?, ?, 'active', ?, ?)`,
  ).run(id, user.id, concertId, now, expiresAt)
  const claim = db.prepare(`
    UPDATE seats SET hold_id = ? WHERE concert_id = ? AND id = ?
      AND booking_id IS NULL AND hold_id IS NULL`)
  const record = db.prepare(
    'INSERT INTO hold_seats (hold_id, concert_id, seat_id, price) VALUES (?, ?, ?, ?)',
  )
  for (const seat of seats) {
    if (claim.run(id, concertId, seat.id).changes !== 1) unavailable()
    record.run(id, concertId, seat.id, seat.price)
  }
  return holdDetails(db, now, ownedHold(db, id, user.id))
}

function cancel(db, now, user, id) {
  const hold = ownedHold(db, id, user.id)
  if (hold.status === 'confirmed')
    throw new ApiError(409, 'ALREADY_BOOKED', 'This reservation has already been paid.')
  if (hold.status === 'active') {
    db.prepare("UPDATE holds SET status = 'cancelled' WHERE id = ? AND status = 'active'").run(id)
    db.prepare('UPDATE seats SET hold_id = NULL WHERE hold_id = ? AND booking_id IS NULL').run(id)
    hold.status = 'cancelled'
  }
  return holdDetails(db, now, hold)
}

function confirm(db, now, user, { holdId, amount, method, outcome, idempotencyKey }) {
  if (
    typeof holdId !== 'string' ||
    !holdId ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !['upi', 'card', 'netbanking'].includes(method) ||
    !['success', 'failed'].includes(outcome) ||
    typeof idempotencyKey !== 'string' ||
    !/^[\w.:-]{1,128}$/.test(idempotencyKey)
  ) {
    throw new ApiError(400, 'INVALID_PAYMENT', 'Please check your payment details.')
  }
  const hold = ownedHold(db, holdId, user.id)
  // Authorize first. A retry for the same checkout remains valid even after
  // the original five-minute reservation window has elapsed.
  const previous = db
    .prepare('SELECT booking_id, amount, method FROM payments WHERE idempotency_key = ?')
    .get(idempotencyKey)
  if (previous) {
    if (
      previous.booking_id !== hold.bookingId ||
      amount !== previous.amount ||
      method !== previous.method ||
      outcome !== 'success'
    ) {
      throw new ApiError(409, 'KEY_REUSED', 'This payment key has already been used for a different request.')
    }
    return bookingDetails(db, previous.booking_id, user)
  }
  if (hold.status === 'expired')
    throw new ApiError(410, 'HOLD_EXPIRED', 'Your reservation has expired. Please choose seats again.')
  if (hold.status !== 'active')
    throw new ApiError(409, 'HOLD_INACTIVE', 'This reservation is no longer active.')

  const seats = db
    .prepare(
      `
    SELECT hs.seat_id, hs.price, s.hold_id, s.booking_id FROM hold_seats hs
    JOIN seats s ON s.concert_id = hs.concert_id AND s.id = hs.seat_id
    WHERE hs.hold_id = ?`,
    )
    .all(holdId)
  if (!seats.length || seats.some((s) => s.hold_id !== holdId || s.booking_id !== null)) unavailable()
  const { total } = quote(seats)
  if (amount !== total)
    throw new ApiError(400, 'AMOUNT_MISMATCH', 'The amount does not match your reservation.')
  if (outcome === 'failed')
    throw new ApiError(
      402,
      'PAYMENT_FAILED',
      'Demo payment failed. Your seats are still held. Try again before time runs out.',
    )

  const id = 'SQ-' + randomBytes(8).toString('hex').toUpperCase()
  db.prepare(
    `
    INSERT INTO payments (idempotency_key, booking_id, amount, method, created_at)
    VALUES (?, ?, ?, ?, ?)`,
  ).run(idempotencyKey, id, total, method, now)
  db.prepare('INSERT INTO bookings (id, hold_id, concert_id, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    holdId,
    hold.concertId,
    now,
  )
  const assigned = db
    .prepare(
      `
    INSERT INTO booking_seats (booking_id, concert_id, seat_id, price)
    SELECT ?, concert_id, seat_id, price FROM hold_seats WHERE hold_id = ?
    ON CONFLICT(concert_id, seat_id) DO NOTHING`,
    )
    .run(id, holdId)
  const sold = db
    .prepare(
      `
    UPDATE seats SET booking_id = ?, hold_id = NULL
    WHERE concert_id = ? AND hold_id = ? AND booking_id IS NULL`,
    )
    .run(id, hold.concertId, holdId)
  const converted = db
    .prepare(
      `
    UPDATE holds SET status = 'confirmed'
    WHERE id = ? AND status = 'active' AND expires_at > ?`,
    )
    .run(holdId, now)
  if (assigned.changes !== seats.length || sold.changes !== seats.length || converted.changes !== 1)
    unavailable()
  return bookingDetails(db, id, user)
}

export function createBoxOffice(db, clock) {
  function write(operation) {
    return transaction(db, true, () => {
      // Sample server time after acquiring SQLite's writer lock, never before.
      const now = clock()
      expireHolds(db, now)
      return operation?.(now)
    })
  }

  return {
    sweep: () => write(),
    reserve: (user, body) => write((now) => reserve(db, now, user, body)),
    hold: (user, id) => write((now) => holdDetails(db, now, ownedHold(db, id, user.id))),
    cancel: (user, id) => write((now) => cancel(db, now, user, id)),
    confirm: (user, body) => write((now) => confirm(db, now, user, body)),
    booking: (user, id) => transaction(db, false, () => bookingDetails(db, id, user)),
    history: (user) =>
      transaction(db, false, () => {
        return db
          .prepare(
            `
        SELECT b.id FROM bookings b JOIN holds h ON b.hold_id = h.id
        WHERE h.user_id = ? ORDER BY b.created_at DESC, b.rowid DESC`,
          )
          .all(user.id)
          .map(({ id }) => bookingDetails(db, id, user))
      }),
  }
}
