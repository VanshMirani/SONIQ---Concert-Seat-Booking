export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

// Reads use a WAL snapshot. Ignore expired holds even between sweeper runs,
// so polling never has to compete with the checkout writer for a lock.
export function listConcerts(db, now, id = null) {
  const rows = db
    .prepare(
      `
    SELECT c.id, c.name, c.performer, c.starts_at AS startsAt, c.city, c.venue,
      c.duration_minutes AS durationMinutes, c.genre, c.description, c.artwork,
      c.featured, s.category, s.price, COUNT(*) AS capacity,
      COUNT(*) FILTER (WHERE s.booking_id IS NULL AND h.id IS NULL) AS available
    FROM concerts c
    JOIN seats s ON s.concert_id = c.id
    LEFT JOIN holds h ON h.id = s.hold_id AND h.status = 'active' AND h.expires_at > ?
    WHERE (? IS NULL OR c.id = ?)
    GROUP BY c.id, s.category, s.price
    ORDER BY c.starts_at, s.price DESC`,
    )
    .all(now, id, id)

  const concerts = new Map()
  for (const { category, price, capacity, available, featured, ...event } of rows) {
    if (!concerts.has(event.id)) {
      concerts.set(event.id, {
        ...event,
        featured: Boolean(featured),
        categories: [],
        availableSeats: 0,
        totalSeats: 0,
      })
    }
    const concert = concerts.get(event.id)
    concert.categories.push({ name: category, price, availableSeats: available })
    concert.availableSeats += available
    concert.totalSeats += capacity
    // Rows arrive in descending price order. Keep the cheapest tier that
    // still has a seat, or the normal entry price if the show is sold out.
    if (available || concert.availableSeats === 0) concert.startingPrice = price
  }
  return [...concerts.values()]
}

export function getConcert(db, now, id) {
  const concert = listConcerts(db, now, id)[0]
  if (!concert) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'We couldn’t find that concert.')
  return concert
}

export function seatMap(db, now, id, userId) {
  const concert = getConcert(db, now, id)
  const seats = db
    .prepare(
      `
    SELECT s.id, s.row, s.number, s.category, s.price,
      CASE WHEN s.booking_id IS NOT NULL THEN 'booked'
           WHEN h.user_id = ? THEN 'mine'
           WHEN h.id IS NOT NULL THEN 'held'
           ELSE 'available' END AS status,
      CASE WHEN h.user_id = ? THEN h.id END AS holdId,
      CASE WHEN h.user_id = ? THEN h.expires_at END AS expiresAt
    FROM seats s
    LEFT JOIN holds h ON h.id = s.hold_id AND h.status = 'active' AND h.expires_at > ?
    WHERE s.concert_id = ? ORDER BY s.row, s.number`,
    )
    .all(userId, userId, userId, now, id)
  return { concert, seats, serverTime: now }
}
