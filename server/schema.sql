-- SQLite migration 001. All times used by the API are Unix milliseconds.
-- Keep prices in integer paise. A disabled legacy identity has no password.
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'validator')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
) STRICT;
CREATE INDEX session_owner ON sessions(user_id);
CREATE INDEX session_deadline ON sessions(expires_at);

CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX reset_owner ON password_resets(user_id);
CREATE INDEX reset_deadline ON password_resets(expires_at);

-- Durable binary objects, never executable HTML or SVG uploads.
CREATE TABLE artwork (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes BLOB NOT NULL CHECK (length(bytes) > 0)
) STRICT;

CREATE TABLE concerts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  performer TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  city TEXT NOT NULL,
  venue TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  genre TEXT NOT NULL,
  description TEXT NOT NULL,
  artwork TEXT NOT NULL,
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0,1)),
  trending INTEGER NOT NULL DEFAULT 0 CHECK (trending IN (0,1)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived','cancelled')),
  cancellation_hours INTEGER NOT NULL DEFAULT 24 CHECK (cancellation_hours >= 0),
  version INTEGER NOT NULL DEFAULT 1,
  refund_percent INTEGER NOT NULL DEFAULT 100 CHECK (refund_percent BETWEEN 0 AND 100)
) STRICT;
CREATE TRIGGER concert_version AFTER UPDATE ON concerts
WHEN NEW.version = OLD.version
BEGIN
  UPDATE concerts SET version = OLD.version + 1 WHERE id = NEW.id;
END;
CREATE INDEX published_events ON concerts(starts_at) WHERE status = 'published';

CREATE TABLE favourites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  concert_id TEXT NOT NULL REFERENCES concerts(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, concert_id)
) STRICT;

CREATE TABLE holds (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  concert_id TEXT NOT NULL REFERENCES concerts(id),
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','expired','confirmed')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  UNIQUE (id, concert_id)
) STRICT;
CREATE INDEX active_expiry ON holds(expires_at) WHERE status = 'active';
CREATE INDEX user_holds ON holds(user_id);
CREATE INDEX concert_holds ON holds(concert_id, status);

CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  hold_id TEXT NOT NULL UNIQUE,
  concert_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  cancelled_at INTEGER,
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  UNIQUE (id, concert_id)
) STRICT;
CREATE INDEX bookings_by_event ON bookings(concert_id, created_at DESC);

-- The composite references prevent assigning a seat at one concert to a
-- reservation for a different concert with the same row and seat number.
CREATE TABLE seats (
  concert_id TEXT NOT NULL REFERENCES concerts(id),
  id TEXT NOT NULL,
  row TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  category TEXT NOT NULL CHECK (category IN ('VIP','Premium','Gold','Silver')),
  price INTEGER NOT NULL CHECK (price > 0),
  hold_id TEXT,
  booking_id TEXT,
  PRIMARY KEY (concert_id, id),
  UNIQUE (concert_id, row, number),
  CHECK (hold_id IS NULL OR booking_id IS NULL),
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  FOREIGN KEY (booking_id, concert_id) REFERENCES bookings(id, concert_id)
) STRICT;
CREATE INDEX held_seats ON seats(hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX booked_seats ON seats(booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE hold_seats (
  hold_id TEXT NOT NULL,
  concert_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  PRIMARY KEY (hold_id, seat_id),
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  FOREIGN KEY (concert_id, seat_id) REFERENCES seats(concert_id, id)
) STRICT;

CREATE TABLE booking_seats (
  booking_id TEXT NOT NULL,
  concert_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  ticket_code TEXT UNIQUE NOT NULL,
  released_at INTEGER,
  PRIMARY KEY (booking_id, seat_id),
  FOREIGN KEY (booking_id, concert_id) REFERENCES bookings(id, concert_id),
  FOREIGN KEY (concert_id, seat_id) REFERENCES seats(concert_id, id)
) STRICT;
-- A cancelled ticket remains in history. Only its original concert seat may be resold.
CREATE UNIQUE INDEX one_active_ticket ON booking_seats(concert_id, seat_id) WHERE released_at IS NULL;

-- Charging a booking and issuing its tickets commit or roll back together.
CREATE TABLE payments (
  idempotency_key TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id) DEFERRABLE INITIALLY DEFERRED,
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('upi','card','netbanking','razorpay')),
  created_at INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT 'simulation' CHECK (provider IN ('simulation','razorpay')),
  reference TEXT UNIQUE
) STRICT;
