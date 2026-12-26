# SONIQ HTTP API

All paths below are relative to `/api`. For local development use [http://127.0.0.1:3001/api/health](http://127.0.0.1:3001/api/health) or make same-origin requests through the Vite proxy. The production server serves the built client and API on one origin.

## Conventions

- Send `Content-Type: application/json` for request bodies. Responses are JSON except for uploaded images and CSV exports. Use epoch milliseconds for times and integer paise for INR amounts. A price of `99900` means ₹999.
- Sign up or log in to receive a seven-day HttpOnly, SameSite=Lax session cookie. The local cookie is `soniq`. On HTTPS in production it is `__Host-soniq` with the Secure flag. Browser requests send the cookie automatically on the same origin. Do not send a user ID to establish identity.
- The API rejects cross-site browser writes. The signed Razorpay webhook has separate verification. Requests are limited to 360 per minute per IP per application process, excluding health checks. Signup, login and the two password recovery endpoints share a limit of 25 attempts per 15 minutes. Normal request bodies are limited to 256 KiB and event editor requests to 6 MiB.
- Successful responses use HTTP 200 unless indicated. Common failures include 400 for invalid input, 401 for missing authentication, 402 for failed payment, 403 for denied access, 404 for a missing record, 409 for a conflict, 410 for expired checkout, 413 for an oversized request, 415 for an unsupported media type, 429 for rate limits and 503 for an unavailable integration.

For example, on an HTTP 409 seat conflict, refresh inventory and let the customer choose again.

```json
{
  "error": {
    "code": "SEAT_UNAVAILABLE",
    "message": "One or more seats are no longer available. Please choose again."
  }
}
```

## Discovery and availability

These endpoints are public.

| Method and path | Response |
| --- | --- |
| `GET /health` | Checks the database and returns `{ status, serverTime }`. |
| `GET /concerts` | Published concerts ordered by start time, including categories, starting price, seat totals, featured and trending flags, and cancellation terms. The browser performs discovery filtering and sorting. |
| `GET /concerts/:id` | One published concert with the same fields. |
| `GET /concerts/:id/seats` | `{ concert, seats, serverTime }` with seat ID, row, number, category, price and status. |
| `GET /artwork/:id` | The stored JPEG, PNG or WebP image. The public URL is immutable and cacheable. |

The API seat states are `available`, `held`, `mine` and `booked`. Only the holder sees their own `holdId` and `expiresAt`. A local selection has no effect on availability until the server accepts a hold.

```sh
curl -fsS http://127.0.0.1:3001/api/concerts/neon-nights/seats
```

## Accounts and favourites

Successful account responses wrap the public profile as `{ user }`. The profile contains `id`, `name`, `email`, `phone` and `role`.

| Method and path | Access | Input and result |
| --- | --- | --- |
| `GET /auth/me` | Public | The current profile or `{ "user": null }`. |
| `POST /auth/signup` | Public | `{ name, email, password, phone? }` creates a customer, returns 201 and starts a session. Duplicate email returns 409. |
| `POST /auth/login` | Public | `{ email, password }` returns a profile and rotates the current session. |
| `POST /auth/logout` | Public | Revokes the current session, clears the cookie and returns `{ ok: true }`. |
| `POST /auth/forgot-password` | Public | `{ email }` returns 202 without disclosing registration. Returns 503 if delivery is unconfigured. |
| `POST /auth/reset-password` | Public | `{ token, password }` consumes a single-use reset token valid for 20 minutes and revokes all existing sessions. Sign in again. |
| `PATCH /profile` | Signed in | `{ name, phone }` updates contact details. Omit the phone or send an empty string to clear it. |
| `GET /favourites` | Signed in | An array of saved concert IDs. |
| `PUT /favourites/:id` | Signed in | Saves a published concert and returns `{ saved: true }`. |
| `DELETE /favourites/:id` | Signed in | Removes a saved concert and returns `{ saved: false }`. |

Passwords must contain 12–128 characters including a letter and a digit. Names use 2–70 characters. An optional phone accepts 7–15 digits with an optional country prefix. Email delivery requires `SMTP_URL`, `MAIL_FROM` and `APP_ORIGIN`. In the [opt-in private development inbox](../README.md#test-password-recovery-on-a-private-mac), all valid addresses receive the same HTTP 202 with `{"ok":true,"delivery":"local"}` and no link. The reset token is carried in the email link's URL fragment. Never log tokens, passwords or session cookies.

## Reservation and checkout

Except for the signed webhook, these endpoints require a session. Each customer can access only their own reservations and payment history.

| Method and path | Input and result |
| --- | --- |
| `POST /holds` | `{ concertId, seatIds }` for one to six distinct seats. Returns 201 with the entire reservation or fails without a partial hold. |
| `GET /holds/:id` | The reservation, including `status`, `serverTime`, `expiresAt`, `concert`, `seats`, `subtotal`, `fee`, `total`, `paymentMode`, `paymentStatus` and any `bookingId`. Reading never renews it. |
| `DELETE /holds/:id` | Releases an active reservation and returns its current details. A paid hold returns 409. |
| `POST /payments/confirm` | Local simulation only. Send `{ holdId, amount, method, outcome, idempotencyKey }`. A successful response is the booking. |
| `POST /payments/order` | Razorpay Test Mode only. Send `{ holdId }` for `{ keyId, orderId, amount, currency }`. The server calculates the quote and reuses the existing order. |
| `POST /payments/verify` | Send `holdId` with `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature` from Checkout. Returns a booking only after verification. |
| `POST /payments/webhook` | Server-to-server JSON with `X-Razorpay-Signature` over the raw body and optional `X-Razorpay-Event-Id`. Acknowledges delivery with `{ received: true }`. |
| `GET /payments/history` | The customer's payment events and successful simulations with amounts, timestamps, booking and refund references when available. |

### Try a local reservation

From an authenticated browser on a disposable, seeded local installation, this example reserves two seats and releases them without attempting payment.

```js
const response = await fetch('/api/holds', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ concertId: 'neon-nights', seatIds: ['B4', 'B5'] }),
})
const hold = await response.json()
if (!response.ok) throw new Error(hold.error.message)
const release = await fetch('/api/holds/' + encodeURIComponent(hold.id), { method: 'DELETE' })
if (!release.ok) throw new Error((await release.json()).error.message)
```

A reservation expires after five minutes or at the concert start, whichever comes first. The countdown derives from `expiresAt - serverTime`. Refresh the reservation after a lost response. A confirmed hold points to the original booking.

### Payment modes

With all three Razorpay variables absent, `paymentMode` is `simulation`. Use the server's `total` as `amount`, a method of `upi`, `card` or `netbanking`, and `success` or `failed` as the outcome. Generate one unique request key per attempt and retain it for network retries. A repeated successful request returns the same booking. A simulated failure leaves a valid hold available for another attempt. For a Test Mode `pending` payment, wait for reconciliation. Another order request returns 409 during that interval.

With `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` configured, `paymentMode` is `razorpay` and simulation is disabled. Startup rejects partial configurations and keys outside Test Mode. Never use real payment details. The server checks the signature against the stored order ID, fetches the provider's payment record and validates ownership, capture, currency, amount and allocation. HTTP 202 with `pending` or `refund_requested` is **not a confirmed booking**. Check reservation status and payment history before retrying.

Handled webhook events are `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed` and `refund.failed`. The delivery ledger deduplicates event IDs or a digest of the raw body. A background worker rechecks recent unresolved orders, including missed checkout callbacks. An unallocatable capture queues a refund. The Test Mode flow still requires separate provider verification with authorized test credentials.

## Bookings, cancellation and admission

| Method and path | Access | Input and result |
| --- | --- | --- |
| `GET /bookings` | Signed in | Own bookings including cancellations, newest first. |
| `GET /bookings/:id` | Owner | Concert, attendee, seats, receipt, payment status, cancellation terms and any refund. Each active seat has its own `ticketCode` and optional `checkedInAt`. |
| `POST /bookings/:id/cancel` | Owner | Cancels the entire eligible booking and returns updated details. No amount is accepted from the browser. |
| `GET /scanner/events` | Validator or admin | Published events and events with recorded bookings. |
| `POST /scanner/check-in` | Validator or admin | `{ concertId, code }` consumes one QR or manual ticket code and returns `{ bookingId, seatId, attendee, category, checkedInAt }`. |
| `GET /scanner/attendance?concertId=…` | Validator or admin | `{ sold, checkedIn, history }` including the latest 100 scans with attendee, validator, seat and time. |

Before cancellation, display `cancellation.eligible`, `deadline`, `refundable` and `nonRefundable`. The server checks the cutoff again, blocks cancellation after any check-in and invalidates cancelled tickets immediately. A refund can be `requested`, `processing`, `successful` or `failed`. Zero-refundable cancellations do not create refund jobs.

A check-in writes attendance immediately. Use the ticket's seat-specific code, **never the booking ID**. An unknown code returns 404. A wrong event, duplicate scan, cancelled or refunded ticket, or ended concert returns 409. The client renders the QR code and print/PDF layout from booking details.

## Administration

All routes in this section require the `admin` role. A validator cannot use them.

| Method and path | Input and result |
| --- | --- |
| `GET /admin/overview?days=7` | User, event, inventory, booking, attendance and revenue counts. Select 7, 30 or 90 days for the daily series in Indian Standard Time. |
| `GET /admin/concerts` | All event states with `sections`, inventory totals, `version`, `layoutLocked` and `hasBookings`. |
| `POST /admin/concerts` | Creates an event and its seats atomically. Returns 201 with the new editor record. |
| `PUT /admin/concerts/:id` | Send the current `version` and changes. Stale versions or unsafe edits return 409. |
| `POST /admin/concerts/:id/cancel` | Cancels the event, releases outstanding holds, invalidates confirmed tickets and requests full refunds. Returns `{ cancelledBookings }`. |
| `GET /admin/holds` | Active reservations with owner, seats, subtotal and deadline. |
| `GET /admin/bookings` | Filtered JSON report or downloadable CSV with payment, seat and refund details. |
| `POST /admin/bookings/:id/cancel` | Cancels an unused booking with a full refund and returns updated details. |
| `GET /admin/users` | Account IDs, names, emails, roles, access state, legacy flag and creation time. |
| `PATCH /admin/users/:id` | `{ role, disabled }` updates an eligible account and revokes its sessions. Roles are `user`, `validator` and `admin`. Self-edits and legacy account promotion are blocked. |
| `GET /admin/payment-orders` | Razorpay order states with hold, customer and booking references. |
| `POST /admin/payment-orders/:id/reconcile` | Rechecks the provider order ID and returns the number of payments checked. |
| `GET /admin/refunds` | Refund jobs, amounts, reasons, statuses and provider references. |
| `POST /admin/refunds/:id/retry` | Retries an eligible job using its original identifier or returns its current state. Review the provider record first. |

The booking report accepts `search`, `concertId`, `status` (`confirmed` or `cancelled`), `sort` (`recent`, `oldest`, `highest`, `lowest` or `concert`) and `format=csv`. For example, `GET /api/admin/bookings?concertId=neon-nights&status=confirmed&sort=highest&format=csv` downloads confirmed sales ordered by amount. Treat exports as private customer data.

### Example event body

Send this shape to `POST /api/admin/concerts` with a future timestamp and a bundled poster path or a base64 JPEG, PNG or WebP data URL up to 3 MiB decoded.

```json
{
  "name": "City Lights",
  "performer": "Nova Vale",
  "startsAt": 1899293400000,
  "city": "Ahmedabad",
  "venue": "GIFT City Grounds",
  "durationMinutes": 120,
  "genre": "Electronic",
  "description": "An outdoor set of live synths and percussion.",
  "artwork": "/art/neon-nights.webp",
  "featured": false,
  "trending": false,
  "status": "draft",
  "cancellationHours": 24,
  "refundPercent": 80,
  "sections": [
    { "category": "VIP", "rows": 2, "columns": 12, "price": 499900 },
    { "category": "Premium", "rows": 3, "columns": 12, "price": 299900 },
    { "category": "Gold", "rows": 3, "columns": 12, "price": 199900 },
    { "category": "Silver", "rows": 2, "columns": 12, "price": 99900 }
  ]
}
```

Include all four sections when changing the layout. Each section has 1–23 rows, 3–24 seats per row and a price of 100–10,000,000 paise. The whole event permits 26 rows at most. Reservation history locks the layout. Active reservations restrict changes to price, terms and publication. Existing sales protect ticket details and cancellation terms. The editor supports `draft`, `published` and `archived`. Use the explicit cancellation action for `cancelled`.
