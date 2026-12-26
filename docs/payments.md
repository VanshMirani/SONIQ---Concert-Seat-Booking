# Payments, refunds and ticket admission

**SONIQ is a test application.** The automated suite uses a mock gateway and real PostgreSQL transactions. It does not establish that a particular Razorpay account, hosted Checkout, webhook route or refund is working. No live payment mode is supported.

## Choose a mode

| Server configuration | Behaviour |
| --- | --- |
| All three Razorpay variables absent or empty | The local simulator offers success and failure actions. It never calls Razorpay. |
| Complete Test Mode configuration | The browser loads Razorpay Standard Checkout on demand. The server disables the simulator endpoint. |
| Partial configuration or a live key ID | Startup fails. Correct the configuration before restarting. |

Keep these values in a private environment file or the host's secret store. Never put secrets in a browser bundle, a `VITE_` variable, a screenshot, a log or Git.

| Variable | Purpose |
| --- | --- |
| `RAZORPAY_KEY_ID` | The account's public Test Mode key identifier starting with `rzp_test_`. Only this ID is returned to the browser. |
| `RAZORPAY_KEY_SECRET` | Server-only API secret and Checkout signature key. |
| `RAZORPAY_WEBHOOK_SECRET` | Separate secret shared only by the server and the Test Mode webhook configuration. |

### Test Mode setup after authorization

