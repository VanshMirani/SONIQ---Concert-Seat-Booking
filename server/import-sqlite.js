import { DatabaseSync } from 'node:sqlite'
import { transaction } from './database.js'

// Explicit legacy columns only. In particular, never migrate a demo session,
// a privileged role, or a password into the new identity system.
const columns = {
  users: 'id name email phone',
  concerts: 'id name performer starts_at city venue duration_minutes genre description artwork featured',
  holds: 'id user_id concert_id status created_at expires_at',
  bookings: 'id hold_id concert_id created_at',
  seats: 'concert_id id row number category price hold_id booking_id',
  hold_seats: 'hold_id concert_id seat_id price',
  booking_seats: 'booking_id concert_id seat_id price',
  payments: 'idempotency_key booking_id amount method created_at',
}

function snapshot(path, now) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; BEGIN')
    if (
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    ) {
      throw new Error('Legacy SQLite integrity check failed.')
    }
    const result = {}
    for (const [table, fields] of Object.entries(columns)) {
      result[table] = db.prepare('SELECT ' + fields.split(' ').join(',') + ' FROM ' + table).all()
    }
    for (const user of result.users) {
      user.email = user.email.trim().toLowerCase()
      user.disabled = true
    }
    for (const concert of result.concerts) {
      concert.featured = Boolean(concert.featured)
      concert.status = 'published'
    }
    // Old demo sessions cannot prove identity. Keep the historical quotes,
    // but do not carry an unpaid lease into a new, unclaimable account.
    for (const hold of result.holds) {
      if (hold.status === 'active') hold.status = hold.expires_at <= now ? 'expired' : 'cancelled'
    }
    for (const seat of result.seats) seat.hold_id = null
    for (const payment of result.payments) payment.reference = 'SIM-' + payment.booking_id
    return result
  } finally {
    db.close()
  }
}

export async function importSqlite(pool, path, now = Date.now()) {
  if (!path) throw new Error('Provide a legacy SQLite snapshot after --.')
  const data = snapshot(path, now)
  return transaction(pool, async (client) => {
    const tables = [...Object.keys(columns), 'artwork']
    await client.query('LOCK TABLE ' + tables.join(',') + ' IN EXCLUSIVE MODE')
    const occupied = await client.query(
      'SELECT ' + tables.map((table) => 'EXISTS (SELECT 1 FROM ' + table + ')').join(' OR ') + ' AS occupied',
    )
    if (occupied.rows[0].occupied) throw new Error('Import requires an empty SONIQ database.')
    const counts = {}
    for (const [table, rows] of Object.entries(data)) {
      counts[table] = rows.length
      if (!rows.length) continue
      // Both identifiers and column names come from the fixed mapping above.
      // Use recordset batches so a large show needs few database round trips.
      const names = Object.keys(rows[0]).join(',')
      const insert = `INSERT INTO ${table} (${names})
        SELECT ${names} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`
      for (let index = 0; index < rows.length; index += 500) {
        await client.query(insert, [JSON.stringify(rows.slice(index, index + 500))])
      }
    }
    const {
      rows: [check],
    } = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM bookings b
        JOIN holds h ON h.id = b.hold_id
        LEFT JOIN payments p ON p.booking_id = b.id
        LEFT JOIN (SELECT booking_id, SUM(price) AS subtotal FROM booking_seats GROUP BY booking_id) q
          ON q.booking_id = b.id
        WHERE h.status <> 'confirmed' OR p.booking_id IS NULL OR q.subtotal IS NULL
          OR p.amount <> q.subtotal + round(q.subtotal * 0.05)
      ) OR EXISTS (
        SELECT 1 FROM seats s
        LEFT JOIN booking_seats b ON b.seat_id = s.id AND b.concert_id = s.concert_id
        WHERE s.booking_id IS DISTINCT FROM b.booking_id
      ) OR EXISTS (
        SELECT 1 FROM holds h LEFT JOIN bookings b ON b.hold_id=h.id
        WHERE h.status='confirmed' AND b.id IS NULL
      ) OR EXISTS (
        SELECT 1 FROM (
          SELECT b.id AS booking_id, hs.seat_id, hs.price
          FROM bookings b JOIN hold_seats hs ON hs.hold_id=b.hold_id
        ) q FULL JOIN booking_seats bs USING (booking_id, seat_id)
        WHERE q.price IS DISTINCT FROM bs.price
      ) AS inconsistent`)
    if (check.inconsistent) throw new Error('Legacy booking or payment consistency check failed.')
    if (counts.users) {
      await client.query("SELECT setval(pg_get_serial_sequence('users','id'), max(id)) FROM users")
    }
    return counts
  })
}
