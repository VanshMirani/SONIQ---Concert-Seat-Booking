# SONIQ portfolio edition · Verification report

**Scope** — The portfolio branch is a locally verified release candidate for demonstrations. Its public [Render site](https://soniq-concerts.onrender.com/) and [health endpoint](https://soniq-concerts.onrender.com/api/health) still belong to the original assessment release. The home page, health endpoint and public concert listing returned HTTP 200 at the last read-only check. A previous cold start produced a temporary 502. No remote database or hosted checkout was used to obtain the results below.

[Source branch](https://github.com/VanshMirani/SONIQ---Concert-Seat-Booking/tree/portfolio/soniq-postgres) · [Setup and configuration](../README.md#run-locally) · [Browser gallery](screenshots/) · [Demo video](SONIQ_Project_Demo.mp4)

## Feature coverage

| Area | Locally verified | Outstanding external verification |
| --- | --- | --- |
| Accounts | Signup, duplicate protection, Argon2id, sign-in, session rotation, logout, profile changes, role and ownership checks, automated reset link capture and a manual Gmail SMTP delivery test | Email delivery from Render and sender reputation |
| Discovery | Guest access, fictional shows, saved concerts, search, filters, sorting, event details and visibility after publishing | Third-party map directions and calendar account actions |
| Seating | Live updates, group budget and aisle checks, zoom, seat states, keyboard navigation support, 3D comparisons and CSS fallback | Real venue geometry and physical devices |
| Checkout | Five-minute hold, conflict handling, expiration, refresh recovery, simulation failure and retry, payment reference and history | No real-money transactions supported |
| Razorpay Test Mode | SDK integration code, locally intercepted Checkout script, provider mock, signatures, raw webhooks, duplicate delivery, pending state, reconciliation and compensation | Authorized Test Mode keys, provider dashboard, capture, HTTPS webhook and refund delivery |
| Ticketing | Individual seat codes, QR rendering, PDF pagination, cancellation quote, release and resale, refund history, check-in and duplicate rejection | Physical camera and gate connectivity |
| Administration | Interactive charts, event publication, artwork uploads, inventory safeguards, users, pricing, reservations, reports, refunds and scanner controls | First verified staff accounts on the eventual host |
| Persistence | Idempotent PostgreSQL migrations and seed, SQLite fixture import and rollback, independent pools, sessions, paid tickets and poster bytes after restart | Authorized legacy snapshot, managed PostgreSQL, restore drill and deployment |
| Presentation | 27 actual screenshots and a silent 76-second H.264 recording, 1920 × 1080, 24 fps | Public deployment of this version |

## Password recovery delivery

The recipient confirmed receipt of a password reset email through Gmail SMTP in a manual test using an isolated local PostgreSQL database. Automated tests use a local inbox or a mock delivery handler. Delivery from Render remains unverified.

## Tests and reproducibility

### Current checks

The suite now contains **68 Node tests**. All **10 database-free tests passed**. Five new tests cover safe handling of invalid connection URLs, inbox permissions and ownership, application initialization errors, HTTP port conflicts and Vite startup failures. The tests simulate listener errors and verify that a retry can start and close cleanly.

The full rerun stopped before the first test because the operating system denied PostgreSQL shared memory allocation. It also denied a separate Unix socket bind check. Rerun the complete suite and browser workflows in an environment that permits private PostgreSQL clusters and local sockets.

### Previous full run

Node 24.19.0 and PostgreSQL 15.19 were used on macOS. A clean working copy installed the locked dependencies with `npm ci --offline` using the available npm cache. The normal [installation commands](../README.md#run-locally) use `npm ci`. The development proxy and built server both served a deep link, six shows, a healthy API and the same signed-in test account across restart. The local seed added 720 seats, then added no duplicates on a second run.

| `npm test` group | Passed in the previous local run |
| --- | ---: |
| [Original booking scenarios adapted to PostgreSQL](../test/booking.test.js) | 24 |
| [Authentication and session controls](../test/auth.test.js) | 11 |
| [Admin, reporting and uploads](../test/admin.test.js) | 7 |
| [Payments, reversals and entry](../test/commerce.test.js) | 11 |
| [Migrations and import](../test/migration.test.js) | 3 |
| [Adjacent-seat finder](../test/finder.test.js) | 3 |
| [Vite origin handling](../test/dev-proxy.test.js) | 1 |
| [Local password recovery](../test/local-recovery.test.js) | 3 |
| **Total** | **63** |

No Node tests failed, were skipped or were cancelled. The seat race issued 20 simultaneous claims through two independent HTTP servers and PostgreSQL pools. Exactly one claim succeeded. Overlapping groups committed all or none. Interleaved admission and cancellation could not both win. The database rejected a second active ticket for a sold seat.

### Browser and build checks

The four Chrome workflows run separately from the Node suite. Run `npm run test:browser` for the production bundle and private PostgreSQL fixtures.

- [Customer](../scripts/customer-browser.js) uses independent cookie jars, holds both submissions until both customers are ready, then forwards real HTTP requests. It checks one 201 and one 409, the original checkout expiry, simulated failure and retry, refreshed ticket history, cancellation and resale.
- [Administration](../scripts/admin-browser.js) exercises chart controls, creates and publishes an event, confirms its guest listing, restarts the app, compares the uploaded poster byte for byte and checks eight administrative views at 360 px.
- [Ticket and layout](../scripts/ticket-browser.js) renders WebGL, switches seats, verifies reduced-motion fallback, prints two tickets to a two-page PDF and decodes the original ticket through a simulated camera. A repeated manual check-in is refused. Layout checks use 320, 390, 820, 1366 and 1920 px widths.
- [Provider and mail](../scripts/gateway-browser.js) exercises reset links, revocation, login, a locally intercepted Checkout response, pending state across refresh, signed capture replay, one issued ticket and one provider-mock refund. It blocks external requests.

`npm run lint`, `npm run build` and `git diff --check` passed locally. The browser scripts report unhandled page errors, console errors and unexpected HTTP failures. The checkout simulation deliberately produces a 402, seat contention a 409 and a duplicate scan a rejection.

### Issues found and fixed

The Vite string proxy rewrote the host and caused valid development signups to fail the origin check. It now preserves the host while cross-site writes remain blocked. Tests also wait for navigation before filling fields shared by different pages and scope booking references to the history list. Staff promotion revokes existing sessions and reset links. The pending-payment state survives refresh and prevents opening another order while the first attempt is unresolved. The scanner test supplies continuous video frames from a real issued QR instead of relying on a single frame.

## Changed files and release boundary

| Group | Files |
| --- | --- |
| Database | `server/database.js`, `server/schema.sql`, `server/commerce.sql`, `server/catalog.js`, `server/seed.js`, `server/import-sqlite.js` and `server/manage-db.js` |
| API | `server/app.js`, `server/index.js`, `server/auth.js`, `server/admin.js`, `server/box-office.js`, `server/payments.js` and `server/tickets.js` |
| Client | `src/main.jsx`, `shared.jsx`, `Account.jsx`, `Discovery.jsx`, `Seats.jsx`, `seat-finder.js`, `Stage.jsx`, `Checkout.jsx`, `razorpay.js`, `Bookings.jsx`, `Admin.jsx`, `AdminControls.jsx`, `EventManager.jsx`, `Scanner.jsx` and associated CSS |
| Tooling | npm manifests, `.node-version`, `.env.example`, `.gitignore`, Vite and ESLint configuration, [test fixtures and suites](../test/) and [role, browser and recording scripts](../scripts/) |
| Documentation | [README](../README.md), [database guide](database.md), [API reference](api.md), [payment guide](payments.md), screenshots, MP4 and this report |

**Portfolio readiness** — The local version demonstrates the booking and admission lifecycle with a simulator and reproducible provider mocks. It can be reviewed independently from the public demo.

**Production readiness** — Live release requires an approved migration and staging environment, verified external integrations, managed backups and recovery, operational monitoring and a separate deployment decision. The payment code explicitly rejects live key IDs. The current rate limiter runs per process. Reconciliation pauses whenever the web service sleeps. ESLint 9 emitted a deprecation notice during installation and should be updated alongside compatible React tooling.
