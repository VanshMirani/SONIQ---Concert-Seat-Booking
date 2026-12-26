import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fixture } from './fixture.js'

const event = {
  name: 'Soundcheck',
  performer: 'Echo Bay',
  venue: 'Riverfront Concert Hall',
  city: 'Pune',
  genre: 'Rock',
  description: 'A one-night set with Echo Bay.',
  startsAt: Date.parse('2027-06-01T12:30:00Z'),
  durationMinutes: 140,
  featured: true,
  trending: true,
  artwork: '/art/neon-nights.webp',
  status: 'draft',
  cancellationHours: 24,
  refundPercent: 90,
  sections: ['VIP', 'Premium', 'Gold', 'Silver'].map((category, i) => ({
    category,
    rows: 1,
    columns: 5,
    price: (5 - i) * 10000,
  })),
}
const update = (f, admin, show, changes, expected = 200) =>
  f.request(
    '/admin/concerts/' + show.id,
    admin.cookie,
    { version: show.version, ...changes },
    expected,
    'PUT',
  )
const patch = (f, admin, target, role, disabled, expected = 200) =>
  f.request('/admin/users/' + target.user.id, admin.cookie, { role, disabled }, expected, 'PATCH')

test('only administrators can manage accounts and view admin records; role changes revoke sessions', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin')
  const account = await f.signup()
  const validator = await f.signup('validator')
  for (const resource of ['overview', 'concerts', 'users', 'bookings', 'holds']) {
    await f.request('/admin/' + resource, null, null, 401)
    await f.request('/admin/' + resource, account.cookie, null, 403)
    await f.request('/admin/' + resource, validator.cookie, null, 403)
  }
  await f.request('/admin/concerts', account.cookie, event, 403)
  const users = await f.request('/admin/users', admin.cookie)
  assert.equal(users.length, 3)
  assert.ok(users.every((row) => !Object.keys(row).some((key) => /password|token/i.test(key))))
  await patch(f, admin, admin, 'user', true, 409)
  await patch(f, admin, account, 'invalid', false, 400)
  await patch(f, account, account, 'admin', false, 403)
  await f.pool.query('INSERT INTO password_resets VALUES ($1,$2,$3)', [
    randomUUID(),
    account.user.id,
    f.now() + 60000,
  ])
  await patch(f, admin, account, 'validator', false)
  assert.equal(
    (await f.pool.query('SELECT 1 FROM password_resets WHERE user_id=$1', [account.user.id])).rowCount,
    0,
  )
  await f.request('/scanner/events', account.cookie, null, 401)
  const cookie = await f.login(account)
  await f.request('/scanner/events', cookie)
  await patch(f, admin, account, 'validator', true)
  await f.request('/scanner/events', cookie, null, 401)
  await patch(f, admin, account, 'user', false)
  await f.request('/scanner/events', await f.login(account), null, 403)
})

test('concurrent administrator demotions always leave an active administrator', async (t) => {
  const f = await fixture(t)
  const a = await f.signup('admin'),
    b = await f.signup('admin')
  const results = await Promise.all([
    patch(f, a, b, 'user', false, [200, 401, 403]),
    patch(f, b, a, 'user', false, [200, 401, 403]),
  ])
  assert.equal(results.filter((x) => x.role === 'user').length, 1)
  assert.equal((await f.pool.query("SELECT id FROM users WHERE role='admin' AND NOT disabled")).rowCount, 1)
})