1. In the authorized account's Test Mode dashboard, use a Test Mode key pair and enable automatic payment capture. SONIQ does not capture manually authorized payments. Follow the [Standard Checkout integration guide](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/).
2. Configure a Test Mode webhook at the public HTTPS origin followed by `/api/payments/webhook`. Use the same webhook secret on both ends. Subscribe to `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed` and `refund.failed`. A provider cannot deliver webhooks to a loopback address. See [Razorpay webhook validation and testing](https://razorpay.com/docs/webhooks/validate-test/).
3. Set the three server variables together and restart the authorized test instance. Hosted instances also need their HTTPS `APP_ORIGIN` and a persistent `DATABASE_URL`. Do not change payment modes while orders or refunds are outstanding.
4. Check for the **Razorpay Test Mode** label before opening Checkout. Use only the provider's test fixtures. Verify a failure and retry, then compare the payment ID, amount, booking and webhook delivery against the test dashboard. Cancel an eligible booking, confirm a single refund and check that the original QR code is refused. Keep this verification separate from the automated test results.

## API and ownership

Paths below include the `/api` prefix. Mutations use JSON. The customer's session identifies the owner. Only the signed webhook endpoint accepts provider calls without a session. Currency is INR and every API amount is an integer number of paise.

| Method and path | Purpose |
| --- | --- |
| `POST /api/holds` | Accepts `concertId` and one to six distinct `seatIds`. Returns the locked prices, expiry, total and payment mode. |
| `GET /api/holds/:id` · `DELETE /api/holds/:id` | Recover checkout, including `paymentStatus` when a gateway order exists, or release an unpaid reservation. |
| `POST /api/payments/order` | Accepts `holdId`. Returns a Test Mode key ID, provider order ID, server amount and currency. |
| `POST /api/payments/verify` | Accepts `holdId`, `razorpay_order_id`, `razorpay_payment_id` and `razorpay_signature`. Returns a booking, HTTP 202 for pending capture or requested compensation, or an error. |
| `POST /api/payments/webhook` | Verifies the exact request bytes before reading or acting on provider event data. |
| `POST /api/payments/confirm` | Simulator only. Accepts `holdId`, `amount`, `method`, `outcome` and a stable `idempotencyKey`. |
| `GET /api/payments/history` | Returns the owner's provider observations, successful simulator receipts and associated refund states. |
| `GET /api/bookings` · `GET /api/bookings/:id` | Returns the owner's bookings, payment references, tickets, cancellation quotes and refund progress. |
| `POST /api/bookings/:id/cancel` | Rechecks eligibility and cancels the entire booking. |
| `GET /api/admin/payment-orders` · `POST /api/admin/payment-orders/:id/reconcile` | Administrators can inspect orders and recheck an individual provider order ID. |
| `GET /api/admin/refunds` · `POST /api/admin/refunds/:id/retry` | Administrators can review refund jobs and retry an unresolved operation by its local refund ID. |
| `POST /api/admin/bookings/:id/cancel` · `POST /api/admin/concerts/:id/cancel` | Administrators can cancel an unused booking or cancel an entire event. |
| `GET /api/scanner/events` · `GET /api/scanner/attendance?concertId=…` | Administrators and validators can select an event, view counts and inspect the most recent 100 check-ins. |
| `POST /api/scanner/check-in` | Administrators and validators submit `concertId` and one seat's opaque `code` for online admission. |

## What happens if checkout is interrupted?

- **Hold.** PostgreSQL locks the event and all requested seats in a fixed order. A hold lasts at most five minutes and ends no later than the concert start. The server adds a 5% fee rounded to the nearest paisa. A failed attempt can be retried only during the original hold.
- **Order.** The official Node SDK creates a server-priced order. The hold ID is its receipt. A local lease prevents concurrent order creation and retries reuse the stored provider order. A pending payment blocks new attempts with HTTP 409 until reconciliation. Provider calls run outside seat transactions.
- **Verification.** The server checks the signed Checkout response against its own order ID or authenticates a webhook using the raw body. It fetches the payment from Razorpay and requires a matching order, amount, currency and captured state before issuing tickets. A browser redirect or authorization alone cannot confirm a booking.
- **Commit.** The payment, booking, seat assignments and hold conversion commit together. PostgreSQL uniqueness constraints protect payment references, idempotency keys, bookings per hold and active seat assignments. Replays resolve to the original booking. A failed simulation never inserts a settled payment.
- **Recovery.** Webhooks can complete a booking after a tab closes. The periodic worker also checks up to five unresolved orders per pass after 45 seconds of inactivity, for the first 24 hours. An administrator can reconcile an older order with a known provider ID. If capture succeeded but issuance failed or the hold expired, SONIQ rolls back ticket creation and records a full refund job. If PostgreSQL itself was unreachable, provider redelivery or reconciliation must recover that observation.
- **Refund.** Jobs progress from `requested` to `processing` and then `successful` or `failed`. A database trigger preserves transitions. The worker claims at most ten eligible jobs per pass and can reclaim a stale processing lease after 30 seconds. The normal-refund REST call sends the same local UUID as both receipt and `X-Refund-Idempotency` because this SDK version filters custom headers. Once a provider refund ID is known, retries query that refund instead of initiating another. See [Razorpay's retry and idempotency guidance](https://razorpay.com/blog/payment-gateway-webhooks-india/).

## Cancellation and admission rules

The customer quote uses the configured percentage of the entire payment, rounded down to whole paise. At or beyond the configured deadline, or after any ticket in the booking has been scanned, customer cancellation is refused. An administrator can fully refund an unused booking outside the customer deadline. Event cancellation ends active holds and requests full refunds for all still-confirmed bookings. Previously cancelled bookings keep their original refund history.

Cancellation immediately voids ticket codes and releases eligible seats in the same database transaction. A refund delay does not reactivate a ticket. The signed webhook also recognizes a matching full refund initiated outside SONIQ and keeps already occupied seats unavailable. A QR code contains a random per-seat token. Treat it as a bearer ticket. The scanner checks it online against the event and booking state, refuses admission after the event ends, and records at most one check-in per booked seat. A check-in and customer cancellation lock the same booking, so only one can win.

## Testing and limitations

Run `npm test` using the isolated PostgreSQL setup in the [project README](../README.md). [Commerce tests](../test/commerce.test.js) inject a gateway with disposable signing material. They exercise tampered signatures, exact webhook bytes, duplicate and out-of-order delivery, pending capture, reconciliation, incorrect amounts, expiry, storage failures, refund retries, external full refunds, cancellation races, concurrent scanning and restart persistence. [Booking tests](../test/booking.test.js) cover concurrent holds, simulator idempotency and persistence.

The worker runs inside the web process. While it sleeps or is offline, pending jobs wait. Check failed refunds and ambiguous order creation in the provider's test dashboard before taking action. A terminal provider refusal, partial refunds initiated outside SONIQ, or an order created remotely without a saved provider ID may require manual review. Never create a second refund to work around an uncertain response. Camera access requires permission and a secure browser context. Manual codes still require a network connection.
