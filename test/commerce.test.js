import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { fixture } from './fixture.js'
import { createGateway } from '../server/payments.js'

const concertId = 'neon-nights'
const reserve = (f, who, seatIds = ['A1']) => f.request('/holds', who.cookie, { concertId, seatIds }, 201)
async function simulate(f, who, seatIds) {
  const hold = await reserve(f, who, seatIds)
  return f.request('/payments/confirm', who.cookie, {
    holdId: hold.id,
    method: 'upi',
    amount: hold.total,
    idempotencyKey: randomUUID(),
    outcome: 'success',
  })
}
const signature = (secret, message) => createHmac('sha256', secret).update(message).digest('hex')

// All provider traffic is injected. No test constructs a real SDK client or
// reads a credential from the process environment.
async function mockCheckout(t) {
  const gateway = {
    keyId: 'rzp_test_' + randomUUID().replaceAll('-', ''),
    webhookSecret: randomUUID(),
    secret: randomUUID(),
    orders: 0,
    refundCalls: 0,
    async order({ amount, currency }) {
      this.orders++
      this.charge = {
        order_id: 'order_Soniq123',
        id: 'pay_Soniq123',
        amount,
        currency,
        status: 'captured',
        captured: true,
      }
      return { id: this.charge.order_id, amount, currency }
    },
    async payment() {
      return this.charge
    },
    async payments() {
      return { items: [this.charge] }
    },
    async refund(paymentId, amount, receipt) {
      this.refundCalls++
      this.refundData = { id: 'rfnd_Soniq123', status: 'processed', payment_id: paymentId, amount, receipt }
      return this.refundData
    },
    async lookupRefund() {
      return this.refundData
    },
  }
  const f = await fixture(t, { gateway })
  const owner = await f.signup()
  const hold = await reserve(f, owner, ['J4', 'J5'])
  assert.equal(hold.paymentMode, 'razorpay')
  const order = await f.request('/payments/order', owner.cookie, { holdId: hold.id, amount: 1 })
  assert.equal(order.amount, hold.total)
  const payload = {
    holdId: hold.id,
    razorpay_order_id: order.orderId,
    razorpay_payment_id: gateway.charge.id,
    razorpay_signature: signature(gateway.secret, order.orderId + '|' + gateway.charge.id),
  }
  async function webhook(event = 'payment.captured', id = randomUUID(), valid = true) {
    const body = JSON.stringify(
      { event, payload: { payment: { entity: gateway.charge }, refund: { entity: gateway.refundData } } },
      null,
      2,
    )
    const response = await fetch(f.origin + '/api/payments/webhook', {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-razorpay-event-id': id,
        'x-razorpay-signature': signature(gateway.webhookSecret, valid ? body : body + ' '),
      },
    })
    assert.equal(response.status, valid ? 200 : 403)
  }
  const verify = (expected = 200) => f.request('/payments/verify', owner.cookie, payload, expected)
  return { f, gateway, owner, hold, order, payload, webhook, verify }
}

test('test-mode configuration rejects live keys and partial credentials', () => {
  assert.equal(createGateway({}), null)
  assert.throws(() =>
    createGateway({
      RAZORPAY_KEY_ID: 'rzp_live_rejected',
      RAZORPAY_KEY_SECRET: randomUUID(),
      RAZORPAY_WEBHOOK_SECRET: randomUUID(),
    }),
  )
  assert.throws(() => createGateway({ RAZORPAY_KEY_ID: 'rzp_test_incomplete' }))
})

