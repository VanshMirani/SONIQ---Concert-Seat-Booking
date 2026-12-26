# SONIQ · Concert seat booking

**Feel the music. Own your seat.** Explore concerts, compare the view from different rows, reserve a group of seats and take individual QR tickets to the door.

[Watch the 76-second walkthrough](docs/SONIQ_Project_Demo.mp4) · [Original live demo](https://soniq-concerts.onrender.com/) · [Live API health](https://soniq-concerts.onrender.com/api/health) · [API reference](docs/api.md) · [Database guide](docs/database.md) · [Payments and refunds](docs/payments.md) · [Verification report](docs/verification.md)

> This local SQLite interview candidate is based on the [upgraded portfolio code](https://github.com/VanshMirani/SONIQ---Concert-Seat-Booking/commit/5d18dc7cee1eda0364827e1428feaffbf0ccb12d). The original Render demo uses an older schema. The walkthrough shows the local upgrade with fictional accounts, simulated payments and a test camera feed. No live payment mode is supported.

![SONIQ homepage featuring Neon Nights](docs/screenshots/homepage.jpg)

## The problem

Two fans can see the same seat as available. One might refresh checkout, lose a connection or finish paying after the hold expires. A promoter may need to cancel the show, and a copied ticket can reach two entrances at once. SONIQ coordinates those decisions in SQLite so the browser can safely retry. Prices use integer paise and dates are displayed in Indian Standard Time.

| Experience | What to try |
| --- | --- |
| Discovery | Browse as a guest. Search artists and shows, filter by genre, city, date, price or availability, sort results and save favourites to an account. Open venue directions or add the show to Google Calendar. |
| Venue | Compare ticket tiers, inspect seat status, zoom or drag the map and use arrow keys. The adjacent-seat finder includes fees in the group budget and avoids aisles. Preview different seats with the Three.js stage or CSS fallback. |
| Checkout | Sign in without losing a local selection. Hold up to six seats, refresh the countdown, retry a failed simulation, open individual tickets and print one page per seat. |
| After purchase | Browse receipts in My Profile, review the refund before cancelling, revisit booking history and track the refund status. |
| Box office | Manage events, persistent poster uploads, seating plans, prices, account roles, holds, payments, cancellations and refunds. Explore charts and export filtered bookings as CSV. |
| Admission | Staff select the event, scan a QR or enter its code and see the attendance record. A repeated scan cannot create another entry. |

## Product tour

| Discovery | Concert details |
| --- | --- |
| ![Search and filtering](docs/screenshots/discovery.jpg) | ![Concert pricing, venue and policy](docs/screenshots/details.jpg) |
| **Interactive seat map** | **View From Your Seat** |
| ![Adjacent Premium seats](docs/screenshots/seats.jpg) | ![Illustrative stage view from seat C6](docs/screenshots/preview.jpg) |
| **Checkout** | **Individual tickets** |
| ![Timed simulation checkout](docs/screenshots/checkout.jpg) | ![Confirmation with two distinct entry codes](docs/screenshots/ticket.jpg) |
| **My Bookings** | **My Profile** |
| ![Booking list and ticket actions](docs/screenshots/bookings.jpg) | ![Profile and payment history](docs/screenshots/profile.jpg) |
| **Admin dashboard** | **Event management** |
| ![Sales, inventory and attendance](docs/screenshots/admin.jpg) | ![Event list](docs/screenshots/events.jpg) |
| **Seating and price editor** | **Venue scanner** |
| ![Organizer editor](docs/screenshots/editor.jpg) | ![Accepted ticket and attendance](docs/screenshots/scanner.jpg) |

| Mobile home | Seat selection | View preview | Admission |
| --- | --- | --- | --- |
| ![Mobile home](docs/screenshots/mobile-home.jpg) | ![Mobile map](docs/screenshots/mobile-seats.jpg) | ![Mobile 3D](docs/screenshots/mobile-preview.jpg) | ![Mobile scanner](docs/screenshots/mobile-scanner.jpg) |

[See all 27 browser captures](docs/screenshots/) including the [tablet view](docs/screenshots/tablet-seats.jpg), [3D hero](docs/screenshots/stage.jpg), [mobile checkout](docs/screenshots/mobile-checkout.jpg) and [mobile admin](docs/screenshots/mobile-admin.jpg). The photos are [original fictional artwork](docs/artwork.md). Tickets shown in this documentation belonged to a disposable database.

## Run locally

Use Node.js **24.19.0** and npm. The database uses the built-in `node:sqlite` module. From the candidate directory with the project dependencies available, start a fresh demo with these commands.

```sh
npm run db:seed
npm run dev
```

The seed command applies both migrations and supplies six shows. No external database, default login, mail account or payment provider is required. For a standalone checkout with no dependencies, the normal install step is `npm ci`. The database defaults to `data/soniq-demo.sqlite`. Never use an existing legacy database as this path. For an authorized legacy copy, see [import instructions](docs/database.md#import-a-previous-sqlite-installation) before seeding. Keep private settings outside version control.

Open [the web app](http://127.0.0.1:5173/) or [the API health check](http://127.0.0.1:3001/api/health). Vite proxies `/api` to Express. To run the built client and API on one local port, stop the dev server, run `npm run build` followed by `npm start` and open [port 3001](http://127.0.0.1:3001/).

### First visit

1. Choose a concert, select seats and follow **Sign in to reserve** to **Create account**. Use a name, a valid email and a password of 12–128 characters with letters and numbers. There are no built-in staff passwords or selectable demo identities.
2. Try a failed simulation, then retry successfully within the five-minute hold. Use **Download Ticket** and the browser’s **Save as PDF** option. Open a ticket in My Bookings to review cancellation terms.
3. For competition testing use separate browser profiles or an incognito window. Ordinary tabs share a secure account session.
4. To bootstrap staff, verify account ownership independently, then look up the numeric user ID in the intended database. Run `npm run db:role -- 42 admin` or `npm run db:role -- 42 validator` with the correct ID in place of 42. Promotion revokes sessions and unused reset links. Sign in again and open the account menu. Administrators can subsequently manage roles at `/admin/users`.

### Test password recovery on a private Mac

With a private SQLite test file, start the app with `npm run dev:recovery` in place of `npm run dev`. This is an explicit local-only delivery option. Keep SMTP settings empty. Use a private development database with test accounts.

1. Open [Forgot password](http://127.0.0.1:5173/forgot-password) and submit a registered test account’s email. Both known and unknown addresses show the same message.
2. From a second private terminal in the same checkout, run `npm run recovery:link`. Enter the same email at the prompt. Open the displayed link privately. Do not share or record it.
3. Set a new password, then sign in again. Completing a reset changes the account password and revokes all of its sessions. A link expires 20 minutes after the request. A newer request replaces the previous link.

Only the local OS account running the app can access this inbox. It can retrieve links for **any** eligible account in that test database, so never use this mode on a shared or production service. Links are held in memory, collected once through a private Unix socket and never returned by the HTTP API. Restarting the server clears uncollected messages. To turn off local delivery, stop the development process and start it with `npm run dev`. For email delivery, configure the three mail and origin settings below and use normal startup.

### Configuration

| Environment name | Use |
| --- | --- |
| `SQLITE_PATH` | Optional local filename ending in `.sqlite`. Keep it in a private writable directory outside `public` and `dist`. |
| `PORT` | Express port, default 3001. Render supplies its own port. |
| `APP_ORIGIN` | Required HTTPS site origin in production. Leave blank for ordinary local development, or use the exact local browser origin for local email recovery. |
| `SMTP_URL`, `MAIL_FROM` | SMTP transport and verified sender for password recovery. Outside local test mode, missing mail or origin settings return an explicit 503. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Leave all three blank for the simulator. Supply all three from an authorized Test Mode account for provider testing. A partial configuration or live key ID fails startup. |
| `NODE_ENV`, `RENDER` | Production uses `NODE_ENV=production`. Render supplies `RENDER=true`, enabling the hosted listener and proxy settings. |

## Architecture

React 19, React Router, Vite, modern CSS, Framer Motion, Lucide and Three.js power the client. Express 5 runs the REST API and serves the built site. Node’s Argon2id implementation, HttpOnly cookies, Helmet, request validation and rate limiting protect the account flows. The server uses `node:sqlite`, the Razorpay Node SDK and Nodemailer. QR rendering uses `qrcode.react` and the scanner lazy-loads `jsQR`.

```mermaid
flowchart LR
  C[Customer browser] -->|Same origin| A[Express API]
  D[Admin dashboard] --> A
  V[Validator scanner] --> A
  A --> S[Sessions and roles]
  A --> B[Reservations and tickets]
  A --> O[Event management and reports]
  S --> DB[(SQLite)]
  B --> DB
  O --> DB
  S -. Reset email .-> Mail[SMTP]
  B -. Test order and refund .-> R[Razorpay Test Mode]
  R -. Signed webhook .-> A
  W[Expiry and reconciliation jobs] --> DB
  W -. Check status .-> R
```

### Entity relationships

```mermaid
erDiagram
  users ||--o{ sessions : authenticates
  users ||--o{ password_resets : requests
  users ||--o{ favourites : saves
  concerts ||--o{ favourites : appears_in
  artwork |o..o{ concerts : supplies_poster
  concerts ||--|{ seats : offers
  concerts ||--o{ holds : receives
  users ||--o{ holds : owns
  holds ||--|{ hold_seats : quotes
  seats ||--o{ hold_seats : reserved_over_time
  holds ||--o| payment_orders : opens
  payment_orders ||--o{ payment_events : records
  holds ||--o| bookings : confirms
  bookings ||--|| payments : settles
  bookings ||--|{ booking_seats : issues
  seats ||--o{ booking_seats : ticket_history
  booking_seats ||--o| checkins : admits
  users ||--o{ checkins : validates
  bookings |o--o| refunds : may_require
  refunds ||--|{ refund_events : logs
```

The [migration guide](docs/database.md) explains foreign keys, immutable quote records, versioned migrations, poster storage and the read-only SQLite importer. `db:seed` inserts six fictional shows and 720 seats only when their concert IDs are missing. It preserves existing layouts and prices.

### Booking, payment and entry

1. **Reserve together.** The server starts a write transaction, checks the event, clears stale holds and verifies every seat assignment. A conflict rolls back the group and returns HTTP 409. A hold expires five minutes after acceptance or at showtime, whichever comes first. Refreshing does not extend it.
2. **Price on the server.** The hold fixes individual seat prices and the server adds a 5% fee. SQLite serializes competing writers. A conditional update checks inventory ownership and a partial unique index permits only one unreleased ticket per concert seat.
3. **Verify payment.** A simulation succeeds in one transaction. In provider mode, the server creates a Test Mode order, verifies the signed Checkout response or raw webhook and fetches the payment. It checks currency, order, amount and capture status. Pending attempts block new orders. Idempotency keys, unique references and the one-booking-per-hold constraint protect retries.
4. **Recover interruptions.** Reconciliation can confirm a valid paid hold after the browser closes. A captured payment that cannot receive seats creates a durable full refund request. Failed or ambiguous refunds remain visible for staff review. See [provider setup, webhooks and failure cases](docs/payments.md).
5. **Cancel safely.** The customer sees the refundable and retained amounts before confirming. The server checks the configured deadline, percentage and check-ins. Cancellation invalidates tickets, retains history and releases eligible inventory in a transaction. Cancelling an event also ends open reservations and requests full refunds for affected confirmed bookings.
6. **Admit once.** Each seat has a unique random code. The scanner checks the chosen concert, ticket status, refunds, prior scans and event end time. It records validator and time under a unique booking-seat key. A manual entry uses the same endpoint. Cameras require a secure context and permission.

### Identity and API boundaries

Guests can view published shows and availability. A seven-day session cookie identifies a signed-in user. The server stores only token digests and rechecks roles. Password resets expire after 20 minutes, are single use and revoke previous sessions. Customer routes enforce booking ownership, validator access is limited to admissions and administrators manage the box office. Public signup cannot assign a staff role.

[All 43 API routes, request examples, roles and error codes](docs/api.md) are documented separately. Start with `GET /api/concerts`, `GET /api/concerts/:id/seats`, `POST /api/holds`, `GET /api/holds/:id` and `GET /api/bookings`. The server chooses the payment mode.

## Verification

```sh
npm test
npm run lint
npm run build
npm run test:browser
git diff --check
```

The test runner uses temporary SQLite files isolated from the configured demo. The browser suite uses the same fixtures, existing Chrome and a loopback server. For just the SQLite adaptation, see the [verification record](docs/verification.md). Ten targeted checks passed. The historical results below belong to the PostgreSQL version.

| Check | Previously recorded local results |
| --- | --- |
| Node suite | **63 passed, 0 failed, 0 skipped**. Includes the original 24 booking cases, 20 concurrent claims across two pools, overlapping seat groups, account and role tests, local password recovery, rollback, expiry, migration, signature verification, refunds, seat suggestions and the Vite proxy. |
| Customer browser | Guest selection through signup, logout and login, filters, favourites, two independent sessions, one winner, countdown refresh, failed payment then retry, cancellation and immediate resale. |
| Admin browser | Interactive charts, event creation and editing, pricing, publishing and archiving, durable poster bytes and staff login after server restart, mobile admin routes. |
| Tickets and layout | Real WebGL and fallback, QR decoding using a simulated camera, duplicate rejection, a two-page PDF for two tickets, checks from 320 to 1920 pixels. |
| Provider browser | Local reset mail capture, replacement password, simulated Checkout script, signed pending callback, reload, captured webhook replay, ticket and refund. No external account was exercised. |

In a separate manual test with an isolated local PostgreSQL database, the recipient confirmed that the password reset email arrived through Gmail SMTP. The automated tests capture reset links locally. Delivery from Render still needs verification.

Run `npm run screenshots` to regenerate the gallery. With an H.264-capable FFmpeg on PATH or specified by `FFMPEG`, `npm run demo` records the local app into [SONIQ_Project_Demo.mp4](docs/SONIQ_Project_Demo.mp4). The recorder adds cursor motion and short captions. The video is silent.

## Deployment and limitations

1. Keep the existing service intact. Use a separate host for a fresh demonstration unless a consistent backup, import and final reconciliation have been approved. SQLite files on [Render Free](https://render.com/docs/free) disappear on restart, redeploy or spin-down. Use a single instance with durable local storage for accounts or bookings that need to survive.
2. Publish only the candidate contents at the root of a dedicated branch after review. Set `NODE_VERSION=24.19.0`, `NODE_ENV=production` and `APP_ORIGIN` to the exact public HTTPS origin. Use `SQLITE_PATH` for the private file on the mounted storage if applicable. Render supplies `PORT` and `RENDER`.
3. Build with `npm ci --include=dev && npm run build`. For an intentionally fresh sample demo, start with `npm run db:seed && npm start`. For a reconciled import, use `npm start` without seeding. Set the health path to `/api/health`.
4. The simulator works with the three payment variables unset. SMTP recovery is unchanged. [Render Free blocks SMTP](https://render.com/docs/outbound-connections), so omit mail settings there and expect HTTP 503 on password recovery. Never use the local recovery inbox on a hosted server.
5. Verify the selected revision, catalog and scoped account access on an approved deployment. Admin and validator roles still need a verified owner and access to the role command on the same database. A host without a shell or other authorized command runner cannot perform the usual initial staff setup.

**Current limits.** The public site has not been migrated. Hosted Razorpay Test Mode, email delivery from Render, durable SQLite restoration and physical camera behaviour remain unverified. The app validates email format but does not prove mailbox ownership at signup. Staff must verify identity before granting access. Shows in the seed data have fixed 2027 dates. The seat map models up to 26 rows of 24 seats. Polling can be briefly stale. Rate limits are per process and background jobs run only while the web process is awake. For larger deployments, add shared rate limiting, dedicated workers, earlier admission windows, mailbox verification, provider monitoring and tested disaster recovery.

## Design note for 50,000 seats and 500,000 visitors in ten minutes

This **proposed architecture** would move the single-instance SQLite demo to PostgreSQL for multi-instance sales. The current release uses database holds and polling. It does not include a distributed waiting room, Redis or streaming infrastructure. The expected average is about 833 arrivals per second, with a much larger surge likely when sales open.

- **CDN and capacity.** Serve immutable artwork, scripts and venue geometry from a CDN. Place stateless API instances behind a health-aware load balancer across availability zones. Pre-scale before the sale and adjust capacity using request latency and queue depth. Keep database connections in bounded pools.
- **Admission control.** Put a virtual waiting room ahead of the seat map. Issue signed, short-lived admission tokens in queue order. Pace entry against measured checkout capacity, rate-limit by account and IP, and add retry jitter so a surge of refreshes cannot overwhelm inventory.
- **Temporary holds.** Place an event's Redis keys in the same cluster slot. Use a Lua script to check every requested seat and acquire all keys with one hold ID and a five-minute TTL, or acquire none. Release only matching owners. Record the lease and expiry durably and reconcile Redis against PostgreSQL after failover before admitting more buyers.
- **Durable inventory.** In PostgreSQL, lock requested seat rows in a consistent order with `SELECT ... FOR UPDATE`. Use conditional writes that check ownership, expiry and unsold state. Verify affected row counts and commit the entire group together. Enforce unique constraints on unreleased concert-seat pairs and confirmed hold IDs.
- **Payment recovery.** Persist an idempotency key before contacting the provider, deduplicate webhooks and prefer authorization before capture. Reconcile pending attempts against provider records. If payment succeeded but confirmation failed, retry only for the original valid allocation. Otherwise void the authorization or issue an idempotent refund, notify the customer and alert operators on unresolved cases.
- **Live updates and recovery.** Publish committed changes through a transactional outbox to a stream. Fan out versioned section updates over WebSockets or server-sent events, cache snapshots and resync clients after gaps. Monitor replication lag, lost updates, hold conflicts and payment discrepancies. Pause admission during failures, fail over to a replica and rebuild caches from durable state before reopening.
