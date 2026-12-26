import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { browserFixture } from './browser-fixture.js'

// Exercise the production bundle through a real Chromium browser. All writes
// are confined to the private SQLite file owned and removed by browserFixture.
const { origin, guest: visitor, account, close, restart } = await browserFixture()
try {
  const { page } = await account('admin', { viewport: { width: 1366, height: 850 } })
  const { page: guest } = await visitor()
  const errors = []
  for (const tab of [page, guest]) {
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    tab.on('response', (response) => {
      if (response.status() >= 400) errors.push(response.status() + ' ' + response.url())
    })
  }
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  const heading = (name) => page.getByRole('heading', { name, exact: true })
  async function save(label, method) {
    const response = page.waitForResponse(
      (r) => r.request().method() === method && r.url().includes('/api/admin/concerts'),
    )
    await button(label).click()
    const result = await response
    assert.ok(result.ok(), label + ' returned ' + result.status())
    await page.waitForURL(origin + '/admin/events')
    return result.json()
  }
  async function checkLayout(name) {
    const layout = await page.evaluate(async () => {
      const { document, window } = globalThis
      await document.fonts.ready
      const right = window.innerWidth
      const outliers = [
        ...document.querySelectorAll(
          '.ops section, .ops-panel, .ops-event, .ops-editor, .ops-filters, .ops-table, .ops-nav',
        ),
      ]
        .filter((el) => {
          const rect = el.getBoundingClientRect()
          return rect.left < -1 || rect.right > right + 1
        })
        .map((el) => el.className)
      return { width: right, pageWidth: document.documentElement.scrollWidth, outliers }
    })
    assert.ok(
      layout.pageWidth <= layout.width + 1 && layout.outliers.length === 0,
      name + ' overflow ' + JSON.stringify(layout),
    )
  }
  await page.goto(origin + '/admin')
  await heading('Sales & attendance').waitFor()
  await checkLayout('Overview')
  await page.getByRole('combobox', { name: 'Chart period' }).selectOption('30')
  await page.getByText('Gross sales in 30 days').waitFor()
  await page
    .getByRole('group', { name: 'Chart metric' })
    .getByRole('button', { name: /bookings/i })
    .click()
  await page.getByText('Bookings in 30 days').waitFor()
  const bars = page.locator('.ops-bars button')
  assert.equal(await bars.count(), 30)
  await bars.first().click()
  assert.equal(await bars.first().getAttribute('aria-pressed'), 'true')
  console.log('Dashboard and interactive analytics passed')

  await page.getByRole('link', { name: 'New event' }).click()
  await heading('Create event').waitFor()
  const name = 'Sunset Sessions'
  const localStartsAt = '2028-09-16T19:00'
  for (const [label, value] of Object.entries({
    'Event name': name,
    Artist: 'Echo Bay',
    Venue: 'Riverfront Hall',
    City: 'Pune',
    'Date and time (IST)': localStartsAt,
    Genre: 'Indie',
    Description: 'An acoustic evening by the river.',
    'VIP rows': '3',
    'VIP seats per row': '8',
    'VIP price': '3500.50',
    'Refund percentage': '70',
  }))
    await field(label).fill(value)
  await field('Featured').check()
  await field('Trending').check()
  const poster = 'public/art/echoes-unplugged.webp'
  await field('Upload poster').setInputFiles(poster)
  await page.locator('img.ops-art[src^="data:image/webp"]').waitFor()
  const draft = await save('Create event', 'POST')
  const card = page.getByRole('article').filter({ hasText: name })
  await card.waitFor()
  assert.equal(draft.status, 'draft')
  assert.equal(draft.startsAt, Date.parse(localStartsAt + ':00+05:30'))
  assert.ok(draft.artwork.startsWith('/api/artwork/'))
  assert.equal(draft.sections[0].price, 350050)
  assert.equal(draft.refundPercent, 70)
  assert.equal(draft.total, 120)
  const list = async () => {
    const response = await guest.request.get(origin + '/api/concerts')
    assert.equal(response.status(), 200)
    return (await response.json()).find((show) => show.id === draft.id)
  }
  assert.equal(await list(), undefined)
  await card.getByRole('link', { name: 'Edit ' + name }).click()
  await heading('Edit event').waitFor()
  await field('VIP rows').fill('2')
  await field('Silver price').fill('799')
  await field('Venue').fill('Riverfront Amphitheatre')
  const edited = await save('Save changes', 'PUT')
  assert.equal(edited.total, 112)
  assert.equal(edited.artwork, draft.artwork)
  await field('Search events').fill('Sunset')
  await field('Event status').selectOption('draft')
  assert.equal(await page.locator('.ops-event').count(), 1)
  await field('Event status').selectOption('')
  const visibility = async (label, status) => {
    await button(label, card).click()
    const dialog = page.getByRole('dialog', { name: label })
    await button(label, dialog).click()
    await card.getByText(status, { exact: true }).waitFor()
  }
  await visibility('Publish', 'upcoming')
  const published = await list()
  assert.ok(published.featured && published.trending)
  assert.equal(published.totalSeats, 112)
  assert.equal(published.startingPrice, 79900)
  assert.equal(published.venue, 'Riverfront Amphitheatre')
  console.log(
    'Created and edited draft, changed inventory and pricing, uploaded poster, published and verified discovery',
  )

  await page.goto('about:blank')
  await restart()
  await page.goto(origin + '/admin/events')
  await card.waitFor()
  assert.equal(await card.locator('img').getAttribute('src'), draft.artwork)
  await card.locator('img').evaluate((image) => image.decode())
  const bytes = await guest.request.get(origin + draft.artwork)
  assert.equal(bytes.status(), 200)
  assert.deepEqual(await bytes.body(), await readFile(poster))
  await guest.goto(origin + '/concerts/' + draft.id)
  await guest.getByRole('heading', { name, exact: true }).waitFor()
  const backdrop = await guest.locator('.detail-hero').evaluate((element) => element.style.backgroundImage)
  assert.ok(backdrop.includes(draft.artwork))
  await guest.goto('about:blank')
  await visibility('Unpublish', 'draft')
  assert.equal(await list(), undefined)
  await visibility('Archive', 'archived')
  assert.equal(await list(), undefined)
  await visibility('Publish', 'upcoming')
  assert.equal((await list()).artwork, draft.artwork)
  console.log(
    'Restart restored poster, admin session and published details. Unpublish, archive and restore passed',
  )

  await page.setViewportSize({ width: 360, height: 800 })
  for (const [path, label] of Object.entries({
    '': 'Sales & attendance',
    '/events': name,
    '/events/new': 'Create event',
    '/bookings': 'Booking reports',
    '/holds': 'Active reservations',
    '/payments': 'Payment ledger',
    '/refunds': 'Refunds',
    '/users': 'Accounts & access',
  })) {
    await page.goto(origin + '/admin' + path)
    await heading(label).waitFor()
    await page.getByRole('status', { name: 'Loading SONIQ' }).first().waitFor({ state: 'hidden' })
    await checkLayout(label)
  }
  assert.deepEqual(errors, [])
  console.log('All eight admin views fit 360px. No browser or HTTP errors')
} finally {
  await close()
}