test('Razorpay orders and signatures are bound to the owner, amount, order ID and exact webhook bytes', async (t) => {
  const { f, owner, hold, order, payload, gateway, webhook, verify } = await mockCheckout(t)
  const stranger = await f.signup()
  assert.deepEqual(await f.request('/payments/order', owner.cookie, { holdId: hold.id }), order)
  assert.equal(gateway.orders, 1)
  await f.request('/payments/order', stranger.cookie, { holdId: hold.id }, 403)
  await f.request('/payments/verify', stranger.cookie, payload, 403)
  await f.request('/payments/confirm', owner.cookie, { holdId: hold.id }, 403)
  await f.request('/payments/verify', owner.cookie, { ...payload, razorpay_signature: '0'.repeat(64) }, 403)
  await f.request('/payments/verify', owner.cookie, { ...payload, razorpay_order_id: 'order_Forged' }, 403)
  await webhook('payment.captured', 'bad', false)
  assert.deepEqual(await f.request('/bookings', owner.cookie), [])
  gateway.charge.status = 'authorized'
  gateway.charge.captured = false
  assert.equal((await verify(202)).status, 'pending')
  const refresh = () => f.request('/holds/' + hold.id, owner.cookie)
  assert.equal((await refresh()).paymentStatus, 'pending')
  const current = gateway.charge
  gateway.charge = { ...current, id: 'pay_OldAttempt', status: 'failed' }
  await webhook('payment.failed')
  assert.equal((await refresh()).paymentStatus, 'pending')
  gateway.charge = current
  const blocked = await f.request('/payments/order', owner.cookie, { holdId: hold.id }, 409)
  assert.equal(blocked.error.code, 'PAYMENT_PENDING')
  gateway.charge.status = 'failed'
  await verify(402)
  assert.equal((await refresh()).paymentStatus, 'failed')
  assert.deepEqual(await f.request('/payments/order', owner.cookie, { holdId: hold.id }), order)
  gateway.charge.status = 'captured'
  gateway.charge.captured = true
  const [booking] = await Promise.all([
    verify(),
    webhook('payment.captured', 'replay'),
    webhook('payment.captured', 'replay'),
  ])
  assert.equal(booking.receipt.reference, gateway.charge.id)
  assert.equal((await refresh()).paymentStatus, 'paid')
  assert.equal((await verify()).id, booking.id)
  assert.equal((await f.request('/bookings', owner.cookie)).length, 1)
  assert.equal((await f.request('/payments/history', owner.cookie)).length, 4)
  assert.equal((await f.pool.query('SELECT count(*) n FROM webhook_deliveries')).rows[0].n, 2)
})

test('interrupted callback can be recovered by reconciliation; a pending refund completes via signed webhook', async (t) => {
  const { f, owner, gateway, order, webhook } = await mockCheckout(t)
  const admin = await f.signup('admin')
  const route = '/admin/payment-orders/' + order.orderId + '/reconcile'
  await f.request(route, owner.cookie, {}, 403)
  assert.equal((await f.request(route, admin.cookie, {})).checked, 1)
  const [booking] = await f.request('/bookings', owner.cookie)
  const refund = gateway.refund.bind(gateway)
  gateway.refund = async (...args) => ({ ...(await refund(...args)), status: 'pending' })
  const cancelled = await f.request('/bookings/' + booking.id + '/cancel', owner.cookie, {})
  assert.equal(cancelled.refund.status, 'processing')
  await webhook('refund.processed')
  await webhook('refund.created')
  assert.equal((await f.request('/bookings/' + booking.id, owner.cookie)).refund.status, 'successful')
  assert.equal(gateway.refundCalls, 1)
})

test('captured after expiry compensates once, even after repeated verification and webhooks', async (t) => {
  const { f, owner, gateway, webhook, verify, hold } = await mockCheckout(t)
  const admin = await f.signup('admin')
  f.advance(300000)
  assert.equal((await verify(202)).status, 'refund_requested')
  assert.equal((await f.request('/holds/' + hold.id, owner.cookie)).paymentStatus, 'refund_requested')
  await webhook()
  await verify(202)
  assert.equal(gateway.refundCalls, 1)
  assert.deepEqual(await f.request('/bookings', owner.cookie), [])
  const [refund] = await f.request('/admin/refunds', admin.cookie)
  assert.equal(refund.reason, 'allocation_failed')
  assert.equal(refund.amount, gateway.charge.amount)
  assert.equal(refund.status, 'successful')
  await reserve(f, owner, ['J4', 'J5'])
})

