import { strict as assert } from 'node:assert'
import { mkdirSync } from 'node:fs'
import { browserFixture } from './browser-fixture.js'
import { useTicketCamera, exampleBooking } from './showcase-data.js'

const save = process.argv.includes('--screenshots')
const dir = 'docs/screenshots'
if (save) mkdirSync(dir, { recursive: true })
const app = await browserFixture()
const errors = []
const desktop = { width: 1920, height: 1080 }
const phone = { width: 390, height: 844 }
const tablet = { width: 820, height: 1180 }
function watch(page) {
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/status of 409/.test(msg.text())) errors.push(msg.text().slice(0, 150))
  })
}
async function shot(page, name, fullPage = true) {
  await page.waitForTimeout(410)
  await page.evaluate(() => document.fonts.ready)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.ok(overflow <= 1, name + ' overflow by ' + overflow + ' px')
  if (save && name) await page.screenshot({ path: dir + '/' + name + '.jpg', quality: 87, fullPage })
  console.log(name || new URL(page.url()).pathname, page.viewportSize().width, 'px OK')
}
async function visit(page, path, selector, name, fullPage = true) {
  await page.goto(app.origin + path)
  await page.locator(selector).first().waitFor()
  if (path === '/') await page.locator('.splash').waitFor({ state: 'hidden' })
  await shot(page, name, fullPage)
}
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
try {
  const { context, page } = await app.account()
  const admin = await app.account('admin')
  const validator = await app.account('validator')
  for (const view of [page, admin.page, validator.page]) watch(view)
  assert.equal((await context.request.get(app.origin + '/api/health')).status(), 200)
  await exampleBooking(app, admin.context, 'neon-nights', ['B3', 'B4', 'D10', 'F8', 'F9'])
  await exampleBooking(app, context, 'echoes-unplugged', ['F1', 'F2'])
  await exampleBooking(app, context, 'bass-republic', ['D7'])
  await visit(page, '/', '.hero', 'homepage', false)
  await click(page, '3D Stage')
  await page.locator('.live-stage canvas').waitFor()
  await shot(page, 'stage', false)
  await visit(page, '/concerts', '.concert-card', 'discovery')
  await visit(page, '/concerts/neon-nights', '.pricing', 'details')
  await visit(page, '/concerts/neon-nights/seats', '.sm-seat')
  assert.equal(await page.locator('.sm-seat').count(), 120)
  await click(page, 'Zoom in')
  await page.getByText('125%', { exact: true }).waitFor()
  await click(page, 'Reset zoom')
  await page.locator('.sm-finder summary').click()
  await page.locator('[name=budget]').fill('6500')
  await click(page, 'Find seats')
  assert.equal(await page.locator('.sm-seat.sm-selected').count(), 2)
  await page.locator('.sm-finder summary').click()
  await page.mouse.move(5, 700)
  await shot(page, 'seats')
  await click(page, 'View From Your Seat')
  await page.locator('.seat-preview canvas').waitFor()
  await page.waitForTimeout(650)
  await shot(page, 'preview', false)
  await click(page, 'Preview seat C7')
  await page.getByText('Seat C7', { exact: true }).waitFor()
  await click(page, 'Close preview')
  await page.locator('.seat-preview').waitFor({ state: 'detached' })
  await page.setViewportSize(tablet)
  await shot(page, 'tablet-seats', false)
  await page.setViewportSize(phone)
  await shot(page, 'mobile-seats', false)
  await click(page, 'View booking summary')
  await click(page, 'View From Your Seat')
  await page.locator('.seat-preview canvas').waitFor()
  await shot(page, 'mobile-preview', false)
  await page.keyboard.press('Escape')
  await page.locator('.seat-preview').waitFor({ state: 'detached' })
  await click(page, 'Close summary')
  await page.setViewportSize(desktop)
  await click(page, 'Continue to Payment')
  await page.locator('.countdown').waitFor()
  await shot(page, 'checkout')
  await page.setViewportSize(phone)
  await shot(page, 'mobile-checkout')
  await page.setViewportSize(desktop)
  await page.locator('.pay-buttons .btn-primary').click()
  await page.locator('.confirm-message').waitFor()
  await page.waitForTimeout(640)
  await shot(page, 'ticket')
  assert.equal(await page.locator('.ticket-qr').count(), 2)
  const [qr, code] = await page.evaluate(() => [
    new XMLSerializer().serializeToString(document.querySelector('.ticket-qr')),
    document.querySelector('.ticket-stub code').textContent,
  ])
  const pdf = await page.pdf({ format: 'A4', printBackground: true })
  assert.equal(
    (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length,
    2,
    'expected one printed page per ticket',
  )
  assert.ok(pdf.length > 10000)
  console.log('Two-page PDF verified', pdf.length, 'bytes')
  await page.setViewportSize(phone)
  await shot(page, 'mobile-ticket')
  await page.setViewportSize(desktop)
  await visit(page, '/bookings', '.history-item', 'bookings')
  await visit(page, '/profile', '.account-payment', 'profile')

  const scan = validator.page
  await scan.setViewportSize(phone)
  await scan.goto(app.origin + '/scanner')
  await scan.locator('main select').first().selectOption('neon-nights')
  await useTicketCamera(scan, qr)
  await click(scan, 'Start camera')
  await scan.getByText('Checked in · C6', { exact: true }).waitFor()
  await shot(scan, 'mobile-scanner')
  await scan.setViewportSize(desktop)
  await shot(scan, 'scanner')
  await scan.getByPlaceholder('Enter the code below the QR').fill(code)
  await click(scan, 'Check in')
  await scan.getByText('Entry denied').waitFor()
  console.log('Real ticket QR decoded through a simulated camera, second check-in refused')
  await visit(admin.page, '/admin', '.ops-chart', 'admin')
  await visit(admin.page, '/admin/events', '.ops-event', 'events')
  await visit(admin.page, '/admin/events/neon-nights', '.ops-editor', 'editor')
  await admin.page.setViewportSize(phone)
  await visit(admin.page, '/admin', '.ops-chart', 'mobile-admin')
  for (const size of [phone, tablet, { width: 1366, height: 768 }, { width: 320, height: 720 }]) {
    await page.setViewportSize(size)
    for (const [path, selector, key] of [
      ['/', '.hero', 'home'],
      ['/concerts', '.concert-card', 'discovery'],
      ['/concerts/neon-nights', '.pricing', 'details'],
      ['/concerts/neon-nights/seats', '.sm-seat'],
      ['/bookings', '.history-item', 'bookings'],
      ['/profile', '.account-payment', 'profile'],
    ]) {
      await visit(page, path, selector, size === phone && key ? 'mobile-' + key : null, key !== 'home')
    }
  }
  const guest = await app.guest({ viewport: phone, reducedMotion: 'reduce' })
  watch(guest.page)
  await visit(guest.page, '/signup', '.account-panel', 'mobile-signup')
  await guest.page.addInitScript(() =>
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined }),
  )
  await guest.page.goto(app.origin + '/concerts/neon-nights/seats')
  await guest.page.locator('.sm-available.sm-seat').first().click()
  await click(guest.page, 'View booking summary')
  await click(guest.page, 'View From Your Seat')
  await guest.page.locator('.seat-preview .stage-fallback').waitFor()
  assert.equal(await guest.page.locator('.seat-preview canvas').count(), 0)
  assert.deepEqual(errors, [])
  console.log('Production bundle, QR, PDF, responsive layout and WebGL fallback checks passed.')
} finally {
  await app.close()
}
