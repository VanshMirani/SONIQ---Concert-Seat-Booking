export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const eventFields = `
  c.id, c.name, c.performer, c.starts_at AS "startsAt", c.city, c.venue,
  c.duration_minutes AS "durationMinutes", c.genre, c.description, c.artwork,
  c.featured, c.trending, c.status, c.cancellation_hours AS "cancellationHours",
  c.refund_percent AS "refundPercent"`

// Insert one complete section inside the caller's event transaction.
export async function insertSection(client, concertId, labels, columns, category, price) {
  const numbers = Array.from({ length: columns }, (_, i) => i + 1)
  await client.query(
    `INSERT INTO seats (concert_id,id,row,number,category,price)
     SELECT $1, r.value || n.value, r.value, n.value, $4, $5
     FROM json_each($2) AS r CROSS JOIN json_each($3) AS n`,
    [concertId, JSON.stringify(labels), JSON.stringify(numbers), category, price],
  )
}

function summarize(event, tiers) {
  const totalSeats = tiers.reduce((n, tier) => n + tier.capacity, 0)
  const availableSeats = tiers.reduce((n, tier) => n + tier.availableSeats, 0)
  const eligible = availableSeats ? tiers.filter((t) => t.availableSeats > 0) : tiers
  return {
    ...event,
    categories: tiers,
    totalSeats,
    availableSeats,
    startingPrice: eligible.length ? Math.min(...eligible.map((tier) => tier.price)) : 0,
  }
}

// Read only published inventory unless called by a trusted internal consumer.
// An expired hold is already available even if the sweeper has not run yet.
export async function listConcerts(db, now, id = null, includeHidden = false) {
  const { rows } = await db.query(
    `SELECT ${eventFields}, s.category, s.price, count(*) AS capacity,
       count(*) FILTER (WHERE s.booking_id IS NULL AND h.id IS NULL) AS available
     FROM concerts c
     JOIN seats s ON s.concert_id = c.id
     LEFT JOIN holds h ON h.id = s.hold_id AND h.status = 'active' AND h.expires_at > $1
     WHERE ($2 IS NULL OR c.id = $2) AND ($3 OR c.status = 'published')
     GROUP BY c.id, s.category, s.price
     ORDER BY c.starts_at, c.id, min(s.row)`,
    [now, id, includeHidden],
  )
  const concerts = new Map()
  for (const { category, price, capacity, available, ...event } of rows) {
    if (!concerts.has(event.id)) concerts.set(event.id, { event, tiers: [] })
    concerts.get(event.id).tiers.push({ name: category, price, capacity, availableSeats: available })
  }
  return [...concerts.values()].map(({ event, tiers }) => summarize(event, tiers))
}

function requireConcert(concert) {
  if (!concert) throw new ApiError(404, 'CONCERT_NOT_FOUND', 'We couldn’t find that concert.')
  return concert
}

export async function getConcert(db, now, id, includeHidden = false) {
  return requireConcert((await listConcerts(db, now, id, includeHidden))[0])
}

export async function seatMap(db, now, id, userId = null) {
  // Fetch the labels, live flags and metadata in a single SQLite snapshot.
  // No second query can observe a different inventory while the map is being built.
  const { rows } = await db.query(
    `SELECT ${eventFields}, json_group_array(json_object(
        'id', s.id, 'row', s.row, 'number', s.number, 'category', s.category, 'price', s.price,
        'status', CASE WHEN s.booking_id IS NOT NULL THEN 'booked'
                       WHEN h.user_id = $1 THEN 'mine'
                       WHEN h.id IS NOT NULL THEN 'held'
                       ELSE 'available' END,
        'holdId', CASE WHEN h.user_id = $1 THEN h.id END,
        'expiresAt', CASE WHEN h.user_id = $1 THEN h.expires_at END
       ) ORDER BY s.row, s.number) AS seats
     FROM concerts c JOIN seats s ON s.concert_id = c.id
     LEFT JOIN holds h ON h.id = s.hold_id AND h.status = 'active' AND h.expires_at > $2
     WHERE c.id = $3 AND c.status = 'published' GROUP BY c.id`,
    [userId, now, id],
  )
  const { seats: encodedSeats, ...event } = requireConcert(rows[0])
  const seats = JSON.parse(encodedSeats)
  const tiers = new Map()
  for (const { category, price, status } of seats) {
    const key = category + ':' + price
    if (!tiers.has(key)) tiers.set(key, { name: category, price, capacity: 0, availableSeats: 0 })
    const tier = tiers.get(key)
    tier.capacity++
    if (status === 'available') tier.availableSeats++
  }
  return { concert: summarize(event, [...tiers.values()]), seats, serverTime: now }
}