test('event publishing, stale editor rejection, generated seat map, resizing and archiving', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin')
  const draft = await f.request('/admin/concerts', admin.cookie, event, 201)
  const path = '/concerts/' + draft.id
  assert.equal(draft.total, 20)
  assert.deepEqual(draft.sections, event.sections)
  await f.request(path, null, null, 404)
  await f.request(path + '/seats', null, null, 404)
  const results = await Promise.all(
    ['First', 'Second'].map((name) => update(f, admin, draft, { name, status: 'published' }, [200, 409])),
  )
  assert.equal(results.filter((row) => row.id).length, 1)
  const published = results.find((row) => row.id)
  const show = await f.request(path)
  assert.equal(show.name, published.name)
  assert.equal(show.totalSeats, 20)
  assert.equal(show.startingPrice, 20000)
  assert.ok(show.featured && show.trending)
  const seats = (await f.request(path + '/seats')).seats
  assert.equal(seats.length, 20)
  assert.equal(seats.find((x) => x.id === 'C1').category, 'Gold')
  assert.equal(seats.find((x) => x.id === 'C1').price, 30000)
  const edited = await update(f, admin, published, {
    status: 'draft',
    sections: event.sections.map((s) => ({ ...s, rows: 2 })),
  })
  assert.equal(edited.total, 40)
  await f.request(path, null, null, 404)
  const archived = await update(f, admin, edited, { status: 'archived' })
  await f.request(path, null, null, 404)
  await update(f, admin, archived, { status: 'published' })
  assert.equal((await f.request(path)).totalSeats, 40)
})

test('malformed events, non-raster artwork, unsafe price and inventory values are rejected atomically', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin')
  const count = (await f.request('/admin/concerts', admin.cookie)).length
  for (const change of [
    { name: '\u0000' },
    { status: 'cancelled' },
    { startsAt: f.now() },
    { refundPercent: 101 },
    { featured: 'true' },
    { sections: [] },
    { sections: event.sections.map((s) => ({ ...s, category: 'VIP' })) },
    ...[{ rows: 8 }, { columns: 25 }, { columns: 0 }, { price: -1 }, { price: 234.5 }].map((value) => ({
      sections: event.sections.map((s) => ({ ...s, ...value })),
    })),
    { artwork: 'data:image/png;base64,' + Buffer.from('<html>hello</html>').toString('base64') },
    { artwork: 'https://example.com/foo.png' },
    { artwork: 'data:image/svg+xml;base64,eA==' },
  ])
    await f.request('/admin/concerts', admin.cookie, { ...event, ...change }, 400)
  assert.equal((await f.request('/admin/concerts', admin.cookie)).length, count)
  assert.equal((await f.pool.query('SELECT id FROM artwork')).rowCount, 0)
})

test('uploaded poster and event persist byte-for-byte across backend restart', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin')
  const bytes = await readFile(new URL('../public/art/bass-republic.webp', import.meta.url))
  const show = await f.request(
    '/admin/concerts',
    admin.cookie,
    { ...event, status: 'published', artwork: 'data:image/webp;base64,' + bytes.toString('base64') },
    201,
  )
  assert.ok(show.artwork.startsWith('/api/artwork/'))
  await f.restart()
  assert.equal((await f.request('/concerts/' + show.id)).artwork, show.artwork)
  const response = await fetch(f.origin + show.artwork)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/webp')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  await f.request('/artwork/missing', null, null, 404)
})

test('active holds protect prices and visibility; sales protect tickets and terms without freezing future prices', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin'),
    customer = await f.signup()
  const show = await f.request('/admin/concerts', admin.cookie, { ...event, status: 'published' }, 201)
  const hold = await f.request('/holds', customer.cookie, { concertId: show.id, seatIds: ['A1', 'C3'] }, 201)
  const prices = event.sections.map((s) => ({ ...s, price: s.price + 200 }))
  const resize = event.sections.map((s) => ({ ...s, columns: 12 }))
  for (const change of [
    { sections: resize },
    { sections: prices },
    { status: 'archived' },
    { startsAt: show.startsAt + 1 },
    { venue: 'Other' },
  ])
    await update(f, admin, show, change, 409)
  const [reserved] = await f.request('/admin/holds', admin.cookie)
  assert.equal(reserved.email, customer.email)
  assert.equal(reserved.seats, 'A1, C3')
  assert.equal(reserved.subtotal, 80000)
  assert.equal((await f.request('/admin/overview', admin.cookie)).reserved, 2)
  const booking = await f.request('/payments/confirm', customer.cookie, {
    holdId: hold.id,
    method: 'upi',
    amount: hold.total,
    outcome: 'success',
    idempotencyKey: randomUUID(),
  })
  for (const change of [{ sections: resize }, { status: 'draft' }, { refundPercent: 4 }, { city: 'Mumbai' }])
    await update(f, admin, show, change, 409)
  const updated = await update(f, admin, show, { sections: prices })
  assert.equal(updated.sold, 2)
  assert.equal(updated.reserved, 0)
  assert.equal((await f.request('/concerts/' + show.id + '/seats')).seats[0].price, 50200)
  const previous = await f.request('/bookings/' + booking.id, customer.cookie)
  assert.equal(previous.seats.find((s) => s.id === 'A1').price, 50000)
  assert.equal(previous.total, hold.total)
})

