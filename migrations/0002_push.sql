-- Web Push to Studio installed on the creator's phone (#50).
-- One row per device that turned notifications on (the browser's push subscription).
CREATE TABLE push_subscriptions (
  endpoint TEXT NOT NULL PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_ok_at TEXT,
  last_error TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);

-- Every ping a writer asked for, stored once by its id. status: pending (held for quiet hours or grouping),
-- sent (went out in notification_id), no_device (nothing was subscribed when it was due).
CREATE TABLE push_pings (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  due_at TEXT,
  urgent INTEGER NOT NULL DEFAULT 0,
  writer TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL,
  notification_id TEXT,
  sent_at TEXT
);
CREATE INDEX push_pings_status ON push_pings (status, created_at);

-- Each notification that went out: one ping, or several grouped. A tap opens /?ping=<id>, which shows these pings.
CREATE TABLE push_notifications (
  id TEXT NOT NULL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  pings TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL,
  delivered INTEGER NOT NULL,
  opened_at TEXT
);
CREATE INDEX push_notifications_sent ON push_notifications (sent_at);
