-- Gateway operations are separate from settled payments. A captured payment
-- without a deliverable booking must still have a durable recovery record.
CREATE TABLE IF NOT EXISTS payment_orders (
  hold_id TEXT PRIMARY KEY REFERENCES holds(id),
  order_id TEXT UNIQUE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL CHECK (status IN ('creating','created','pending','failed','paid','refund_requested')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS pending_orders ON payment_orders(updated_at)
  WHERE status IN ('created','pending','failed');

CREATE TABLE IF NOT EXISTS payment_events (
  order_id TEXT NOT NULL REFERENCES payment_orders(order_id),
  payment_id TEXT NOT NULL,
  status TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, payment_id, status)
) STRICT;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  booking_id TEXT UNIQUE REFERENCES bookings(id),
  payment_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL CHECK (provider IN ('simulation','razorpay')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL CHECK (reason IN ('customer','admin','concert','allocation_failed')),
  status TEXT NOT NULL CHECK (status IN ('requested','processing','successful','failed')),
  reference TEXT UNIQUE,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS open_refunds ON refunds(updated_at) WHERE status IN ('requested','processing');
CREATE TABLE IF NOT EXISTS refund_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id TEXT NOT NULL REFERENCES refunds(id),
  status TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  reference TEXT,
  error TEXT
) STRICT;
CREATE TRIGGER refund_insert AFTER INSERT ON refunds
BEGIN
  INSERT INTO refund_events(refund_id,status,recorded_at,reference,error)
    VALUES(NEW.id,NEW.status,NEW.updated_at,NEW.reference,NEW.error);
END;
CREATE TRIGGER refund_transition AFTER UPDATE OF status ON refunds
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO refund_events(refund_id,status,recorded_at,reference,error)
    VALUES(NEW.id,NEW.status,NEW.updated_at,NEW.reference,NEW.error);
END;

CREATE TABLE IF NOT EXISTS checkins (
  booking_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  validator_id INTEGER NOT NULL REFERENCES users(id),
  checked_in_at INTEGER NOT NULL,
  PRIMARY KEY (booking_id,seat_id),
  FOREIGN KEY (booking_id,seat_id) REFERENCES booking_seats(booking_id,seat_id)
) STRICT;
CREATE INDEX IF NOT EXISTS checkins_by_time ON checkins(checked_in_at DESC);
