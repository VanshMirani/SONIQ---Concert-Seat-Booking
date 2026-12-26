import { createHmac, timingSafeEqual, createHash } from 'node:crypto'
import Razorpay from 'razorpay'
import { ApiError } from './catalog.js'
import { transaction } from './database.js'
import { bookingDetails, queueRefund, recordProviderRefund } from './tickets.js'

const ID = /^[a-z]+_[a-zA-Z0-9]{1,80}$/
const bad = () => new ApiError(400, 'INVALID_PAYMENT', 'Invalid payment details.')
const unavailable = () =>
  new ApiError(503, 'PAYMENT_UNAVAILABLE', 'Payment provider unavailable. Your payment will be reconciled.')
const forbidden = () => new ApiError(403, 'PAYMENT_SIGNATURE', 'Payment verification failed.')

// No live keys. Missing configuration permits the labelled local simulation,
// but partial or unsafe configuration must never silently downgrade.
export function createGateway(env = process.env) {
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: secret, RAZORPAY_WEBHOOK_SECRET: webhookSecret } = env
  if (!keyId && !secret && !webhookSecret) return null
  if (!/^rzp_test_[a-zA-Z0-9]+$/.test(keyId) || !secret || !webhookSecret)
    throw new Error('Provide a complete Razorpay Test Mode configuration. Live keys are forbidden.')
  const sdk = new Razorpay({ key_id: keyId, key_secret: secret })
  return {
    keyId,
    secret,
    webhookSecret,
    order: (params) => sdk.orders.create(params),
    payment: (id) => sdk.payments.fetch(id),
    payments: (id) => sdk.orders.fetchPayments(id),
    lookupRefund: (paymentId, reference) => sdk.payments.fetchRefund(paymentId, reference),
    async refund(paymentId, amount, id) {
      // The Node SDK's header allow-list omits X-Refund-Idempotency.
      // Retain BOTH operation identifiers across ambiguous network retries.
      const result = await fetch(
        'https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId) + '/refund',
        {
          method: 'POST',
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
          headers: {
            Authorization: 'Basic ' + Buffer.from(keyId + ':' + secret).toString('base64'),
            'Content-Type': 'application/json',
            'X-Refund-Idempotency': id,
          },
          body: JSON.stringify({ amount, receipt: id, speed: 'normal' }),
        },
      )
      if (!result.ok) throw unavailable()
      return result.json()
    },
  }
}

function verify(secret, value, signature) {
  if (!value || typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) throw forbidden()
  const digest = createHmac('sha256', secret).update(value).digest()
  if (!timingSafeEqual(digest, Buffer.from(signature, 'hex'))) throw forbidden()
}

async function providerCall(task) {
  let timer
  try {
    return await Promise.race([
      task(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(unavailable()), 12000)
      }),
    ])
  } catch {
    // Never forward an SDK error object, request headers or credentials.
    throw unavailable()
  } finally {
    clearTimeout(timer)
  }
}

const refundFields = `id,booking_id AS "bookingId",payment_id AS "paymentId",provider,
  amount,status,reference,error,reason,created_at AS "createdAt",updated_at AS "updatedAt"`

function refundWorker(pool, gateway, now) {
  return async function processRefund(id, retry = false) {
    // Lease in PostgreSQL. A crash can be recovered by the next worker using
    // the same key, even if the provider completed the original request.
    const {
      rows: [job],
    } = await pool.query(
      `UPDATE refunds SET status='processing',updated_at=$2,error=NULL
      WHERE id=$1 AND (status='requested' OR (status='failed' AND $3) OR
        (status='processing' AND updated_at < $2::bigint-30000))
      RETURNING ${refundFields}`,
      [id, now(), retry],
    )
    if (!job) {
      const {
        rows: [current],
      } = await pool.query('SELECT ' + refundFields + ' FROM refunds WHERE id=$1', [id])
      if (!current) throw new ApiError(404, 'REFUND_NOT_FOUND', 'Refund not found.')
      return current
    }
    let status = 'successful',
      reference = job.reference,
      error = null
    if (job.provider === 'simulation') reference = 'SIM-' + id
    else {
      try {
        if (!gateway) throw unavailable()
        const result = await providerCall(() =>
          reference
            ? gateway.lookupRefund(job.paymentId, reference)
            : gateway.refund(job.paymentId, job.amount, id),
        )
        if (
          !result?.id ||
          result.payment_id !== job.paymentId ||
          result.amount !== job.amount ||
          (reference && result.id !== reference)
        )
          throw bad()
        reference = result.id
        status =
          result.status === 'processed' ? 'successful' : result.status === 'failed' ? 'failed' : 'processing'
      } catch {
        status = 'failed'
      }
      if (status === 'failed')
        error = 'Refund could not be confirmed. Review the provider record before retrying.'
    }
    const {
      rows: [result],
    } = await pool.query(
      `UPDATE refunds SET status=$2,reference=$3,error=$4,updated_at=$5
      WHERE id=$1 AND status='processing' RETURNING ${refundFields}`,
      [id, status, reference, error, now()],
    )
    return result ?? (await pool.query('SELECT ' + refundFields + ' FROM refunds WHERE id=$1', [id])).rows[0]
  }
}

