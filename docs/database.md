# SQLite operations and data model

SONIQ stores accounts, sessions, recovery digests, favourites, events, seats, posters, payments, issued tickets, check-ins and refunds together in one SQLite file. The default is `data/soniq-demo.sqlite` under this project. Use one server instance and local writable storage. A host that discards the filesystem also discards these records.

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
- **Reservations.** The API uses `BEGIN IMMEDIATE` for inventory changes. It releases expired claims, conditionally updates free seats and checks the number claimed. Work on the same file queues within the Node process. SQLite locks serialize writers across processes. Any mismatch rolls back the group. The deadline is five minutes after the server accepts the request or the concert start, whichever comes first. Reads treat expired holds as available immediately. A background sweep clears stale pointers.
- **Sales.** Confirmation validates ownership, expiry, each assignment and the total with the 5% convenience fee. One hold can yield at most one booking. Unique payment keys and references reject duplicate settlements. The payment foreign key is deferred until commit so a booking, payment and all seat changes share one transaction. The partial unique index `one_active_ticket` permits only one unreleased ticket per concert seat.
- **Admission and reversals.** Each ticket has a unique random code. A composite primary key allows one check-in per booking and seat. Cancellation retains historical ticket rows and sets `released_at` before resale. The payment identifier can be refunded only once. SQLite triggers record the initial refund state and subsequent changes. Another trigger increments the concert version to reject stale edits.

## Local setup

Use Node.js 24.19.0 with the project dependencies available. A fresh demo needs only `npm run db:seed` and `npm run dev`. The seed applies migrations and fills missing sample concerts. For an empty schema use `npm run db:migrate`. Normal startup applies pending migrations without seeding. Create accounts through signup. No password or staff account is supplied.

Set `SQLITE_PATH` only to override the default location. A relative path resolves from the process working directory. Keep the file and SQLite sidecars private. An existing file with an unrelated schema is refused before enabling WAL. The old `data/soniq.sqlite` file is never selected by default. The PostgreSQL settings are unused and no PostgreSQL records move automatically.

## Import a previous SQLite installation

1. Keep the old deployment and database intact. Obtain an authorized, consistent backup from the original host before replacing any instance with ephemeral storage. Use [SQLite online backup](https://www.sqlite.org/backup.html) to include committed WAL changes. A raw copy of just the main file during writes may miss data. A final cutover requires quiescing writes or reconciling later changes.
2. Use a separate new SQLite target. Verify `SQLITE_PATH` privately, then run `npm run db:import -- /absolute/path/to/soniq-snapshot.sqlite`. The command applies schema migrations, opens the snapshot read-only, checks its integrity and foreign keys and copies explicit legacy fields in one data transaction. A populated target is rejected. Never reset an occupied database to retry.
3. Compare the printed per-table counts with the snapshot. Verify concert times, inventory, booking totals, payments and ticket assignments. A mismatched quote, charge or occupied seat aborts the import. The schema can remain after failure, but the imported rows roll back. Keep the source backup until acceptance.
4. Run `npm run db:seed` only if missing sample concerts are wanted. Start the app and check the customer and administrative views against the imported data before directing any public traffic to it.

Legacy users have no verified passwords. Imported accounts are disabled and reserve their normalized email addresses. Their paid bookings remain linked, with new per-seat QR codes and simulated payment references. No legacy session, password or role is imported. Unpaid holds are marked expired or cancelled and released. A trusted operator would need a separate identity verification and account recovery process for legacy customers. Existing demo sessions cannot claim their data.

The importer supports the previous SONIQ schema and 5% fee policy. It reads the snapshot into memory before inserting rows, so use it for the original small installation. It cannot recover a database already lost on an ephemeral host or import browser-only preferences. Do not commit backups, connection strings or private account information.

## Access and roles

New signups receive the application role `user`. To bootstrap staff, independently verify the account owner and read the numeric account ID from the intended database. From a trusted administrative shell, replace the example ID in `npm run db:role -- 42 admin` or `npm run db:role -- 42 validator`. The script promotes only enabled password-backed customer accounts. Administrators can manage staff access in the dashboard. The validator role grants admission tooling without event editing or financial management. An administrator role belongs to an application account. Never infer ownership from an old demo profile.

## Migration and hosting requirements

- [The adapter](../server/database.js) enables foreign keys, WAL, full synchronous writes and a five-second busy timeout. It checks the migration ledger against [schema.sql](../server/schema.sql) and [commerce.sql](../server/commerce.sql). Append migrations for future changes. Changing applied migrations blocks startup.
- Keep one server instance per database. SQLite permits a single writer at a time. This setup gives up PostgreSQL's concurrent row-level writers and multi-host pooling. A slow external writer can stall synchronous database work.
- Set `APP_ORIGIN` to the HTTPS site origin on a host. See the [deployment instructions](../README.md#deployment-and-limitations). Build artifacts and private SQLite files must stay separate.
- Keep an authorized consistent copy outside the repository before changing a service. Verify restoration in an isolated location and reconcile all writes before switching an existing deployment. Never copy just the live main file while WAL contains pending changes.
- The importer supports legacy demo snapshots only. For this upgraded SQLite schema, restore a full consistent backup to a separate location. For PostgreSQL data, a separately reviewed export and conversion would be required.

## Verification and recovery

Run targeted database checks against temporary fixtures as described in [verification](verification.md). Compare ticket ownership, active seat assignments, payment and refund totals, check-ins and uploaded artwork after any authorized restore. Retain the original until reconciliation is complete.
