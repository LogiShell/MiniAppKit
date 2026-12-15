-- An instance of an app the kit no longer serves is disabled: no writes, no mail.
ALTER TABLE instances ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
-- Notify mail is built when it is sent, from the app's current schema; the outbox keeps only the facts.
ALTER TABLE outbox ADD COLUMN payload TEXT;
-- sha256 of the address, for caps per recipient across every instance.
ALTER TABLE outbox ADD COLUMN to_hash TEXT;
CREATE INDEX outbox_by_address ON outbox (to_hash, who, created);
-- Rows written before this have no payload and would be sent with words made from a stored schema: none are kept.
DELETE FROM outbox WHERE status = 'pending' AND who != 'confirm';
