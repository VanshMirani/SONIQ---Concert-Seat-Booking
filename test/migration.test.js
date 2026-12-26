import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getConcert, listConcerts, seatMap } from '../server/catalog.js'
import { importSqlite } from '../server/import-sqlite.js'
import { migrate, seed } from '../server/database.js'
import { START, testDatabase } from './fixture.js'

// Generate a tiny snapshot with the exact legacy field names. Never open
// the developer's real SQLite database in the test runner.
function legacySnapshot(t, amount = 10500) {
  const dir = mkdtempSync(join(tmpdir(), 'soniq-legacy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'snapshot.sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      CREATE TABLE users (id, name, email, phone);
      CREATE TABLE sessions (token_hash, user_id, created_at);
      CREATE TABLE concerts (id,name,performer,starts_at,city,venue,duration_minutes,genre,description,artwork,featured);
      CREATE TABLE holds (id,user_id,concert_id,status,created_at,expires_at);
      CREATE TABLE bookings (id,hold_id,concert_id,created_at);
      CREATE TABLE seats (concert_id,id,row,number,category,price,hold_id,booking_id);
      CREATE TABLE hold_seats (hold_id,concert_id,seat_id,price);
      CREATE TABLE booking_seats (booking_id,concert_id,seat_id,price);
      CREATE TABLE payments (idempotency_key,booking_id,amount,method,created_at);
      INSERT INTO users VALUES (15,'Test visitor','TEST@example.org','9876543210');
      INSERT INTO sessions VALUES ('old-token',15,10);
      INSERT INTO concerts VALUES ('night','Night','Act',2000000000000,'Pune','Arena',60,'Rock','Show','/poster.webp',1);
      INSERT INTO holds VALUES ('h1',15,'night','confirmed',100,200),
        ('h2',15,'night','active',130,500), ('h3',15,'night','active',120,200);
      INSERT INTO bookings VALUES ('b1','h1','night',140);
      INSERT INTO seats VALUES ('night','A1','A',1,'VIP',10000,NULL,'b1'),
        ('night','A2','A',2,'VIP',10000,'h2',NULL), ('night','A3','A',3,'VIP',10000,'h3',NULL);
      INSERT INTO hold_seats VALUES ('h1','night','A1',10000), ('h2','night','A2',10000), ('h3','night','A3',10000);
      INSERT INTO booking_seats VALUES ('b1','night','A1',10000);
    `)
    db.prepare("INSERT INTO payments VALUES ('pay1','b1',?,'card',140)").run(amount)
  } finally {
    db.close()
  }
  return path
}

test('SQLite migrations and seeds rerun without overwriting published or unpublished inventory', async (t) => {
  const { pool, connect } = await testDatabase(t)
  assert.equal(await seed(pool), 6)
  const id = 'neon-nights'
  await pool.query("UPDATE concerts SET status='draft' WHERE id=$1", [id])
  await pool.query("DELETE FROM seats WHERE concert_id=$1 AND id='A1'", [id])
  await pool.query("UPDATE seats SET price=11111 WHERE concert_id=$1 AND category='VIP'", [id])
  const next = connect()
  assert.deepEqual(await migrate(next), [])
  assert.equal(await seed(next), 0)
  assert.equal((await listConcerts(next, START)).length, 5)
  await assert.rejects(seatMap(next, START, id), { status: 404 })
  await assert.rejects(getConcert(next, START, id), { status: 404 })
  const concert = await getConcert(next, START, id, true)
  assert.equal(concert.totalSeats, 119)
  assert.equal(concert.startingPrice, 11111)
  assert.equal((await next.query('SELECT count(*) AS count FROM users')).rows[0].count, 0)
})

test('SQLite import preserves paid tickets across connections, disables old identities and releases only unpaid seats', async (t) => {
  const path = legacySnapshot(t)
  const { pool, connect } = await testDatabase(t)
  const counts = await importSqlite(pool, path, 250)
  assert.equal(counts.users, 1)
  assert.equal(counts.seats, 3)
  assert.equal(counts.payments, 1)
  const next = connect()
  const {
    rows: [ticket],
  } = await next.query(`
    SELECT t.ticket_code, p.amount, p.provider, p.reference, b.id, u.email, u.password_hash, u.disabled
    FROM booking_seats t JOIN payments p USING (booking_id) JOIN bookings b ON b.id=t.booking_id
    JOIN holds h ON h.id=b.hold_id JOIN users u ON u.id=h.user_id`)
  assert.match(ticket.ticket_code, /^[0-9a-f-]{36}$/)
  assert.equal(ticket.id, 'b1')
  assert.equal(ticket.amount, 10500)
  assert.equal(ticket.provider, 'simulation')
  assert.equal(ticket.reference, 'SIM-b1')
  assert.equal(ticket.email, 'test@example.org')
  assert.equal(ticket.disabled, true)
  assert.equal(ticket.password_hash, null)
  assert.equal((await next.query('SELECT count(*) AS count FROM sessions')).rows[0].count, 0)
  const { rows } = await next.query('SELECT status FROM holds ORDER BY id')
  assert.deepEqual(
    rows.map((r) => r.status),
    ['confirmed', 'cancelled', 'expired'],
  )
  const { seats } = await seatMap(next, START, 'night')
  assert.deepEqual(
    seats.map((s) => s.status),
    ['booked', 'available', 'available'],
  )
  const created = await next.query(
    "INSERT INTO users (name,email) VALUES ('Visitor','new@example.org') RETURNING id",
  )
  assert.equal(created.rows[0].id, 16)
  await assert.rejects(importSqlite(next, path), /requires an empty/)
  assert.equal((await next.query('SELECT count(*) AS count FROM bookings')).rows[0].count, 1)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM holds WHERE status='active'").get().n, 2)
  } finally {
    db.close()
  }
})

test('SQLite import rolls back the entire snapshot on an inconsistent payment', async (t) => {
  const { pool } = await testDatabase(t)
  await assert.rejects(importSqlite(pool, legacySnapshot(t, 1)), /consistency check failed/)
  for (const table of ['users', 'concerts', 'bookings', 'seats', 'payments']) {
    assert.equal((await pool.query('SELECT count(*) AS count FROM ' + table)).rows[0].count, 0)
  }
  assert.equal((await importSqlite(pool, legacySnapshot(t))).bookings, 1)
})
