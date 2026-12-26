import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerAdmin } from '../server/admin.js'
import { registerCommerce } from '../server/box-office.js'
import { seatMap } from '../server/catalog.js'
import { migrate, openDatabase, seed, transaction } from '../server/database.js'
import { importSqlite } from '../server/import-sqlite.js'
import { START, testDatabase } from './fixture.js'

const concertId = 'neon-nights'

// Exercise the database-facing handlers with a synthetic profile, without
// sockets, real sessions, account credentials, reset mail or payment services.
function handlers(pool, gateway = null) {
  const routes = new Map()
  const api = {}
  for (const verb of ['get', 'post', 'put', 'patch', 'delete']) {
    api[verb] = (path, ...callbacks) => routes.set(verb + ' ' + path, callbacks.at(-1))
  }
  const options = { pool, now: () => START, roles: () => {}, cleanupIntervalMs: 0, gateway }
  registerAdmin(api, options)
  registerCommerce(api, options)
  return async (route, body, params = {}, query = {}) => {
    let result
    await routes.get(route)(
      { user: { id: 1 }, body, params, query },
      {
        status() {
          return this
        },
        json(value) {
          result = value
        },
      },
    )
    return result
  }
}

async function inventory(t) {
  const db = await testDatabase(t)
  await seed(db.pool)
  await db.pool.query("INSERT INTO users(name,email) VALUES ('Écho','fixture@example.invalid')")
  return db
}

test('SQLite protects existing files and refuses to downgrade upgraded accounts', async (t) => {
  const { pool } = await testDatabase(t)
  const path = join(dirname(pool.filename), 'legacy.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec('CREATE TABLE users(id INTEGER PRIMARY KEY)')
  legacy.close()
  const before = readFileSync(path)
  assert.throws(() => openDatabase(path), /unrecognized SQLite/)
  assert.deepEqual(readFileSync(path), before)
  await assert.rejects(importSqlite(pool, pool.filename), /upgraded accounts/)
  assert.throws(() => openDatabase('public/unsafe.sqlite'), /publicly served/)
})

test('SQLite rolls back deferred foreign keys and queues work across connections', async (t) => {
  const { pool, connect } = await inventory(t)
  const other = connect()
  assert.equal((await pool.query('PRAGMA journal_mode')).rows[0].journal_mode, 'wal')
  assert.equal((await other.query('PRAGMA foreign_keys')).rows[0].foreign_keys, 1)
  await assert.rejects(
    transaction(pool, async (client) => {
      await client.query("INSERT INTO payments VALUES('fixture','missing',100,'card',1,'simulation',NULL)")
    }),
    { errcode: 787 },
  )
  assert.equal((await other.query('SELECT * FROM payments')).rowCount, 0)
  const attempts = await Promise.allSettled(
    [pool, other].map((db) => handlers(db)('post /holds', { concertId, seatIds: ['A1', 'A2'] })),
  )
  assert.equal(attempts.filter((request) => request.status === 'fulfilled').length, 1)
  assert.equal(attempts.find((request) => request.status === 'rejected').reason.code, 'SEAT_UNAVAILABLE')
  assert.equal((await other.query('SELECT * FROM hold_seats')).rowCount, 2)
  assert.equal((await other.query('PRAGMA foreign_key_check')).rowCount, 0)
})

test('SQLite returns typed editor data, checks versions and persists artwork on reopen', async (t) => {
  const { pool, connect } = await inventory(t)
  const run = handlers(pool)
  const concerts = await run('get /admin/concerts')
  assert.equal(concerts.length, 6)
  const event = concerts.find((row) => row.id === concertId)
  assert.deepEqual(
    event.sections.map((section) => section.rows),
    [2, 3, 3, 2],
  )
  assert.equal(event.layoutLocked, false)
  assert.equal(event.featured, true)
  const change = () =>
    run('put /admin/concerts/:id', { version: event.version, trending: false }, { id: concertId })
  const edited = await change()
  assert.notEqual(edited.version, event.version)
  await assert.rejects(change(), { code: 'EVENT_LOCKED' })
  const bytes = Buffer.from([0, 7, 255])
  await pool.query('INSERT INTO artwork VALUES ($2,$1,$3)', ['image/png', 'fixture', bytes])
  await pool.end()
  const next = connect()
  assert.deepEqual(await migrate(next), [])
  assert.deepEqual((await next.query('SELECT bytes FROM artwork')).rows[0].bytes, bytes)
  assert.equal((await seatMap(next, START, concertId)).concert.trending, false)
  assert.equal((await next.query('SELECT disabled FROM users')).rows[0].disabled, false)
})

test('SQLite issues distinct tickets and maintains report, admission and refund history', async (t) => {
  const { pool } = await inventory(t)
  const run = handlers(pool)
  async function pay(seatIds) {
    const hold = await run('post /holds', { concertId, seatIds })
    return run('post /payments/confirm', {
      holdId: hold.id,
      amount: hold.total,
      method: 'card',
      outcome: 'success',
      idempotencyKey: seatIds.join('-'),
    })
  }
  const booking = await pay(['A1', 'A2'])
  assert.equal(new Set(booking.seats.map((s) => s.ticketCode)).size, 2)
  await run('post /scanner/check-in', { concertId, code: booking.seats[0].ticketCode })
  const report = await run('get /admin/bookings', null, {}, { search: 'éCHO' })
  assert.equal(report[0].checked, 1)
  assert.equal(report[0].seats, 'A1, A2')
  const other = await pay(['C1'])
  const cancelled = await run('post /bookings/:id/cancel', null, { id: other.id })
  assert.equal(cancelled.refund.status, 'successful')
  const events = await pool.query('SELECT status FROM refund_events ORDER BY id')
  assert.deepEqual(
    events.rows.map((row) => row.status),
    ['requested', 'processing', 'successful'],
  )
  assert.equal((await run('get /admin/overview')).refunded, other.total)
  assert.equal((await run('get /payments/history')).length, 2)
  assert.equal((await pool.query('PRAGMA integrity_check')).rows[0].integrity_check, 'ok')
})

test('SQLite reconciles pending and captured order SQL with an in-memory provider stub', async (t) => {
  const { pool } = await inventory(t)
  let captured = false
  const payment = { id: 'pay_fixture', order_id: 'order_fixture', currency: 'INR' }
  const run = handlers(pool, {
    order: async (input) => ({ ...input, id: payment.order_id }),
    payments: async () => ({ items: [payment] }),
    payment: async () => ({ ...payment, captured, status: captured ? 'captured' : 'authorized' }),
  })
  const hold = await run('post /holds', { concertId, seatIds: ['B2'] })
  payment.amount = hold.total
  const order = await run('post /payments/order', { holdId: hold.id })
  const reconcile = () => run('post /admin/payment-orders/:id/reconcile', null, { id: order.orderId })
  await reconcile()
  assert.equal((await run('get /admin/payment-orders'))[0].status, 'pending')
  captured = true
  await reconcile()
  assert.equal((await run('get /admin/payment-orders'))[0].status, 'paid')
  assert.equal((await pool.query('SELECT * FROM payments')).rowCount, 1)
})
