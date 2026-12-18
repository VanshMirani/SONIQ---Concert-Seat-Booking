import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { createApp } from '../server/app.js'

const START = Date.parse('2027-01-01T00:00:00Z')
const FIVE_MINUTES = 300_000
const SHOW = 'neon-nights'

async function serve(dbPath, now, cleanupIntervalMs = 0) {
  const app = createApp({ dbPath, now, cleanupIntervalMs })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    db: app.locals.db,
    origin: 'http://127.0.0.1:' + server.address().port,
    async close() {
      await new Promise((resolve) => server.close(resolve))
      app.locals.close()
    },
  }
}

// A second HTTP server on a different event loop can actually contend for
// SQLite's write lock, even though each individual connection is synchronous.
if (!isMainThread) {
  const peer = await serve(workerData.dbPath, () => START)
  parentPort.postMessage(peer.origin)
  await once(parentPort, 'message')
  await peer.close()
}

async function withPeer(dbPath, run) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { dbPath } })
  const [origin] = await once(worker, 'message')
  try {
    await run(client(origin))
  } finally {
    const exit = once(worker, 'exit')
    worker.postMessage('stop')
    assert.deepEqual(await exit, [0])
  }
}

function client(origin) {
  async function request(path, token, data, expected = 200, method = data ? 'POST' : 'GET') {
    const response = await fetch(origin + '/api' + path, {
      method,
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(data && { 'Content-Type': 'application/json' }),
      },
      body: data ? JSON.stringify(data) : undefined,
    })
    const body = await response.json()
    const statuses = Array.isArray(expected) ? expected : [expected]
    assert.ok(
      statuses.includes(response.status),
      [method, path, 'expected', expected, 'got', response.status, JSON.stringify(body)].join(' '),
    )
    if (!response.ok) {
      assert.ok(body.error?.code && body.error?.message, 'expected a structured API error')
    }
    return body
  }

  return {
    request,
    login: async (userId) => (await request('/demo-session', null, { userId }, 201)).token,
    seats: async (token, show = SHOW) => (await request('/concerts/' + show + '/seats', token)).seats,
    reserve: (token, seatIds, expected = 201, options = {}) =>
      request('/holds', token, { concertId: SHOW, seatIds, ...options }, expected),
    pay: (token, hold, expected = 200, options = {}) =>
      request(
        '/payments/confirm',
        token,
        {
          holdId: hold.id,
          amount: hold.total,
          method: 'upi',
          outcome: 'success',
          idempotencyKey: randomUUID(),
          ...options,
        },
        expected,
      ),
    cancel: (token, hold, expected = 200) => request('/holds/' + hold.id, token, null, expected, 'DELETE'),
  }
}

