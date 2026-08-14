BEGIN;

ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS timezone varchar(80) NOT NULL DEFAULT 'America/La_Paz';

-- Keep the original business_schedules table and evolve it in place so
-- existing weekly rows and their ids remain valid.
ALTER TABLE business_schedules
  ADD COLUMN IF NOT EXISTS "branchId" uuid NULL,
  ADD COLUMN IF NOT EXISTS "isOpen" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "is24Hours" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS timezone varchar(80) NOT NULL DEFAULT 'America/La_Paz',
  ADD COLUMN IF NOT EXISTS "specialDate" date NULL,
  ADD COLUMN IF NOT EXISTS "closedOverride" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS "updatedAt" timestamptz NOT NULL DEFAULT NOW();

ALTER TABLE business_schedules ALTER COLUMN "dayOfWeek" DROP NOT NULL;
ALTER TABLE business_schedules ALTER COLUMN "openTime" DROP NOT NULL;
ALTER TABLE business_schedules ALTER COLUMN "closeTime" DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE business_schedules
    ADD CONSTRAINT fk_business_schedules_branch
    FOREIGN KEY ("branchId") REFERENCES businesses(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS ix_business_schedules_weekly
  ON business_schedules ("businessId", "branchId", "dayOfWeek")
  WHERE "specialDate" IS NULL;
CREATE INDEX IF NOT EXISTS ix_business_schedules_special
  ON business_schedules ("businessId", "branchId", "specialDate")
  WHERE "specialDate" IS NOT NULL;

DO $$ BEGIN
  CREATE TYPE business_stories_status_enum AS ENUM
    ('draft', 'scheduled', 'active', 'expired', 'ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS business_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "businessId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  "branchId" uuid NULL REFERENCES businesses(id) ON DELETE CASCADE,
  "productId" uuid NULL REFERENCES products(id) ON DELETE SET NULL,
  "imageUrl" text NOT NULL,
  title varchar(180) NOT NULL DEFAULT '',
  caption text NOT NULL DEFAULT '',
  status business_stories_status_enum NOT NULL DEFAULT 'draft',
  "publishedAt" timestamptz NULL,
  "scheduledAt" timestamptz NULL,
  "expiresAt" timestamptz NULL,
  "businessScheduleReference" jsonb NULL,
  "createdByUserId" varchar NULL,
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt" timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT ck_business_story_public_times CHECK (
    status NOT IN ('active', 'scheduled') OR "expiresAt" IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS ix_business_stories_public
  ON business_stories (status, "publishedAt" DESC, "expiresAt")
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_business_stories_business_status
  ON business_stories ("businessId", status, "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS ix_business_stories_branch_status
  ON business_stories ("branchId", status, "expiresAt")
  WHERE "branchId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_business_stories_scheduled
  ON business_stories ("scheduledAt")
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS ix_business_stories_product
  ON business_stories ("productId")
  WHERE "productId" IS NOT NULL;

COMMIT;