test('a captured payment with a storage error leaves no tickets and queues an idempotent refund', async (t) => {
  const { f, gateway, owner, verify } = await mockCheckout(t)
  const admin = await f.signup('admin')
  await f.pool.query(`CREATE TRIGGER reject_test_assignment BEFORE INSERT ON booking_seats
    WHEN NEW.seat_id='J5' BEGIN SELECT RAISE(ABORT, 'Injected assignment failure'); END`)
  const refund = gateway.refund.bind(gateway)
  let failedKey
  gateway.refund = async (_payment, _amount, id) => {
    failedKey = id
    throw new Error('timeout')
  }
  await verify(202)
  assert.deepEqual(await f.request('/bookings', owner.cookie), [])
  const [job] = await f.request('/admin/refunds', admin.cookie)
  assert.equal(job.status, 'failed')
  assert.equal(job.id, failedKey)
  gateway.refund = refund
  const retry = '/admin/refunds/' + job.id + '/retry'
  await f.request(retry, owner.cookie, {}, 403)
  await Promise.all([f.request(retry, admin.cookie, {}), f.request(retry, admin.cookie, {})])
  assert.equal(gateway.refundCalls, 1)
  assert.equal(gateway.refundData.receipt, failedKey)
  const events = await f.pool.query('SELECT status FROM refund_events WHERE refund_id=$1 ORDER BY id', [
    job.id,
  ])
  assert.deepEqual(
    events.rows.map((r) => r.status),
    ['requested', 'processing', 'failed', 'processing', 'successful'],
  )
})

test('multi-seat validation is atomic and survives restart, rejects invalid, wrong-event and reused codes', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const validator = await f.signup('validator')
  const booking = await simulate(f, owner, ['A1', 'B1'])
  const [code, second] = booking.seats.map((s) => s.ticketCode)
  assert.notEqual(code, second)
  const scan = (body, expected = 200, cookie = validator.cookie) =>
    f.request('/scanner/check-in', cookie, { concertId, code, ...body }, expected)
  await scan({}, 403, owner.cookie)
  await scan({ code: booking.id }, 404)
  await scan({ concertId: 'electric-horizon' }, 409)
  const results = await Promise.all(Array.from({ length: 12 }, () => scan({}, [200, 409])))
  assert.equal(results.filter((v) => v.seatId === 'A1').length, 1)
  await f.request('/bookings/' + booking.id + '/cancel', owner.cookie, {}, 409)
  await f.restart()
  await scan({}, 409)
  await scan({ code: second })
  const stats = await f.request('/scanner/attendance?concertId=' + concertId, validator.cookie)
  assert.equal(stats.checkedIn, 2)
  assert.equal(stats.history.length, 2)
  const shows = await f.request('/scanner/events', validator.cookie)
  const show = shows.find((row) => row.id === concertId)
  assert.equal(show.durationMinutes, booking.concert.durationMinutes)
  assert.equal(show.status, 'published')
  const admin = await f.signup('admin')
  await f.request('/admin/concerts/' + concertId + '/cancel', admin.cookie, {})
  const after = await f.request('/scanner/attendance?concertId=' + concertId, validator.cookie)
  assert.equal(after.sold, 0)
  assert.equal(after.checkedIn, 0)
  assert.equal(after.history.length, 2)
})

test('partial refund policy, duplicate cancellation and resale preserve ticket history', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const buyer = await f.signup()
  const validator = await f.signup('validator')
  await f.pool.query('UPDATE concerts SET refund_percent=75 WHERE id=$1', [concertId])
  const booking = await simulate(f, owner, ['A2', 'B2'])
  const amount = Math.floor(booking.total * 0.75)
  assert.equal(booking.cancellation.refundable, amount)
  assert.equal(booking.cancellation.nonRefundable, booking.total - amount)
  const route = '/bookings/' + booking.id + '/cancel'
  await f.request(route, buyer.cookie, {}, 403)
  await Promise.all([f.request(route, owner.cookie, {}), f.request(route, owner.cookie, {})])
  const cancelled = await f.request('/bookings/' + booking.id, owner.cookie)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.refund.amount, amount)
  assert.equal(cancelled.refund.status, 'successful')
  assert.equal(cancelled.seats[0].ticketCode, null)
  const replacement = await simulate(f, buyer, ['A2', 'B2'])
  assert.notEqual(replacement.seats[0].ticketCode, booking.seats[0].ticketCode)
  await f.request(route, owner.cookie, {})
  await f.request(
    '/scanner/check-in',
    validator.cookie,
    { concertId, code: booking.seats[0].ticketCode },
    409,
  )
  await f.request('/scanner/check-in', validator.cookie, { concertId, code: replacement.seats[0].ticketCode })
  assert.equal((await f.pool.query('SELECT count(*) n FROM refunds')).rows[0].n, 1)
})