async function fixture(t, cleanupIntervalMs) {
  const dir = await mkdtemp(join(tmpdir(), 'soniq-test-'))
  const dbPath = join(dir, 'isolated.sqlite')
  let time = START
  let api
  t.after(async () => {
    await api?.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function start() {
    await api?.close()
    api = await serve(dbPath, () => time, cleanupIntervalMs)
    return client(api.origin)
  }
  const http = await start()
  const [first, second] = await Promise.all([http.login(1), http.login(2)])
  return {
    ...http,
    first,
    second,
    dbPath,
    db: api.db,
    restart: start,
    advance: (ms) => {
      time += ms
    },
    count: (table) => api.db.prepare('SELECT count(*) AS n FROM ' + table).get().n,
  }
}

const byId = (seats, id) => seats.find((seat) => seat.id === id)

if (isMainThread)
  describe('SONIQ HTTP API with persistent SQLite', () => {
    test('boots with WAL, active foreign keys, seeded users and complete concert inventories', async (t) => {
      const { request, first, seats, db } = await fixture(t)
      await request('/health')
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
      assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
      assert.ok(db.prepare('PRAGMA busy_timeout').get().timeout > 0)
      const users = await request('/users')
      assert.deepEqual(users.map((u) => u.name).sort(), ['Rajveer Gill', 'Richa Rupareliya', 'Vansh Mirani'])
      const concerts = await request('/concerts')
      assert.ok(concerts.length >= 6)
      for (const concert of concerts) {
        const map = await seats(first, concert.id)
        assert.equal(map.length, 120)
        assert.equal(new Set(map.map((s) => s.id)).size, 120)
        assert.equal(map.filter((s) => s.status === 'available').length, concert.availableSeats)
        assert.equal(concert.startingPrice, Math.min(...map.map((s) => s.price)))
      }
    })

    test('starting price tracks the cheapest available tier and drops again on release', async (t) => {
      const { first, seats, reserve, cancel, request } = await fixture(t)
      const silver = (await seats(first)).filter((seat) => seat.category === 'Silver').map((seat) => seat.id)
      const detail = '/concerts/' + SHOW
      assert.equal((await request(detail)).startingPrice, 99900)
      let hold
      for (let i = 0; i < silver.length; i += 6) {
        hold = await reserve(first, silver.slice(i, i + 6))
      }
      assert.equal((await request(detail)).startingPrice, 199900)
      assert.equal((await request('/concerts')).find((c) => c.id === SHOW).startingPrice, 199900)
      await cancel(first, hold)
      assert.equal((await request(detail)).startingPrice, 99900)
    })

    test('holds six seats for exactly five server minutes with authoritative prices and private ownership', async (t) => {
      const { request, first, second, reserve, seats } = await fixture(t)
      const ids = ['A1', 'C1', 'F1', 'I1', 'I2', 'J12']
      const hold = await reserve(first, ids, 201, { total: 1, price: 1, userId: 2, expiresAt: START + 1 })
      assert.equal(hold.status, 'active')
      assert.equal(hold.serverTime, START)
      assert.equal(hold.expiresAt, START + FIVE_MINUTES)
      assert.deepEqual(hold.seats.map((s) => s.id).sort(), ids)
      assert.equal(hold.subtotal, 499900 + 299900 + 199900 + 3 * 99900)
      assert.equal(hold.fee, Math.round(hold.subtotal * 0.05))
      assert.equal(hold.total, hold.subtotal + hold.fee)
      const mine = await seats(first)
      const theirs = await seats(second)
      for (const id of ids) {
        assert.equal(byId(mine, id).status, 'mine')
        assert.equal(byId(mine, id).holdId, hold.id)
        assert.equal(byId(theirs, id).status, 'held')
        assert.ok(!byId(theirs, id).holdId)
      }
      assert.equal((await request('/concerts/' + SHOW)).availableSeats, 114)
      assert.equal((await request('/holds/' + hold.id, first)).expiresAt, hold.expiresAt)
    })

    test('successful payment creates one paid booking and booked seats stay unavailable', async (t) => {
      const { first, second, seats, reserve, pay, request, cancel, count, advance, db } = await fixture(t)
      const hold = await reserve(first, ['A1', 'F2'])
      const booking = await pay(first, hold, 200, { method: 'card' })
      assert.equal(booking.status, 'confirmed')
      assert.equal(booking.paymentStatus, 'paid')
      assert.equal(booking.method, 'card')
      assert.equal(booking.total, hold.total)
      assert.deepEqual(booking.seats.map((s) => s.id).sort(), ['A1', 'F2'])
      assert.equal(count('payments'), 1)
      assert.equal(count('bookings'), 1)
      assert.equal(count('booking_seats'), 2)
      assert.equal(db.prepare('SELECT amount FROM payments').get().amount, booking.total)
      assert.equal((await request('/holds/' + hold.id, first)).status, 'confirmed')
      await cancel(first, hold, 409)
      advance(FIVE_MINUTES * 2)
      await reserve(second, ['A1'], 409)
      const map = await seats(second)
      for (const id of ['A1', 'F2']) assert.equal(byId(map, id).status, 'booked')
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    })

    test('two users competing for a seat receive one success and one conflict', async (t) => {
      const { first, second, reserve, count } = await fixture(t)
      const results = await Promise.all([first, second].map((token) => reserve(token, ['C4'], [201, 409])))
      assert.equal(results.filter((r) => r.status === 'active').length, 1)
      assert.equal(results.filter((r) => r.error).length, 1)
      assert.equal(count('hold_seats'), 1)
    })

    test('twenty competing requests across two SQLite connections admit exactly one winner', async (t) => {
      const main = await fixture(t)
      await withPeer(main.dbPath, async (peer) => {
        const users = [main.first, main.second, await peer.login(3)]
        const results = await Promise.all(
          Array.from({ length: 20 }, async (_, i) => {
            const api = i % 2 ? peer : main
            const token = users[i % users.length]
            const hold = await api.reserve(token, ['B5'], [201, 409])
            return { token, hold }
          }),
        )
        const winners = results.filter((r) => r.hold.status === 'active')
        assert.equal(winners.length, 1)
        assert.equal(results.filter((r) => r.hold.error).length, 19)
        assert.equal(main.count('holds'), 1)
        assert.equal(main.count('hold_seats'), 1)

        const [{ token, hold }] = winners
        const key = { idempotencyKey: randomUUID() }
        const payments = await Promise.all(
          [main, peer, main, peer].map((api) => api.pay(token, hold, 200, key)),
        )
        for (const result of payments) assert.deepEqual(result, payments[0])
        assert.equal(main.count('payments'), 1)
        assert.equal(main.count('bookings'), 1)
        assert.equal(main.count('booking_seats'), 1)
      })
    })

    test('concurrent overlapping groups on separate connections admit one whole group with no partial hold', async (t) => {
      const main = await fixture(t)
      await withPeer(main.dbPath, async (peer) => {
        const attempts = [
          { api: main, token: main.first, ids: ['C1', 'C2', 'C3'] },
          { api: peer, token: main.second, ids: ['C5', 'C4', 'C3'] },
        ]
        const results = await Promise.all(
          attempts.map(({ api, token, ids }) => api.reserve(token, ids, [201, 409])),
        )
        const winner = results.findIndex((result) => result.status === 'active')
        assert.notEqual(winner, -1)
        const loser = 1 - winner
        assert.equal(results[loser].error.code, 'SEAT_UNAVAILABLE')
        assert.equal(main.count('holds'), 1)
        assert.equal(main.count('hold_seats'), 3)
        const map = await attempts[loser].api.seats(attempts[loser].token)
        for (const id of attempts[winner].ids) assert.equal(byId(map, id).status, 'held')
        const free = attempts[loser].ids.filter((id) => id !== 'C3')
        for (const id of free) assert.equal(byId(map, id).status, 'available')

        const retry = await attempts[loser].api.reserve(attempts[loser].token, free)
        const bookings = await Promise.all([
          attempts[winner].api.pay(attempts[winner].token, results[winner]),
          attempts[loser].api.pay(attempts[loser].token, retry),
        ])
        const sold = bookings.flatMap((booking) => booking.seats.map((s) => s.id))
        assert.deepEqual(sold.sort(), ['C1', 'C2', 'C3', 'C4', 'C5'])
        assert.equal(main.count('booking_seats'), 5)
        assert.equal(main.count('payments'), 2)
      })
    })

    test('an unpaid checkout survives restart and refresh without renewing the server deadline', async (t) => {
      const { first, second, reserve, restart, advance, count } = await fixture(t)
      const hold = await reserve(first, ['F4', 'F5'])
      advance(FIVE_MINUTES - 45_000)
      const restored = await restart()
      const path = '/holds/' + hold.id
      const current = await restored.request(path, first)
      assert.equal(current.status, 'active')
      assert.equal(current.expiresAt, hold.expiresAt)
      assert.equal(current.expiresAt - current.serverTime, 45_000)
      assert.deepEqual(current.seats, hold.seats)
      assert.equal(current.total, hold.total)
      await restored.reserve(second, ['F4'], 409)
      advance(44_000)
      const refreshed = await restored.request(path, first)
      assert.equal(refreshed.expiresAt, hold.expiresAt)
      assert.equal(refreshed.expiresAt - refreshed.serverTime, 1000)
      advance(1000)
      assert.equal((await restored.request(path, first)).status, 'expired')
      await restored.pay(first, hold, 410)
      await restored.reserve(second, ['F4', 'F5'])
      assert.equal(count('payments'), 0)
      assert.equal(count('bookings'), 0)
    })

    test('checkout rejects an expired hold at the exact deadline even with a forged timestamp', async (t) => {
      const { first, reserve, pay, request, count, advance, seats } = await fixture(t)
      const hold = await reserve(first, ['I2'])
      advance(FIVE_MINUTES - 1)
      assert.equal((await request('/holds/' + hold.id, first)).status, 'active')
      advance(1)
      await pay(first, hold, 410, { serverTime: START, expiresAt: START + FIVE_MINUTES * 10 })
      assert.equal(count('payments'), 0)
      assert.equal(count('bookings'), 0)
      assert.equal((await request('/holds/' + hold.id, first)).status, 'expired')
      assert.equal(byId(await seats(first), 'I2').status, 'available')
    })

    test('a new request reclaims an expired seat without the sweeper and stale checkout cannot affect it', async (t) => {
      const { first, second, reserve, advance, pay, seats } = await fixture(t)
      const old = await reserve(first, ['B5'])
      advance(FIVE_MINUTES + 1)
      const fresh = await reserve(second, ['B5'])
      await pay(first, old, 410)
      assert.equal(byId(await seats(second), 'B5').holdId, fresh.id)
      await pay(second, fresh)
    })

    test('background cleanup releases unpaid seats without any further API requests', async (t) => {
      const { first, reserve, db, advance } = await fixture(t, 20)
      const hold = await reserve(first, ['D4', 'E5'])
      const status = () => db.prepare('SELECT status FROM holds WHERE id = ?').get(hold.id).status
      advance(FIVE_MINUTES)
      for (let i = 0; i < 100 && status() === 'active'; i++) await sleep(20)
      assert.equal(status(), 'expired')
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM seats WHERE hold_id = ?').get(hold.id).n, 0)
    })

    test('an imminent concert caps the checkout deadline and rejects sales after it starts', async (t) => {
      const { first, request, reserve, advance, pay } = await fixture(t)
      const { startsAt } = await request('/concerts/' + SHOW)
      advance(startsAt - START - 10_000)
      const hold = await reserve(first, ['B3'])
      assert.equal(hold.expiresAt, startsAt)
      advance(10_000)
      await pay(first, hold, 410)
      await reserve(first, ['B4'], 409)
    })

    test('cancellation releases the full hold immediately', async (t) => {
      const { first, second, reserve, pay, cancel, seats, count } = await fixture(t)
      const hold = await reserve(first, ['H2', 'H3'])
      assert.equal((await cancel(first, hold)).status, 'cancelled')
      const replacement = await reserve(second, ['H2', 'H3'])
      await pay(first, hold, 409)
      await cancel(first, hold)
      const map = await seats(second)
      for (const id of ['H2', 'H3']) assert.equal(byId(map, id).holdId, replacement.id)
      await pay(second, replacement)
      assert.equal(count('payments'), 1)
      assert.equal(count('booking_seats'), 2)
    })

    test('payment and cancellation racing from two tabs have one consistent outcome', async (t) => {
      const main = await fixture(t)
      const ids = ['D2', 'D3']
      const hold = await main.reserve(main.first, ids)
      await withPeer(main.dbPath, async (peer) => {
        const sameUser = await peer.login(1)
        const [payment, cancellation] = await Promise.all([
          main.pay(main.first, hold, [200, 409]),
          peer.cancel(sameUser, hold, [200, 409]),
        ])
        const paid = payment.paymentStatus === 'paid'
        if (paid) {
          assert.equal(cancellation.error.code, 'ALREADY_BOOKED')
          assert.equal(payment.holdId, hold.id)
        } else {
          assert.equal(payment.error.code, 'HOLD_INACTIVE')
          assert.equal(cancellation.status, 'cancelled')
        }
        const final = await main.request('/holds/' + hold.id, main.first)
        assert.equal(final.status, paid ? 'confirmed' : 'cancelled')
        assert.equal(main.count('payments'), paid ? 1 : 0)
        assert.equal(main.count('bookings'), paid ? 1 : 0)
        assert.equal(main.count('booking_seats'), paid ? ids.length : 0)
        const map = await peer.seats(main.second)
        for (const id of ids) assert.equal(byId(map, id).status, paid ? 'booked' : 'available')
      })
    })

    test('a failed simulation makes no charge or booking and leaves checkout retryable', async (t) => {
      const { first, pay, reserve, count, seats } = await fixture(t)
      const hold = await reserve(first, ['E8'])
      const options = { method: 'netbanking', idempotencyKey: randomUUID() }
      await pay(first, hold, 402, { ...options, outcome: 'failed' })
      assert.equal(count('payments'), 0)
      assert.equal(count('bookings'), 0)
      assert.equal(count('booking_seats'), 0)
      assert.equal(byId(await seats(first), 'E8').status, 'mine')
      assert.equal((await pay(first, hold, 200, options)).paymentStatus, 'paid')
      assert.equal(count('payments'), 1)
    })

    test('a successful key replays only its original booking and cannot be moved to another hold', async (t) => {
      const { first, pay, reserve, advance, count } = await fixture(t)
      const hold = await reserve(first, ['E1'])
      const key = { idempotencyKey: randomUUID() }
      const original = await pay(first, hold, 200, key)
      advance(FIVE_MINUTES + 1)
      const another = await reserve(first, ['E2'])
      assert.deepEqual(await pay(first, hold, 200, key), original)
      await pay(first, hold, 409)
      await pay(first, another, 409, key)
      await pay(first, hold, 409, { ...key, method: 'card' })
      assert.equal(count('bookings'), 1)
      assert.equal(count('payments'), 1)
    })

    test('another user cannot read, release or pay for a hold, or replay a paid request', async (t) => {
      const { first, second, reserve, pay, request, cancel, count } = await fixture(t)
      const hold = await reserve(first, ['F3'])
      const key = { idempotencyKey: randomUUID() }
      await request('/holds/' + hold.id, second, null, 403)
      await cancel(second, hold, 403)
      await pay(second, hold, 403, { ...key, userId: 1 })
      assert.equal(count('payments'), 0)
      const booking = await pay(first, hold, 200, key)
      await pay(second, hold, 403, key)
      await request('/bookings/' + booking.id, second, null, 403)
      assert.deepEqual(await request('/bookings', second), [])
    })

    test('one unavailable seat rejects the entire group and leaves all other seats free', async (t) => {
      const { first, second, reserve, count, seats } = await fixture(t)
      await reserve(first, ['C6'])
      await reserve(second, ['C4', 'C5', 'C6'], 409)
      assert.equal(count('holds'), 1)
      assert.equal(count('hold_seats'), 1)
      const map = await seats(second)
      for (const id of ['C4', 'C5']) assert.equal(byId(map, id).status, 'available')
      await reserve(second, ['C4', 'C5'])
    })

    test('payment rejects tampered totals and unsupported payment data before a valid retry', async (t) => {
      const { first, reserve, pay, count } = await fixture(t)
      const hold = await reserve(first, ['J4'])
      for (const invalid of [
        { amount: 1 },
        { amount: String(hold.total) },
        { amount: hold.total + 1 },
        { method: 'cash' },
        { outcome: 'unknown' },
        { idempotencyKey: '' },
      ]) {
        await pay(first, hold, 400, invalid)
      }
      assert.equal(count('payments'), 0)
      assert.equal(count('bookings'), 0)
      await pay(first, hold)
    })

    test('a lost seat assignment prevents charging for the entire group', async (t) => {
      const { first, reserve, pay, count, db } = await fixture(t)
      const hold = await reserve(first, ['A3', 'A4'])
      db.prepare('UPDATE seats SET hold_id = NULL WHERE concert_id = ? AND id = ?').run(SHOW, 'A4')
      await pay(first, hold, 409)
      assert.equal(count('bookings'), 0)
      assert.equal(count('payments'), 0)
    })

    test('a storage failure rolls back payment, booking and seat changes together', async (t) => {
      const { first, reserve, pay, count, seats, db } = await fixture(t)
      const hold = await reserve(first, ['I1', 'I2'])
      const key = { idempotencyKey: randomUUID() }
      db.exec(`CREATE TEMP TRIGGER fail_assignment BEFORE INSERT ON booking_seats
      WHEN NEW.seat_id = 'I2' BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END`)
      const log = t.mock.method(console, 'error', () => {}) // Suppress the expected server error.
      await pay(first, hold, 500, key)
      log.mock.restore()
      assert.equal(count('payments'), 0)
      assert.equal(count('bookings'), 0)
      assert.equal(count('booking_seats'), 0)
      const map = await seats(first)
      for (const id of ['I1', 'I2']) assert.equal(byId(map, id).holdId, hold.id)
      db.exec('DROP TRIGGER fail_assignment')
      await pay(first, hold, 200, key)
    })

    test('SQLite itself blocks assigning a sold seat to another booking', async (t) => {
      const { first, reserve, pay, db } = await fixture(t)
      await pay(first, await reserve(first, ['C3']))
      const other = await pay(first, await reserve(first, ['C4']))
      const duplicate = db.prepare(
        'INSERT INTO booking_seats(booking_id, concert_id, seat_id, price) VALUES (?, ?, ?, ?)',
      )
      assert.throws(() => duplicate.run(other.id, SHOW, 'C3', 299900), /UNIQUE constraint failed/)
    })

    test('a restart restores booking history and keeps identical labels at other shows free', async (t) => {
      const { first, reserve, pay, restart, count } = await fixture(t)
      const hold = await reserve(first, ['G7'])
      const key = { idempotencyKey: randomUUID() }
      const original = await pay(first, hold, 200, key)
      const restored = await restart()
      const token = await restored.login(1)
      assert.notEqual(token, first)
      const revisited = await restored.request('/holds/' + hold.id, token)
      assert.equal(revisited.status, 'confirmed')
      assert.equal(revisited.bookingId, original.id)
      assert.deepEqual(await restored.request('/bookings', token), [original])
      assert.deepEqual(await restored.request('/bookings/' + original.id, token), original)
      assert.deepEqual(await restored.pay(token, hold, 200, key), original)
      await restored.pay(token, hold, 409)
      assert.equal(count('payments'), 1)
      assert.equal(count('bookings'), 1)
      assert.equal(count('booking_seats'), 1)
      await restored.reserve(token, ['G7'], 409)
      await restored.reserve(token, ['G7'], 201, { concertId: 'electric-horizon' })
    })

    test('invalid identity and empty, repeated or oversized selections cannot create holds', async (t) => {
      const { first, request, reserve, count } = await fixture(t)
      await request('/bookings', null, null, 401)
      await reserve('invalid', ['A1'], 401)
      for (const invalid of [[], ['A1', 'A1'], ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], [1], 'A1']) {
        await reserve(first, invalid, 400)
      }
      assert.equal(count('holds'), 0)
    })
  })
