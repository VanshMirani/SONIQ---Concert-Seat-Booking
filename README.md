# SONIQ

**Feel the music. Own your seat.** SONIQ is a local concert booking app for six fictional shows in India. Search concerts, filter by genre or city, compare dates and prices, choose up to six seats, and try a simulated checkout. Confirmed tickets include a QR code and can be printed or saved as a PDF.

The featured carousel uses [original concert artwork](docs/artwork.md) served from the project. Select **3D Stage** to load the interactive Three.js scene. A CSS stage is available without WebGL. The skippable intro runs once per tab and respects reduced motion. Saved shows are stored locally per demo user. Booking history comes from SQLite.

## Run locally

Use **Node.js 24** and npm. The project declares Node.js 22.13 or newer for built-in `node:sqlite`. Development uses Node.js 24.19.0. Some Node versions print an experimental SQLite warning.

From the root of a fresh checkout, run the following commands.

```sh
node --version
npm ci
npm run dev
```

Open [SONIQ](http://127.0.0.1:5173). Vite forwards `/api` to [Express](http://127.0.0.1:3001/api/health). The first start creates and seeds `data/soniq.sqlite`. Subsequent starts keep existing sessions, inventory and bookings. No database service, API keys or environment files are required.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run Vite and the API together. Stop both with Ctrl+C. |
| `npm test` | Run isolated HTTP integration tests. No running server required. |
| `npm run build` | Create a production frontend in `dist/`. |
| `npm start` | Start Express. After a build it also serves the frontend at [127.0.0.1:3001](http://127.0.0.1:3001). Stop the development server first. |

Vite requires port 5173. Set `PORT` to choose an alternative API port if 3001 is busy. The development proxy reads the same setting.

## Try a two-person booking

1. Open the app in two tabs. Choose **Vansh Mirani** in one and **Richa Rupareliya** in the other. **Rajveer Gill** is also available. Each tab stores its own server-issued bearer token in `sessionStorage`. A duplicated tab can inherit the original identity, so explicitly choose a different person.
2. In each tab open **Neon Nights** in Ahmedabad and pick the same available seat. A violet selection is local. Both users can select it.
3. Continue to payment in the first tab. The server holds the entire selection for five minutes. It now appears cyan to the owner and amber to everyone else. The seat map polls every 2.5 seconds. If the second tab submits its selection before the next poll, the server rejects the conflict.
4. Simulate a failed payment. Refresh checkout to verify that the deadline stays the same. Retry successfully via UPI, card or net banking, then open **My Bookings** and view the ticket. Use **Download Ticket** and select **Save as PDF** in the browser print dialog.
5. For a release test, reserve another seat and cancel at checkout or let the clock run out. The other user can then reserve it.

Authentication is intentionally a demo. Anyone can choose any seeded identity. The server checks ownership against the user attached to the bearer token. Payment options are simulations using demo contact details. No credentials or real money are involved.

## Implementation

| Layer | Technology |
| --- | --- |
| Browser | React, React Router, Vite, JavaScript and CSS |
| Visuals | Three.js, Framer Motion, Lucide React, locally packaged Inter and Space Grotesk fonts |
| Tickets | `qrcode.react` and the browser print dialog |
| API and data | Express 5, Node.js and SQLite through `node:sqlite` |
| Tests | Node test runner, built-in `fetch` and worker threads |

### Pricing and availability

Each show has ten rows of twelve seats. Prices are stored and transmitted as **integer paise**. The server adds a 5% convenience fee rounded to the nearest paise. For example, A1 and I3 cost ₹5,998 plus ₹299.90, giving a checkout amount of `629790` paise. All events begin at the same price. Sorting uses the cheapest available tier, so the order can change when lower-priced seats sell out.

| Rows | Category | Seats per show | Price per seat |
| --- | --- | ---: | ---: |
| A–B | VIP | 24 | ₹4,999 |
| C–E | Premium | 36 | ₹2,999 |
| F–H | Gold | 36 | ₹1,999 |
| I–J | Silver | 24 | ₹999 |

### Booking and payment invariants

1. **Reserve as a group.** `BEGIN IMMEDIATE` acquires the SQLite writer lock before availability checks. The server releases expired holds, validates the concert and requested seats, snapshots their prices and conditionally assigns all seats to a new hold. A contested seat returns HTTP 409. The request cannot reserve a subset.
2. **Enforce the deadline.** The server computes a five-minute expiry, capped at the concert start time. Checkout reads `serverTime` and `expiresAt` to display the remaining time. A cleanup task runs every 15 seconds. Each reservation and confirmation independently checks expiry inside the transaction, so a delayed task cannot extend a hold. Cancellation releases only seats attached to that hold.
3. **Confirm once.** The server checks the authenticated user, hold state, expiry, every seat assignment and the amount against the stored quote. A failed simulation leaves the hold available for retry until its deadline. For success, payment, booking, seat assignments and the hold transition commit together. An error rolls them all back.
4. **Retry safely.** Resend the same payload and `idempotencyKey` if a successful response might have been lost. The server returns the original booking to its owner. A key reused with a different payload or a second key used to pay a confirmed hold conflicts. Failed simulations do not consume a successful payment key.

SQLite uses WAL, foreign keys and a five-second busy timeout. WAL allows readers to continue while a writer works. Concurrent writers serialize at the database, including writers using separate connections. The unique seat constraint is an additional guarantee even if application code attempts a duplicate insert.

### Schema

See [schema.sql](server/schema.sql) for constraints and indexes and [database.js](server/database.js) for seed data and transaction handling.

| Table | Responsibility |
| --- | --- |
| `users` | Demo names, email addresses and masked phone numbers. |
| `sessions` | Hash of the issued token, owning user and creation time. |
| `concerts` | Event metadata, artist, start time, duration, venue, artwork and featured flag. |
| `seats` | One row per `(concert_id, id)` with price and nullable hold or booking references. A check constraint prevents both references being set. |
| `holds` | User, concert, creation time, expiry and state. A partial index covers active expirations. |
| `hold_seats` | Seat IDs and price snapshots for each hold, retained after expiry. |
| `bookings` | One confirmed booking per hold. The hold identifies its owner. |
| `booking_seats` | Paid seat assignments with `UNIQUE(concert_id, seat_id)`. The same seat label can be sold for different shows. |
| `payments` | Successful simulated charge in paise, method, primary idempotency key and unique booking reference. A deferred foreign key requires the booking to exist at commit. |

### REST API

The base URL is `http://127.0.0.1:3001/api`. Send JSON for POST requests. For routes marked **Session**, set `Authorization: Bearer <token>` with the token returned by `POST /demo-session`. Timestamps are Unix milliseconds. The interface shows concert times in IST.

| Method and path | Access | Input or result |
| --- | --- | --- |
| `GET /health` | Public | API status and server time |
| `GET /users` | Public | Available demo identities |
| `POST /demo-session` | Public | Send `{"userId":1}` for a token and user, HTTP 201 |
| `GET /concerts` | Public | Concert list, categories, minimum prices and availability |
| `GET /concerts/:id` | Public | One event, for example `neon-nights` |
| `GET /concerts/:id/seats` | Session | Concert, server time and seats with `available`, `mine`, `held` or `booked` status |
| `POST /holds` | Session | Send `{"concertId":"neon-nights","seatIds":["A1","I3"]}` for a hold, quote and deadline, HTTP 201 |
| `GET /holds/:id` | Session | Owner's hold, seats, totals, status and server time |
| `DELETE /holds/:id` | Session | Cancel an active hold and release its seats |
| `POST /payments/confirm` | Session | Submit the payment simulation below and receive a confirmed booking on success |
| `GET /bookings` | Session | Current user's confirmed bookings |
| `GET /bookings/:id` | Session | One booking with event, seat, price and payment details |

Example payment for the two seats above. Substitute the actual hold ID and the exact `total` returned by the server. Generate a unique key per attempt and retain it for network retries.

```json
{
  "holdId": "<hold id>",
  "amount": 629790,
  "method": "upi",
  "outcome": "success",
  "idempotencyKey": "dbe7fa05-2fd6-4d63-bab4-354b774bfce4"
}
```

Methods are `upi`, `card` or `netbanking`. Outcomes are `success` or `failed`. Errors have the shape `{"error":{"code":"…","message":"…"}}`. HTTP 400 indicates invalid input or a wrong amount, 401 a missing or invalid session, 402 a simulated decline, 403 another user's resource, 404 an unknown resource, 409 a conflict and 410 an expired checkout.

## Verification

Run `npm test`. Each test starts Express on an ephemeral loopback port with a fresh temporary SQLite file. An injected server clock makes the expiry boundary deterministic. The cleanup test inspects SQLite directly after advancing the clock, without an API request that might release the seats.

The [integration suite](test/booking.test.js) includes competing users, a 20-request race across two independent HTTP servers sharing one SQLite file, simultaneous payment retries, cancellation, price manipulation, cross-user access, a storage failure mid-confirmation and history after reopening the database. The tests leave the development database untouched.

## Local limitations

SQLite serializes writes on one machine. Seat polling can momentarily show stale availability, so checkout always revalidates the selection. The event calendar is fixed in 2027. Demo sessions have no identity verification, and the QR code carries a booking reference only. The app has no payment gateway, ticket scanner or email delivery.

## Design note for 50,000 seats and 500,000 visitors in ten minutes

The following is a **proposed production architecture**. The local app above runs Express and SQLite without these services. The expected average is about 833 arrivals per second, with a much larger surge likely when sales open.

- **CDN and capacity.** Serve immutable artwork, scripts and venue geometry from a CDN. Place stateless API instances behind a health-aware load balancer across availability zones. Pre-scale before the sale and adjust capacity using request latency and queue depth. Keep database connections in bounded pools.
- **Admission control.** Put a virtual waiting room ahead of the seat map. Issue signed, short-lived admission tokens in queue order. Pace entry against measured checkout capacity, rate-limit by account and IP, and add retry jitter so a surge of refreshes cannot overwhelm inventory.
- **Temporary holds.** Place an event's Redis keys in the same cluster slot. Use a Lua script to check every requested seat and acquire all keys with one hold ID and a five-minute TTL, or acquire none. Release only matching owners. Record the lease and expiry durably and reconcile Redis against PostgreSQL after failover before admitting more buyers.
- **Durable inventory.** In PostgreSQL, lock requested seat rows in a consistent order with `SELECT ... FOR UPDATE`. Use conditional writes that check ownership, expiry and unsold state. Verify affected row counts and commit the entire group together. Enforce unique constraints on concert-seat pairs and confirmed hold IDs.
- **Payment recovery.** Persist an idempotency key before contacting the provider, deduplicate webhooks and prefer authorization before capture. Reconcile pending attempts against provider records. If payment succeeded but confirmation failed, retry only for the original valid allocation. Otherwise void the authorization or issue an idempotent refund, notify the customer and alert operators on unresolved cases.
- **Live updates and recovery.** Publish committed changes through a transactional outbox to a stream. Fan out versioned section updates over WebSockets or server-sent events, cache snapshots and resync clients after gaps. Monitor replication lag, lost updates, hold conflicts and payment discrepancies. Pause admission during failures, fail over to a replica and rebuild caches from durable state before reopening.