export function registerPayments(
  api,
  { pool, roles, session, gateway, now },
  { lockHold, pricedSeats, confirm, release },
) {
  const admin = roles('admin')
  const processRefund = refundWorker(pool, gateway, now)
  const requireGateway = () => {
    if (!gateway) throw new ApiError(503, 'GATEWAY_DISABLED', 'Razorpay Test Mode is not configured.')
  }

  api.post('/payments/order', session, async (req, res) => {
    requireGateway()
    const holdId = req.body?.holdId
    const order = await transaction(pool, async (client) => {
      const hold = await lockHold(client, holdId, req.user, now)
      const { total } = await pricedSeats(client, hold, now)
      const {
        rows: [current],
      } = await client.query('SELECT * FROM payment_orders WHERE hold_id=$1 FOR UPDATE', [holdId])
      if (current?.status === 'pending')
        throw new ApiError(
          409,
          'PAYMENT_PENDING',
          'A payment is awaiting confirmation. Please wait before retrying.',
        )
      if (current?.order_id) return current
      if (current?.status === 'creating' && current.updated_at > now() - 30000)
        throw new ApiError(409, 'ORDER_CREATING', 'An order is being prepared. Please try again shortly.')
      const {
        rows: [result],
      } = await client.query(
        `INSERT INTO payment_orders(hold_id,amount,status,created_at,updated_at)
        VALUES($1,$2,'creating',$3,$3) ON CONFLICT(hold_id) DO UPDATE SET status='creating',updated_at=$3
        RETURNING *`,
        [holdId, total, now()],
      )
      return result
    })
    let orderId = order.order_id
    if (!orderId) {
      try {
        const result = await providerCall(() =>
          gateway.order({ amount: order.amount, currency: 'INR', receipt: holdId }),
        )
        if (
          typeof result?.id !== 'string' ||
          !ID.test(result.id) ||
          result.amount !== order.amount ||
          result.currency !== 'INR'
        )
          throw unavailable()
        orderId = result.id
        const saved = await pool.query(
          `UPDATE payment_orders SET order_id=$2,status='created',updated_at=$3
          WHERE hold_id=$1 AND order_id IS NULL AND updated_at=$4`,
          [holdId, orderId, now(), order.updated_at],
        )
        if (!saved.rowCount) throw unavailable()
      } catch {
        await pool.query(
          `UPDATE payment_orders SET status='failed',updated_at=$2
          WHERE hold_id=$1 AND order_id IS NULL AND updated_at=$3`,
          [holdId, now(), order.updated_at],
        )
        throw unavailable()
      }
    }
    // An order created just after cancellation must not open Checkout.
    await transaction(pool, async (client) =>
      pricedSeats(client, await lockHold(client, holdId, req.user, now), now),
    )
    res.json({ keyId: gateway.keyId, orderId, amount: order.amount, currency: 'INR' })
  })

  async function applyPayment(order, paymentId) {
    if (typeof paymentId !== 'string' || !ID.test(paymentId)) throw bad()
    const payment = await providerCall(() => gateway.payment(paymentId))
    if (
      payment?.id !== paymentId ||
      payment.order_id !== order.order_id ||
      payment.currency !== 'INR' ||
      !Number.isSafeInteger(payment.amount) ||
      payment.amount <= 0
    )
      throw bad()
    const outcome = await transaction(pool, async (client) => {
      const hold = await lockHold(client, order.hold_id, null, now)
      await client.query(
        `INSERT INTO payment_events(order_id,payment_id,status,amount,created_at)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [order.order_id, paymentId, payment.status, payment.amount, now()],
      )
      const {
        rows: [prior],
      } = await client.query("SELECT booking_id FROM payments WHERE provider='razorpay' AND reference=$1", [
        paymentId,
      ])
      if (prior) return { bookingId: prior.booking_id }
      const {
        rows: [refund],
      } = await client.query('SELECT id FROM refunds WHERE payment_id=$1', [paymentId])
      if (refund) return { status: 'refund_requested', refundId: refund.id }
      if (payment.status !== 'captured' || payment.captured !== true || payment.amount_refunded > 0) {
        const status = ['failed', 'refunded'].includes(payment.status) ? 'failed' : 'pending'
        // One order can have several attempts. A delayed failure from an old
        // payment must never open Checkout while another awaits capture.
        await client.query(
          `UPDATE payment_orders o SET status=CASE WHEN EXISTS (
            SELECT 1 FROM payment_events e WHERE e.order_id=o.order_id
            AND e.status IN ('authorized','pending')
            AND NOT EXISTS (SELECT 1 FROM payment_events done
              WHERE done.order_id=e.order_id AND done.payment_id=e.payment_id
                AND done.status IN ('failed','captured','refunded'))
          ) THEN 'pending' ELSE $2 END,updated_at=$3
          WHERE hold_id=$1 AND status NOT IN ('paid','refund_requested')`,
          [hold.id, status, now()],
        )
        return { status }
      }

      // A real provider can report a capture after expiry or after a conflict.
      // Roll back just ticket issuance and persist a refund in this transaction.
      // A failed database commit itself is retried by webhook/order reconciliation.
      await client.query('SAVEPOINT issuance')
      try {
        if (order.amount !== payment.amount) throw bad()
        const bookingId = await confirm(client, now, hold, {
          amount: order.amount,
          method: 'razorpay',
          outcome: 'success',
          idempotencyKey: 'rzp:' + paymentId,
          provider: 'razorpay',
          reference: paymentId,
        })
        await client.query("UPDATE payment_orders SET status='paid',updated_at=$2 WHERE hold_id=$1", [
          hold.id,
          now(),
        ])
        return { bookingId }
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT issuance')
        // Captures consume the order. Do not present a stale, already-paid
        // checkout to this customer or keep the seats unavailable to others.
        if (hold.status === 'active') await release(client, hold, 'cancelled')
        const refundId = await queueRefund(client, now, {
          paymentId,
          amount: payment.amount,
          provider: 'razorpay',
          reason: 'allocation_failed',
        })
        await client.query(
          `UPDATE payment_orders SET status='refund_requested',updated_at=$2
          WHERE hold_id=$1 AND status<>'paid'`,
          [hold.id, now()],
        )
        return { status: 'refund_requested', refundId }
      }
    })
    if (outcome.refundId) await processRefund(outcome.refundId)
    return outcome
  }

  api.post('/payments/verify', session, async (req, res) => {
    requireGateway()
    const {
      holdId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = req.body ?? {}
    if (
      typeof holdId !== 'string' ||
      holdId.includes('\0') ||
      holdId.length > 100 ||
      typeof paymentId !== 'string' ||
      !ID.test(paymentId)
    )
      throw bad()
    const {
      rows: [order],
    } = await pool.query(
      `SELECT o.* FROM payment_orders o JOIN holds h ON h.id=o.hold_id
      WHERE o.hold_id=$1 AND h.user_id=$2`,
      [holdId, req.user.id],
    )
    if (!order?.order_id || order.order_id !== orderId) throw forbidden()
    verify(gateway.secret, order.order_id + '|' + paymentId, signature)
    const result = await applyPayment(order, paymentId)
    if (result.bookingId) return res.json(await bookingDetails(pool, result.bookingId, req.user, now))
    if (result.status === 'failed')
      throw new ApiError(402, 'PAYMENT_FAILED', 'Payment was not captured. Please try again.')
    res.status(202).json({ status: result.status })
  })

  api.post('/payments/webhook', async (req, res) => {
    requireGateway()
    verify(gateway.webhookSecret, req.rawBody, req.get('x-razorpay-signature'))
    const id = req.get('x-razorpay-event-id') || createHash('sha256').update(req.rawBody).digest('hex')
    const duplicate = await pool.query('SELECT id FROM webhook_deliveries WHERE id=$1', [id])
    if (!duplicate.rowCount) {
      const { event, payload } = req.body
      if (['payment.captured', 'payment.authorized', 'payment.failed', 'order.paid'].includes(event)) {
        const payment = payload?.payment?.entity
        if (!payment?.order_id) throw bad()
        const {
          rows: [order],
        } = await pool.query('SELECT * FROM payment_orders WHERE order_id=$1', [payment.order_id])
        if (order) await applyPayment(order, payment.id)
      } else if (['refund.created', 'refund.processed', 'refund.failed'].includes(event)) {
        const refund = payload?.refund?.entity
        if (!refund?.id || !refund.payment_id) throw bad()
        const status =
          event === 'refund.processed' ? 'successful' : event === 'refund.failed' ? 'failed' : 'processing'
        const matched = await pool.query(
          `UPDATE refunds SET status=$3,reference=$2,updated_at=$4,error=$6
          WHERE payment_id=$1 AND amount=$5 AND (reference=$2 OR (reference IS NULL AND id=$7))
          AND status<>'successful' AND (status<>'failed' OR $3<>'processing')`,
          [
            refund.payment_id,
            refund.id,
            status,
            now(),
            refund.amount,
            status === 'failed' ? 'Refund rejected by provider.' : null,
            refund.receipt ?? null,
          ],
        )
        if (!matched.rowCount && status === 'successful' && refund.status === 'processed') {
          await recordProviderRefund(pool, now, refund)
        }
      }
      await pool.query(
        'INSERT INTO webhook_deliveries(id,received_at) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [id, now()],
      )
    }
    res.json({ received: true })
  })

  async function reconcile(order) {
    requireGateway()
    const result = await providerCall(() => gateway.payments(order.order_id))
    for (const payment of result.items) await applyPayment(order, payment.id)
    await pool.query('UPDATE payment_orders SET updated_at=$2 WHERE hold_id=$1', [order.hold_id, now()])
    return result.items.length
  }

  api.get('/payments/history', session, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT h.id AS "holdId",o.order_id AS "orderId",e.payment_id AS "paymentId",
      e.status,e.amount,e.created_at AS "createdAt",p.booking_id AS "bookingId",r.status AS "refundStatus"
      FROM payment_events e JOIN payment_orders o ON o.order_id=e.order_id JOIN holds h ON h.id=o.hold_id
      LEFT JOIN payments p ON p.reference=e.payment_id LEFT JOIN refunds r ON r.payment_id=e.payment_id WHERE h.user_id=$1
      UNION ALL SELECT h.id,NULL,p.reference,'paid',p.amount,p.created_at,b.id,r.status FROM payments p
      JOIN bookings b ON b.id=p.booking_id JOIN holds h ON h.id=b.hold_id LEFT JOIN refunds r ON r.booking_id=b.id
      WHERE p.provider='simulation' AND h.user_id=$1 ORDER BY "createdAt" DESC`,
      [req.user.id],
    )
    res.json(rows)
  })
  api.get('/admin/payment-orders', admin, async (req, res) => {
    const { rows } = await pool.query(`SELECT o.order_id AS "orderId",o.hold_id AS "holdId",o.amount,o.status,
      o.updated_at AS "updatedAt",b.id AS "bookingId",u.name,u.email FROM payment_orders o JOIN holds h ON h.id=o.hold_id
      JOIN users u ON u.id=h.user_id LEFT JOIN bookings b ON b.hold_id=h.id ORDER BY o.created_at DESC`)
    res.json(rows)
  })
  api.post('/admin/payment-orders/:id/reconcile', admin, async (req, res) => {
    const {
      rows: [order],
    } = await pool.query('SELECT * FROM payment_orders WHERE order_id=$1', [req.params.id])
    if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Payment order not found.')
    res.json({ checked: await reconcile(order) })
  })
  api.get('/admin/refunds', admin, async (req, res) => {
    const { rows } = await pool.query('SELECT ' + refundFields + ' FROM refunds ORDER BY created_at DESC')
    res.json(rows)
  })
  api.post('/admin/refunds/:id/retry', admin, async (req, res) =>
    res.json(await processRefund(req.params.id, true)),
  )

  async function maintain() {
    const jobs = await pool.query(
      `SELECT id FROM refunds WHERE status='requested' OR
      (status='processing' AND updated_at<$1) ORDER BY updated_at LIMIT 10`,
      [now() - 30000],
    )
    for (const job of jobs.rows) await processRefund(job.id)
    if (!gateway) return
    const orders = await pool.query(
      `SELECT * FROM payment_orders WHERE status IN ('created','pending','failed')
      AND order_id IS NOT NULL AND updated_at<$1 AND created_at>$2 ORDER BY updated_at LIMIT 5`,
      [now() - 45000, now() - 86400000],
    )
    for (const order of orders.rows) {
      try {
        await reconcile(order)
      } catch {
        await pool.query('UPDATE payment_orders SET updated_at=$2 WHERE hold_id=$1', [order.hold_id, now()])
      }
    }
  }
  return { processRefund, maintain }
}
