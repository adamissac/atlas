-- Binds a database to exactly one Atlas installation folder (.atlas/install.json), and records a value encrypted
-- with that installation's key, so a second installation or the wrong ATLAS_ENCRYPTION_KEY is refused at start.
alter table installation add column if not exists bound_at timestamptz;
alter table installation add column if not exists key_check text;
