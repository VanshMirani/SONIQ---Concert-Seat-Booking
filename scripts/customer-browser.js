// Real Chromium, production assets and a private PostgreSQL schema. Every
// customer and payment here is disposable. No email or gateway is configured.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { browserFixture } from './browser-fixture.js'

const fixture = await browserFixture()
const { origin } = fixture
const paths = {
  seats: '/concerts/neon-nights/seats',
  holds: '/api/holds',
  payments: '/api/payments/confirm',
}
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const link = (page, name) => page.getByRole('link', { name, exact: true })
const seat = (page, id, status = '') =>
  page.locator(`button.sm-seat[aria-label^="${id} "]${status ? '.sm-' + status : ''}`)
const visible = (locator) => locator.waitFor({ state: 'visible' })
const errors = []
const expectedResponses = []
const observe = (page) => {
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    if (/^Failed to load resource:/.test(message.text()) && /\b(402|409)\b/.test(message.text())) return
    errors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    const path = new URL(response.url()).pathname
    if (
      (path === paths.holds && response.status() === 409) ||
      (path === paths.payments && response.status() === 402)
    ) {
      expectedResponses.push(response.status())
    } else errors.push(response.status() + ' ' + path)
  })
}

async function join(page) {
  const email = 'concert-' + randomUUID() + '@example.com'
  const password = 'Aa1!' + randomUUID()
  await page.goto(origin)
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Concerts' })
    .click()
  await link(page, 'Neon Nights').click()
  await link(page, 'Book Tickets').click()
  const signIn = async () => {
    await seat(page, 'A3', 'available').click()
    await seat(page, 'A4', 'available').click()
    await button(page, 'Sign in to reserve').click()
    await page.waitForURL(origin + '/login')
  }
  const enter = async (name) => {
    const form = page.locator('form.account-form')
    if (name) await form.locator('[name=name]').fill(name)
    await form.locator('[name=email]').fill(email)
    await form.locator('[name=password]').fill(password)
    await button(page, name ? 'Create account' : 'Sign in').click()
    await page.waitForURL(origin + paths.seats)
    for (const id of ['A3', 'A4']) await visible(seat(page, id, 'selected'))
    await visible(button(page, 'Continue to Payment'))
  }
  await signIn()
  await link(page, 'Create account').click()
  await enter('Reva Roy')
  await button(page, 'Account menu for Reva Roy').click()
  await link(page, 'My Profile').click()
  await page.getByLabel('Full name').fill('Reva Varma')
  await page.getByLabel('Mobile number').fill('+91 555 123 4567')
  await button(page, 'Save changes').click()
  await visible(button(page, 'Account menu for Reva Varma'))
  await page.reload()
  assert.equal(await page.getByLabel('Mobile number').inputValue(), '+915551234567')
  await button(page, 'Account menu for Reva Varma').click()
  await button(page, 'Sign out').click()
  await visible(link(page, 'Sign in'))
  await page.goto(origin + paths.seats)
  await signIn()
  await enter()
  await visible(button(page, 'Account menu for Reva Varma'))
  console.log('Passed signup, profile, logout and login with guest seat selections preserved')
}

async function discover(page) {
  await page.goto(origin + '/concerts')
  const search = page.getByLabel('Search concerts or artists')
  const cards = page.locator('.concert-card')
  await visible(link(page, 'Neon Nights'))
  const initial = await cards.count()
  assert.ok(initial >= 6)
  await search.fill('NoSuchPerformer')
  await visible(page.getByText('No concerts found'))
  await button(page, 'Clear search').click()
  await search.fill('Nova Vale')
  await visible(link(page, 'Neon Nights'))
  assert.equal(await cards.count(), 1)
  await button(page, 'Save Neon Nights').click()
  await visible(button(page, 'Unsave Neon Nights'))
  await page.getByLabel('genre', { exact: true }).selectOption('Electronic')
  await page.getByLabel('city', { exact: true }).selectOption('Ahmedabad')
  await page.getByLabel('Concert date').fill('2027-02-27')
  await page.getByLabel('Maximum ticket price').selectOption('1000')
  await page.getByLabel('sort', { exact: true }).selectOption('Price: low to high')
  await button(page, 'Seats available').click()
  await page.waitForURL((url) => url.searchParams.get('available') === '1')
  await button(page, 'Saved').click()
  await page.waitForURL((url) => url.searchParams.get('saved') === '1')
  await page.reload()
  await visible(button(page, 'Unsave Neon Nights'))
  assert.equal(await cards.count(), 1)
  assert.equal(await search.inputValue(), 'Nova Vale')
  assert.equal(await page.getByLabel('Concert date').inputValue(), '2027-02-27')
  assert.equal(await page.getByLabel('Maximum ticket price').inputValue(), '1000')
  assert.equal(await page.getByLabel('city', { exact: true }).inputValue(), 'Ahmedabad')
  assert.equal(await page.getByLabel('genre', { exact: true }).inputValue(), 'Electronic')
  assert.equal(await page.getByLabel('sort', { exact: true }).inputValue(), 'Price: low to high')
  for (const name of ['Seats available', 'Saved'])
    assert.equal(await button(page, name).getAttribute('aria-pressed'), 'true')
  await button(page, 'Clear filters').click()
  await visible(link(page, 'Electric Horizon'))
  assert.equal(await cards.count(), initial)
  await button(page, 'Saved').click()
  await visible(page.locator('.result-count').filter({ hasText: /^1 concert$/ }))
  assert.equal(await cards.count(), 1)
  await link(page, 'Book Now for Neon Nights').click()
  await visible(seat(page, 'A3', 'available'))
  console.log('Passed artist search, empty state, filters, saved concerts, refresh and reset')
}

