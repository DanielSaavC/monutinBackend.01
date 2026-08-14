BEGIN;

ALTER TABLE IF EXISTS users
  ADD COLUMN IF NOT EXISTS "zoneId" character varying;

COMMIT;
