# PostgreSQL operations and data model

SONIQ stores accounts, inventory, purchases, tickets, check-ins, refunds and uploaded posters in PostgreSQL. The web server can restart with an empty local filesystem when it reconnects to the same database. SQLite is used only by the optional, explicit data importer and its tests.

## Entity relationships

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

The diagram shows the normal application relationships. A captured payment that could not be allocated can have a refund without a booking. The dotted poster link represents a URL stored in `concerts.artwork`, which can also point to a bundled file in `public/art/`. Two independent ledgers record applied SQL versions in `schema_migrations` and processed webhook identifiers in `webhook_deliveries`.

- **Inventory.** The seat key is `(concert_id, id)`. Composite foreign keys keep the current hold and booking within that concert. A check constraint prevents both pointers being set. Historical quote and ticket rows retain their own price in integer paise.
- **Reservations.** Each write uses a single pooled connection and a transaction. The API takes a shared event lock, releases expired claims, locks requested seat rows in a stable order and checks the number claimed. Any mismatch rolls back the group. The deadline is five minutes after the server accepts the request or the concert start, whichever comes first. Reads treat expired holds as available immediately. A background sweep clears stale pointers.
- **Sales.** Confirmation validates ownership, expiry, each assignment and the total with the 5% convenience fee. One hold can yield at most one booking. Unique payment keys and references reject duplicate settlements. The payment foreign key is deferred until commit so a booking, payment and all seat changes share one transaction. The partial unique index `one_active_ticket` permits only one unreleased ticket per concert seat.
- **Admission and reversals.** Each ticket has a unique random code. A composite primary key allows one check-in per booking and seat. Cancellation retains historical ticket rows and sets `released_at` before resale. The payment identifier can be refunded only once. A PostgreSQL trigger records refund state transitions.

## Local setup

Use Node.js 24.7 or later and PostgreSQL 14 or later. The server needs PostgreSQL features including `CREATE OR REPLACE TRIGGER` and `gen_random_uuid()`. Use a database dedicated to SONIQ and an account that can create tables, sequences, indexes, functions and triggers in its own schema. No PostgreSQL superuser is required.

With an existing local PostgreSQL service and permission to create databases, initialize the project with these commands.

```sh
npm ci
createdb soniq
cp -n .env.example .env
```

Keep any existing `.env` and set `DATABASE_URL` there. For a local server accepting the current OS account over TCP, an example is `postgresql://localhost:5432/soniq`. Use your server's actual host, database and authentication settings. For a Unix socket, append a query such as `?host=/tmp` pointing to the local socket directory.

For a **new installation** with six fictional shows and 720 seats, run

```sh
npm run db:migrate
npm run db:seed
npm run dev
```

