-- The owner's address gets mail only after it is confirmed; activity and the creator's address for caps.
ALTER TABLE instances ADD COLUMN owner_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE instances ADD COLUMN verify_hash TEXT;
ALTER TABLE instances ADD COLUMN active TEXT;
ALTER TABLE instances ADD COLUMN creator TEXT;   -- sha256 of the address that made it, for the per day cap
UPDATE instances SET active = created WHERE active IS NULL;
CREATE INDEX instances_by_creator ON instances (creator, created);
CREATE INDEX instances_by_active ON instances (active);
CREATE INDEX records_by_status ON records (status, updated);

-- Nothing written under the old rules is ever sent: once sending is turned on, only new mail goes out.
DELETE FROM outbox WHERE status = 'pending';
