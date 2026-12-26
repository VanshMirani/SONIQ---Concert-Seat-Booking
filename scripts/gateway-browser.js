// End-to-end browser test with local stand-ins for mail delivery, the Checkout
// script, and the provider API. No network request can leave the fixture.
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { browserFixture } from './browser-fixture.js'

const sign = (key, input) => createHmac('sha256', key).update(input).digest('hex')
const id = (prefix) => prefix + '_' + randomUUID().replaceAll('-', '')
const orderId = id('order')
const paymentId = id('pay')
let payment
let orders = 0
let refunds = 0
const gateway = {
  keyId: id('rzp_test'),
  secret: randomUUID(),
  webhookSecret: randomUUID(),
  async order({ amount, currency }) {
    orders++
    payment = { id: paymentId, order_id: orderId, amount, currency, captured: false, status: 'authorized' }
    return { id: orderId, amount, currency }
  },
  async payment(key) {
    assert.equal(key, paymentId)
    return { ...payment }
  },
  async payments(key) {
    assert.equal(key, orderId)
    return { items: [{ ...payment }] }
  },
  async refund(key, amount, receipt) {
    assert.equal(key, paymentId)
    assert.equal(amount, payment.amount)
    refunds++
    return { id: id('rfnd'), payment_id: key, amount, receipt, status: 'processed' }
  },
}

const inbox = []
const fixture = await browserFixture({ gateway, sendReset: async (message) => inbox.push(message) })
const { origin } = fixture
const errors = []
const button = (page, name) => page.getByRole('button', { name })
const visible = (locator) => locator.waitFor({ state: 'visible' })

async function resetPassword(page, account) {
  await page.goto(origin + '/login')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  // Both forms contain an email field. Wait for the recovery form to replace login.
  await page.waitForURL(origin + '/forgot-password')
  await visible(button(page, 'Send reset link'))
  await page.getByLabel('Email address').fill(account.user.email)
  await button(page, 'Send reset link').click()
  await visible(page.getByText(/If this email is registered/))
  assert.equal(inbox.length, 1)
  assert.equal(inbox[0].email, account.user.email)
  assert.ok(inbox[0].token)
  const password = 'Test1!' + randomUUID()
  await page.goto(origin + '/reset-password#' + inbox[0].token)
  await page.locator('[name=password]').fill(password)
  await button(page, 'Reset password').click()
  await visible(page.getByText(/Password changed/))
  const previous = await account.context.request.get(origin + '/api/auth/me')
  assert.equal((await previous.json()).user, null)
  await page.getByLabel('Email address').fill(account.user.email)
  await page.locator('[name=password]').fill(password)
  await button(page, 'Sign in').click()
  await visible(button(page, 'Account menu for ' + account.user.name))
  console.log('Passed password recovery with local mail capture, prior session revocation and new login')
}

async function verifyCheckout(page) {
  await page.goto(origin + '/concerts/neon-nights/seats')
  await button(page, /^A2 ·/).click()
  const [response] = await Promise.all([
    page.waitForResponse(origin + '/api/holds'),
    button(page, 'Continue to Payment').click(),
  ])
  const hold = await response.json()
  assert.equal(hold.paymentMode, 'razorpay')
  await visible(page.getByText(/Razorpay Test Mode · Use test details/))
  assert.equal(await button(page, /Simulate/).count(), 0)
  const [verify] = await Promise.all([
    page.waitForResponse(origin + '/api/payments/verify'),
    button(page, /Pay with Razorpay/).click(),
  ])
  assert.equal(verify.status(), 202)
  assert.equal((await verify.json()).status, 'pending')
  assert.equal(payment.amount, hold.total)
  assert.equal(orders, 1)
  const pending = page.getByText(/Awaiting payment capture/)
  await visible(pending)
  await page.reload()
  await visible(pending)
  const recovered = await (await page.request.get(origin + '/api/holds/' + hold.id)).json()
  assert.equal(recovered.expiresAt, hold.expiresAt)
  assert.equal(recovered.paymentStatus, 'pending')
  assert.ok(await button(page, /Verifying test payment/).isDisabled())
  assert.ok(await button(page, 'Cancel Booking').isDisabled())
  assert.equal((await fixture.pool.query('SELECT id FROM bookings')).rowCount, 0)
  console.log(
    'Passed intercepted Test Mode Checkout, signed client response and pending reload without duplicate payment',
  )

  // Only the authenticated server notification changes the payment state.
  payment = { ...payment, captured: true, status: 'captured' }
  const body = JSON.stringify(
    { event: 'payment.captured', payload: { payment: { entity: payment } } },
    null,
    2,
  )
  const headers = {
    'content-type': 'application/json',
    'x-razorpay-event-id': randomUUID(),
    'x-razorpay-signature': sign(gateway.webhookSecret, body),
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const delivered = await fetch(origin + '/api/payments/webhook', {
      method: 'POST',
      body,
      headers,
      redirect: 'error',
    })
    assert.equal(delivered.status, 200)
    assert.deepEqual(await delivered.json(), { received: true })
  }
  await page.waitForURL(/\/bookings\/SQ-/, { timeout: 15000 })
  await visible(page.locator('.ticket-qr'))
  await visible(page.getByText(/Razorpay Test Mode · paid/))
  await visible(page.getByText('Receipt ' + paymentId, { exact: false }))
  assert.equal((await fixture.pool.query('SELECT id FROM bookings')).rowCount, 1)
  assert.equal((await fixture.pool.query('SELECT id FROM webhook_deliveries')).rowCount, 1)
  await button(page, 'Cancel booking').click()
  await button(page, 'Confirm cancellation').click()
  await visible(page.getByText(/Razorpay Test Mode · refunded/))
  assert.equal(await page.locator('.ticket-qr').count(), 0)
  assert.equal(refunds, 1)
  console.log(
    'Passed signed capture webhook replay, automatic ticket issuance and a single simulated provider refund',
  )
}

try {
  const account = await fixture.account()
  const { page, context } = await fixture.guest({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname)
  })
  // Exercise the app's actual script loader and handler. Only the callback
  // fields enter the browser. Signing material stays in this Node process.
  let scriptLoads = 0
  const callback = {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: sign(gateway.secret, orderId + '|' + paymentId),
  }
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    if (url.href === 'https://checkout.razorpay.com/v1/checkout.js') {
      scriptLoads++
      return route.fulfill({
        contentType: 'application/javascript',
        body: `
        window.Razorpay = class {
          constructor(options) { this.options = options }
          on(name, fn) { if(name === 'payment.failed') this.failed = fn }
          open() {
            const callback = ${JSON.stringify(callback)}
            const { key, order_id, currency, amount, handler } = this.options
            if (key !== ${JSON.stringify(gateway.keyId)} || order_id !== callback.razorpay_order_id ||
                currency !== 'INR' || !(amount > 0)) return this.failed()
            handler(callback)
          }
          close() {}
        }
      `,
      })
    }
    errors.push('Blocked unexpected request to ' + url.origin)
    return route.abort()
  })
  await resetPassword(page, account)
  await verifyCheckout(page)
  assert.equal(scriptLoads, 1)
  assert.deepEqual(errors, [])
  console.log('No unexpected HTTP errors, browser exceptions, console errors or external connections')
} finally {
  await fixture.close()
}