test('real booking analytics, search, sortable CSV export, check-in, cancellation and refund history', async (t) => {
  const f = await fixture(t)
  const admin = await f.signup('admin'),
    customer = await f.signup()
  const show = await f.request(
    '/admin/concerts',
    admin.cookie,
    { ...event, status: 'published', name: '=1+2, "Gig"' },
    201,
  )
  const bookings = []
  for (const seatIds of [['D4'], ['A1', 'C3']]) {
    const hold = await f.request('/holds', customer.cookie, { concertId: show.id, seatIds }, 201)
    bookings.push(
      await f.request('/payments/confirm', customer.cookie, {
        holdId: hold.id,
        method: 'upi',
        amount: hold.total,
        outcome: 'success',
        idempotencyKey: randomUUID(),
      }),
    )
  }
  const [low, high] = bookings
  await f.request('/scanner/check-in', admin.cookie, { concertId: show.id, code: high.seats[0].ticketCode })
  const path = '/admin/bookings?concertId=' + show.id
  const reports = await f.request(
    path + '&sort=highest&search=' + encodeURIComponent(customer.email),
    admin.cookie,
  )
  assert.deepEqual(
    reports.map((row) => row.id),
    [high.id, low.id],
  )
  assert.equal(reports[0].checked, 1)
  assert.equal((await f.request(path + '&search=NotMatched', admin.cookie)).length, 0)
  await f.request(path + '&sort=bad', admin.cookie, null, 400)
  await f.request('/admin/overview?days=1', admin.cookie, null, 400)
  const summary = await f.request('/admin/overview?days=30', admin.cookie)
  assert.equal(summary.series.length, 30)
  assert.equal(summary.series.at(-1).bookings, 2)
  assert.equal(summary.series.at(-1).revenue, high.total + low.total)
  assert.equal(summary.gross, high.total + low.total)
  assert.equal(summary.bookings, 2)
  assert.equal(summary.sold, 3)
  assert.equal(summary.attendance, 1)
  await f.request('/admin/bookings/' + low.id + '/cancel', admin.cookie, {})
  const cancelled = await f.request(path + '&status=cancelled', admin.cookie)
  assert.equal(cancelled.length, 1)
  assert.equal(cancelled[0].refundAmount, low.total)
  assert.equal(cancelled[0].refundStatus, 'successful')
  const after = await f.request('/admin/overview', admin.cookie)
  assert.equal(after.cancelled, 1)
  assert.equal(after.sold, 2)
  assert.equal(after.refunded, low.total)
  const csv = await fetch(f.origin + '/api' + path + '&status=confirmed&format=csv', {
    headers: { cookie: admin.cookie },
  })
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-type'), /^text\/csv/)
  const text = await csv.text()
  assert.equal(text.split('\r\n').length, 2)
  assert.ok(text.includes(high.id) && !text.includes(low.id))
  assert.ok(text.includes('"\'=1+2, ""Gig"""'))
  assert.ok(!text.includes(high.seats[0].ticketCode))
})