test('deadline enforcement and concert cancellation invalidate all outstanding holds and fully refund remaining bookings', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const admin = await f.signup('admin')
  await f.pool.query('UPDATE concerts SET cancellation_hours=48,refund_percent=40 WHERE id=$1', [concertId])
  const booking = await simulate(f, owner, ['A4'])
  f.advance(booking.cancellation.deadline - f.now())
  const ownerCookie = await f.login(owner)
  const staffCookie = await f.login(admin)
  await f.request('/bookings/' + booking.id + '/cancel', ownerCookie, {}, 409)
  const hold = await reserve(f, { cookie: ownerCookie }, ['J10'])
  const action = '/admin/concerts/' + concertId + '/cancel'
  await f.request(action, ownerCookie, {}, 403)
  assert.equal((await f.request(action, staffCookie, {})).cancelledBookings, 1)
  assert.equal((await f.request(action, staffCookie, {})).cancelledBookings, 0)
  const detail = await f.request('/bookings/' + booking.id, ownerCookie)
  assert.equal(detail.refund.amount, booking.total)
  assert.equal(detail.refund.status, 'successful')
  assert.equal((await f.request('/holds/' + hold.id, ownerCookie)).status, 'cancelled')
  await f.request('/concerts/' + concertId, null, null, 404)
})

test('a provider-side amount mismatch is compensated once and closes the unusable hold', async (t) => {
  const { f, owner, gateway, hold, payload, verify, webhook } = await mockCheckout(t)
  await f.request(
    '/payments/verify',
    owner.cookie,
    { ...payload, razorpay_payment_id: { toString: null } },
    400,
  )
  gateway.charge.amount -= 100
  assert.equal((await verify(202)).status, 'refund_requested')
  await webhook()
  assert.equal(gateway.refundCalls, 1)
  assert.equal(gateway.refundData.amount, hold.total - 100)
  assert.equal((await f.request('/holds/' + hold.id, owner.cookie)).status, 'cancelled')
  await f.request('/payments/order', owner.cookie, { holdId: hold.id }, 409)
  assert.deepEqual(await f.request('/bookings', owner.cookie), [])
  await reserve(f, owner, ['J4', 'J5'])
})

test('an independently processed full refund voids every ticket without submitting another refund', async (t) => {
  const { f, owner, verify, gateway, webhook } = await mockCheckout(t)
  const validator = await f.signup('validator')
  const booking = await verify()
  const [first, second] = booking.seats
  const scan = (seat, expected = 200) =>
    f.request('/scanner/check-in', validator.cookie, { concertId, code: seat.ticketCode }, expected)
  await scan(first)
  gateway.refundData = {
    id: 'rfnd_External',
    payment_id: gateway.charge.id,
    status: 'processed',
    amount: booking.total,
  }
  await webhook('refund.processed', 'forged', false)
  assert.equal((await f.request('/bookings/' + booking.id, owner.cookie)).status, 'confirmed')
  await webhook('refund.processed')
  await webhook('refund.processed')
  const ticket = await f.request('/bookings/' + booking.id, owner.cookie)
  assert.equal(ticket.status, 'cancelled')
  assert.equal(ticket.paymentStatus, 'refunded')
  assert.equal(ticket.refund.reference, gateway.refundData.id)
  assert.equal(gateway.refundCalls, 0)
  await scan(second, 409)
  await f.request('/holds', owner.cookie, { concertId, seatIds: [first.id] }, 409)
  await reserve(f, owner, [second.id])
})

test('simultaneous admission and customer cancellation cannot both succeed', async (t) => {
  const f = await fixture(t)
  const owner = await f.signup()
  const validator = await f.signup('validator')
  const booking = await simulate(f, owner, ['C1', 'C2'])
  const [scan, cancel] = await Promise.all([
    f.request(
      '/scanner/check-in',
      validator.cookie,
      { concertId, code: booking.seats[0].ticketCode },
      [200, 409],
    ),
    f.request('/bookings/' + booking.id + '/cancel', owner.cookie, {}, [200, 409]),
  ])
  assert.equal([scan, cancel].filter((r) => r.error).length, 1)
  const bookingAfter = await f.request('/bookings/' + booking.id, owner.cookie)
  const cancelled = bookingAfter.status === 'cancelled'
  assert.equal(!!bookingAfter.refund, cancelled)
  assert.equal(!!bookingAfter.seats[0].checkedInAt, !cancelled)
})
