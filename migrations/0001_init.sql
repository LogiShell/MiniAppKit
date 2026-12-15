-- One database for every instance of every app.

CREATE TABLE instances (
  id          TEXT PRIMARY KEY,
  app         TEXT NOT NULL,
  key_hash    TEXT NOT NULL,          -- sha256 of the owner key; the key itself stays in the owner's shell
  schema      TEXT NOT NULL,          -- the validated service block, as JSON
  owner_email TEXT,
  tz          TEXT,                   -- the owner's zone, for times in the owner's emails
  created     TEXT NOT NULL
);

CREATE TABLE records (
  id           TEXT PRIMARY KEY,
  instance     TEXT NOT NULL,
  collection   TEXT NOT NULL,
  data         TEXT NOT NULL,         -- JSON
  ukey         TEXT,                  -- the unique fields together, or NULL
  status       TEXT NOT NULL DEFAULT 'live',
  created      TEXT NOT NULL,
  updated      TEXT,
  cancel_hash  TEXT,                  -- sha256 of the guest's cancel token
  cancelled_by TEXT,
  lang         TEXT,
  tz           TEXT
);

-- Two live records can never share a unique key; a cancelled one gives its key back.
CREATE UNIQUE INDEX records_unique_live ON records (instance, collection, ukey)
  WHERE status != 'cancelled' AND ukey IS NOT NULL;
CREATE INDEX records_by_collection ON records (instance, collection, created);

CREATE TABLE outbox (
  id         TEXT PRIMARY KEY,
  instance   TEXT NOT NULL,
  record     TEXT,
  who        TEXT NOT NULL,           -- owner or guest
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  text       TEXT NOT NULL,
  html       TEXT NOT NULL,
  status     TEXT NOT NULL,           -- pending, sent, gave_up
  tries      INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created    TEXT NOT NULL,
  updated    TEXT NOT NULL
);
CREATE INDEX outbox_by_instance ON outbox (instance, created);