// Wait for both genuine UI requests before forwarding either one. This removes
// timing dependence on refresh polling without mocking any response.
async function compete(a, b) {
  await b.goto(origin + paths.seats)
  const pages = [a, b]
  const ready = Promise.withResolvers()
  let waiting = 0
  await Promise.all(
    pages.map(async (page) => {
      await seat(page, 'A3', 'available').click()
      await seat(page, 'A4', 'available').click()
      await page.route(
        origin + paths.holds,
        async (route) => {
          if (++waiting === 2) ready.resolve()
          await ready.promise
          await route.continue()
        },
        { times: 1 },
      )
    }),
  )
  const responses = await Promise.all(
    pages.map(async (page) => {
      const [response] = await Promise.all([
        page.waitForResponse(origin + paths.holds),
        button(page, 'Continue to Payment').click(),
      ])
      return response
    }),
  )
  const statuses = responses.map((r) => r.status())
  assert.deepEqual(statuses.toSorted(), [201, 409])
  const winner = pages[statuses.indexOf(201)]
  const other = pages[statuses.indexOf(409)]
  const hold = await responses[statuses.indexOf(201)].json()
  await winner.waitForURL(origin + '/checkout/' + hold.id)
  await visible(other.locator('.sm-message[role=alert]'))
  await visible(seat(other, 'A3', 'held'))
  assert.ok(await seat(other, 'A4').isDisabled())
  const active = await fixture.pool.query("SELECT count(*) n FROM holds WHERE status='active'")
  assert.equal(active.rows[0].n, 1)
  console.log('Passed concurrent reservations from two isolated customers, one hold and one conflict')
  return { winner, other, hold }
}

async function checkout(page, other, hold) {
  const timer = page.getByRole('timer')
  await visible(timer)
  await visible(timer.filter({ hasText: /^04:(?:5[0-8]|[0-4]\d)$/ }))
  const [recovered] = await Promise.all([
    page.waitForResponse(origin + paths.holds + '/' + hold.id),
    page.reload(),
  ])
  assert.equal((await recovered.json()).expiresAt, hold.expiresAt)
  await visible(timer)
  const [minutes, seconds] = (await timer.textContent()).split(':').map(Number)
  assert.ok(minutes * 60 + seconds < 300 && minutes * 60 + seconds > 0)
  await button(page, 'Simulate Failed Payment').click()
  await visible(page.getByText(/Payment failed\. No charge/))
  assert.equal((await fixture.pool.query('SELECT count(*) n FROM payments')).rows[0].n, 0)
  await button(page, /Simulate Successful Payment/).click()
  await page.waitForURL(/\/bookings\/SQ-/)
  const id = new URL(page.url()).pathname.split('/').at(-1)
  await visible(page.locator('.ticket-qr').nth(1))
  assert.equal(await page.locator('.ticket-qr').count(), 2)
  await visible(seat(other, 'A3', 'booked'))
  assert.ok(await seat(other, 'A3').isDisabled())
  await page.reload()
  await visible(page.getByText(/Simulated payment · paid/))
  await link(page, 'View My Bookings').click()
  await page.waitForURL(origin + '/bookings')
  await visible(page.locator('.history-item .reference').filter({ hasText: id }))
  await page.reload()
  await link(page, 'View Ticket').click()
  await page.waitForURL(origin + '/bookings/' + id)
  assert.equal((await fixture.pool.query('SELECT count(*) n FROM payments')).rows[0].n, 1)
  console.log(
    'Passed checkout refresh, failed payment and retry, two QR tickets, booked seats and durable history',
  )
  await button(page, /Cancel booking/i).click()
  await visible(page.getByText(/^Refundable /))
  await button(page, 'Confirm cancellation').click()
  await visible(page.getByText(/refund successful/i))
  await page.reload()
  await visible(page.getByText(/Simulated payment · refunded/))
  assert.equal(await page.locator('.ticket-qr').count(), 0)
  await link(page, 'View My Bookings').click()
  await button(page, 'Cancelled').click()
  await visible(link(page, 'View details'))
  await visible(seat(other, 'A3', 'available'))
  await seat(other, 'A3', 'available').click()
  await button(other, 'Continue to Payment').click()
  await button(other, 'Cancel Booking').click()
  await visible(seat(other, 'A3', 'available'))
  const stats = await fixture.pool.query(`SELECT
    (SELECT count(*) FROM refunds WHERE status='successful') refunds,
    (SELECT count(*) FROM bookings WHERE status='cancelled') cancelled,
    (SELECT count(*) FROM seats WHERE booking_id IS NOT NULL OR hold_id IS NOT NULL) occupied`)
  assert.deepEqual(stats.rows[0], { refunds: 1, cancelled: 1, occupied: 0 })
  console.log('Passed booking cancellation, refund, QR removal, seat resale and immediate hold release')
}

try {
  const options = { viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' }
  const { page: first } = await fixture.guest(options)
  observe(first)
  await join(first)
  await discover(first)
  const { page: second } = await fixture.account('user', options)
  observe(second)
  const { winner, other, hold } = await compete(first, second)
  await checkout(winner, other, hold)
  assert.deepEqual(expectedResponses.toSorted(), [402, 409])
  assert.deepEqual(errors, [])
  console.log('No unexpected HTTP errors, console errors or uncaught browser exceptions')
} finally {
  await fixture.close()
}