A migration creates the schema without demo identities. Seeding skips any existing concert ID, preserving organizer edits and price changes. Starting the app also checks migrations but never runs the sample seed. Check [API health](http://127.0.0.1:3001/api/health) and [the public catalog](http://127.0.0.1:3001/api/concerts). If migrating old records, use the next section **before** seeding or starting the app.

## Import a previous SQLite installation

1. Keep the old deployment and database intact. Obtain an authorized, consistent backup from the original host before replacing any instance with ephemeral storage. Use SQLite's online backup facility to include committed WAL changes. A raw copy of just the main file during writes may miss data. A final cutover requires quiescing writes or reconciling later changes.
2. Use an empty, separate PostgreSQL target. Verify `DATABASE_URL` privately, then run `npm run db:import -- /absolute/path/to/soniq-snapshot.sqlite`. The command applies schema migrations, opens the snapshot read-only, checks its integrity and foreign keys and copies explicit legacy fields in one data transaction. A populated target is rejected. Never reset an occupied database to retry.
3. Compare the printed per-table counts with the snapshot. Verify concert times, inventory, booking totals, payments and ticket assignments. A mismatched quote, charge or occupied seat aborts the import. The schema can remain after failure, but the imported rows roll back. Keep the source backup until acceptance.
4. Run `npm run db:seed` only if missing sample concerts are wanted. Start the app and check the customer and administrative views against the imported data before directing any public traffic to it.

Legacy users have no verified passwords. Imported accounts are disabled and reserve their normalized email addresses. Their paid bookings remain linked, with new per-seat QR codes and simulated payment references. No legacy session, password or role is imported. Unpaid holds are marked expired or cancelled and released. A trusted operator would need a separate identity verification and account recovery process for legacy customers. Existing demo sessions cannot claim their data.

The importer supports the previous SONIQ schema and 5% fee policy. It reads the snapshot into memory before batching inserts, so use it for the original small installation. It cannot recover a database already lost on an ephemeral host or import browser-only preferences. Do not commit backups, connection strings or private account information.

## Access and roles

New signups receive the application role `user`. To bootstrap staff, independently verify the account owner and read the numeric account ID from the intended database. From a trusted administrative shell, replace the example ID in `npm run db:role -- 42 admin` or `npm run db:role -- 42 validator`. The script promotes only enabled password-backed customer accounts. Administrators can manage staff access in the dashboard. The validator role grants admission tooling without event editing or financial management. These application roles are separate from PostgreSQL permissions.

## Migration and hosting requirements

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Required server-side PostgreSQL URL. Use the same persistent database on every replica and across releases. |
| `DATABASE_CA_CERT` | Optional PEM CA for a private trust chain, with real newlines or escaped `\n`. |
| `TEST_DATABASE_URL` | Optional dedicated disposable database for tests only. It must allow creation of private schemas. |
| `APP_ORIGIN` | Public HTTPS origin for a hosted production server. Keep local development settings consistent with the main README. |

Use a managed, durable PostgreSQL service close to the web server. Confirm the provider's expiry, storage, connection and backup policies first. Use a TLS endpoint whose hostname matches its certificate. Remote connections enforce certificate verification even if URL parameters request weaker settings. Local Unix sockets and loopback connections may use plaintext. Supply a trusted CA through the server environment when necessary. Never expose database settings through Vite.

The pool allows up to ten connections per process by default. Budget for every replica plus migrations and maintenance. Use a direct endpoint or a compatible session pooler that supports PostgreSQL startup options, transaction locks and DDL. The client uses a 10-second connection timeout, an 8-second lock timeout and 30-second statement and idle transaction timeouts.

The migration runner in [server/database.js](../server/database.js) takes a transaction-scoped advisory lock and checks the SHA-256 checksum of each applied file. The initial migration pair is [schema.sql](../server/schema.sql) and [commerce.sql](../server/commerce.sql). Append new SQL files to the ordered list for future changes. An altered applied file blocks startup. Restore the original migration and add a forward migration instead of editing the ledger.

## Verification and recovery

- Run `npm test` as an ordinary, non-root user. Without `TEST_DATABASE_URL`, the runner uses installed `initdb` and `pg_ctl` on macOS or Linux to start a temporary private socket-only PostgreSQL cluster. Each test gets an isolated random schema. The runner removes its temporary cluster on completion. Tests never fall back to `DATABASE_URL`. For focused checks run `npm test -- test/migration.test.js test/booking.test.js`.
- Verify uploads with a disposable administrator and an original PNG, JPEG or WebP up to 3 MiB. Save the event, note its `/api/artwork/<id>` URL, restart the server with the same database, then compare the fetched MIME type and bytes with the original. Check again on a second instance before approving a release. Uploaded files live in PostgreSQL `BYTEA` rows and increase backup size. Replaced posters are retained.
- Before each production migration, take a provider snapshot or encrypted PostgreSQL backup outside the repository. Limit access to backups because they contain account and ticket data. Restore to a separate database periodically and check migration checksums, booking and refund counts, check-ins, seat ownership and poster bytes. Retain the original database through any cutover. Reconcile gateway events and writes made since the snapshot before resuming traffic after recovery.
