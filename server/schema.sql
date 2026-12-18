CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS concerts (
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
  featured INTEGER NOT NULL CHECK (featured IN (0, 1))
) STRICT;

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  concert_id TEXT NOT NULL REFERENCES concerts(id),
  status TEXT NOT NULL CHECK (status IN ('active', 'cancelled', 'expired', 'confirmed')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  UNIQUE (id, concert_id)
) STRICT;
CREATE INDEX IF NOT EXISTS active_expiry ON holds(expires_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS user_holds ON holds(user_id);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  hold_id TEXT NOT NULL UNIQUE,
  concert_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  UNIQUE (id, concert_id)
) STRICT;

-- A seat has one current owner. The composite keys keep all references within
-- the same concert even when two venues both have a seat called A1.
CREATE TABLE IF NOT EXISTS seats (
  concert_id TEXT NOT NULL REFERENCES concerts(id),
  id TEXT NOT NULL,
  row TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  category TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  hold_id TEXT,
  booking_id TEXT,
  PRIMARY KEY (concert_id, id),
  UNIQUE (concert_id, row, number),
  CHECK (hold_id IS NULL OR booking_id IS NULL),
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  FOREIGN KEY (booking_id, concert_id) REFERENCES bookings(id, concert_id)
) STRICT;
CREATE INDEX IF NOT EXISTS held_seats ON seats(hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS booked_seats ON seats(booking_id) WHERE booking_id IS NOT NULL;

-- Preserve the original quote and seat assignments after release or confirmation.
CREATE TABLE IF NOT EXISTS hold_seats (
  hold_id TEXT NOT NULL,
  concert_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  PRIMARY KEY (hold_id, seat_id),
  FOREIGN KEY (hold_id, concert_id) REFERENCES holds(id, concert_id),
  FOREIGN KEY (concert_id, seat_id) REFERENCES seats(concert_id, id)
) STRICT;

CREATE TABLE IF NOT EXISTS booking_seats (
  booking_id TEXT NOT NULL,
  concert_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  PRIMARY KEY (booking_id, seat_id),
  UNIQUE (concert_id, seat_id),
  FOREIGN KEY (booking_id, concert_id) REFERENCES bookings(id, concert_id),
  FOREIGN KEY (concert_id, seat_id) REFERENCES seats(concert_id, id)
) STRICT;

-- Only successful simulations are persisted. A payment cannot commit unless
-- its unique booking has been created in the same transaction.
CREATE TABLE IF NOT EXISTS payments (
  idempotency_key TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL UNIQUE REFERENCES bookings(id) DEFERRABLE INITIALLY DEFERRED,
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('upi', 'card', 'netbanking')),
  created_at INTEGER NOT NULL
) STRICT;
