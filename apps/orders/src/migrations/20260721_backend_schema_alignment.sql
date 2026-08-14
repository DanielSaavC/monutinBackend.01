-- Aligns the deployed PostgreSQL schema with the current HAMUI entities used
-- by Orders, Business and Gateway. Safe to re-run; it never drops data.
BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Order promotion fields. Add nullable first, backfill existing rows, then
-- apply the entity defaults and NOT NULL constraints.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS discount double precision,
  ADD COLUMN IF NOT EXISTS "requestedPromotions" jsonb,
  ADD COLUMN IF NOT EXISTS "appliedPromotionIds" jsonb,
  ADD COLUMN IF NOT EXISTS "promotionSnapshot" jsonb,
  ADD COLUMN IF NOT EXISTS "promotionReason" text,
  ADD COLUMN IF NOT EXISTS "deliveryFeeOriginal" double precision,
  ADD COLUMN IF NOT EXISTS "deliveryDiscount" double precision,
  ADD COLUMN IF NOT EXISTS "promotionValidatedAt" timestamptz,
  ADD COLUMN IF NOT EXISTS "frozenAt" timestamp without time zone,
  ADD COLUMN IF NOT EXISTS "deliveryZone" varchar;

UPDATE orders
SET
  discount = COALESCE(discount, 0),
  "requestedPromotions" = COALESCE("requestedPromotions", '[]'::jsonb),
  "appliedPromotionIds" = COALESCE("appliedPromotionIds", '[]'::jsonb),
  "promotionSnapshot" = COALESCE("promotionSnapshot", '[]'::jsonb),
  "deliveryFeeOriginal" = COALESCE("deliveryFeeOriginal", 0),
  "deliveryDiscount" = COALESCE("deliveryDiscount", 0)
WHERE discount IS NULL
   OR "requestedPromotions" IS NULL
   OR "appliedPromotionIds" IS NULL
   OR "promotionSnapshot" IS NULL
   OR "deliveryFeeOriginal" IS NULL
   OR "deliveryDiscount" IS NULL;

ALTER TABLE orders
  ALTER COLUMN discount SET DEFAULT 0,
  ALTER COLUMN discount SET NOT NULL,
  ALTER COLUMN "requestedPromotions" SET DEFAULT '[]'::jsonb,
  ALTER COLUMN "requestedPromotions" SET NOT NULL,
  ALTER COLUMN "appliedPromotionIds" SET DEFAULT '[]'::jsonb,
  ALTER COLUMN "appliedPromotionIds" SET NOT NULL,
  ALTER COLUMN "promotionSnapshot" SET DEFAULT '[]'::jsonb,
  ALTER COLUMN "promotionSnapshot" SET NOT NULL,
  ALTER COLUMN "deliveryFeeOriginal" SET DEFAULT 0,
  ALTER COLUMN "deliveryFeeOriginal" SET NOT NULL,
  ALTER COLUMN "deliveryDiscount" SET DEFAULT 0,
  ALTER COLUMN "deliveryDiscount" SET NOT NULL;

CREATE INDEX IF NOT EXISTS ix_orders_applied_promotions
  ON orders USING gin ("appliedPromotionIds");
CREATE INDEX IF NOT EXISTS ix_orders_promotion_validated
  ON orders ("promotionValidatedAt")
  WHERE jsonb_array_length("appliedPromotionIds") > 0;

-- Business and schedule fields.
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS timezone varchar(80);
UPDATE businesses
SET timezone = 'America/La_Paz'
WHERE timezone IS NULL OR BTRIM(timezone) = '';
ALTER TABLE businesses
  ALTER COLUMN timezone SET DEFAULT 'America/La_Paz',
  ALTER COLUMN timezone SET NOT NULL;

ALTER TABLE business_schedules
  ADD COLUMN IF NOT EXISTS "branchId" uuid,
  ADD COLUMN IF NOT EXISTS "isOpen" boolean,
  ADD COLUMN IF NOT EXISTS "is24Hours" boolean,
  ADD COLUMN IF NOT EXISTS timezone varchar(80),
  ADD COLUMN IF NOT EXISTS "specialDate" date,
  ADD COLUMN IF NOT EXISTS "closedOverride" boolean,
  ADD COLUMN IF NOT EXISTS "createdAt" timestamp without time zone,
  ADD COLUMN IF NOT EXISTS "updatedAt" timestamp without time zone;

UPDATE business_schedules
SET
  "isOpen" = COALESCE("isOpen", true),
  "is24Hours" = COALESCE("is24Hours", false),
  timezone = COALESCE(NULLIF(BTRIM(timezone), ''), 'America/La_Paz'),
  "closedOverride" = COALESCE("closedOverride", false),
  "createdAt" = COALESCE("createdAt", NOW()),
  "updatedAt" = COALESCE("updatedAt", NOW())
WHERE "isOpen" IS NULL
   OR "is24Hours" IS NULL
   OR timezone IS NULL
   OR BTRIM(timezone) = ''
   OR "closedOverride" IS NULL
   OR "createdAt" IS NULL
   OR "updatedAt" IS NULL;

DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'business_schedules'
      AND column_name = 'openTime'
      AND data_type <> 'time without time zone'
  ) THEN
    ALTER TABLE business_schedules
      ALTER COLUMN "openTime" TYPE time without time zone
      USING NULLIF(BTRIM("openTime"::text), '')::time;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'business_schedules'
      AND column_name = 'closeTime'
      AND data_type <> 'time without time zone'
  ) THEN
    ALTER TABLE business_schedules
      ALTER COLUMN "closeTime" TYPE time without time zone
      USING NULLIF(BTRIM("closeTime"::text), '')::time;
  END IF;
END;
$migration$;

ALTER TABLE business_schedules
  ALTER COLUMN "businessId" SET NOT NULL,
  ALTER COLUMN "dayOfWeek" DROP NOT NULL,
  ALTER COLUMN "openTime" DROP NOT NULL,
  ALTER COLUMN "closeTime" DROP NOT NULL,
  ALTER COLUMN "isOpen" SET DEFAULT true,
  ALTER COLUMN "isOpen" SET NOT NULL,
  ALTER COLUMN "is24Hours" SET DEFAULT false,
  ALTER COLUMN "is24Hours" SET NOT NULL,
  ALTER COLUMN timezone SET DEFAULT 'America/La_Paz',
  ALTER COLUMN timezone SET NOT NULL,
  ALTER COLUMN "closedOverride" SET DEFAULT false,
  ALTER COLUMN "closedOverride" SET NOT NULL,
  ALTER COLUMN "createdAt" SET DEFAULT NOW(),
  ALTER COLUMN "createdAt" SET NOT NULL,
  ALTER COLUMN "updatedAt" SET DEFAULT NOW(),
  ALTER COLUMN "updatedAt" SET NOT NULL;

-- Ensure the entity FK has ON DELETE CASCADE without touching any rows.
DO $migration$
DECLARE
  v_constraint text;
BEGIN
  SELECT c.conname
  INTO v_constraint
  FROM pg_constraint c
  WHERE c.conrelid = 'business_schedules'::regclass
    AND c.contype = 'f'
    AND pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY ("businessId")%'
    AND c.confdeltype <> 'c'
  LIMIT 1;

  IF v_constraint IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE business_schedules DROP CONSTRAINT %I',
      v_constraint
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'business_schedules'::regclass
      AND c.contype = 'f'
      AND pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY ("businessId")%'
  ) THEN
    ALTER TABLE business_schedules
      ADD CONSTRAINT fk_business_schedules_business
      FOREIGN KEY ("businessId") REFERENCES businesses(id) ON DELETE CASCADE;
  END IF;
END;
$migration$;

CREATE INDEX IF NOT EXISTS ix_business_schedules_business_branch_special
  ON business_schedules ("businessId", "branchId", "specialDate");
CREATE INDEX IF NOT EXISTS ix_business_schedules_business_branch_day
  ON business_schedules ("businessId", "branchId", "dayOfWeek");

-- Enums used by promotion and story entities.
DO $migration$ BEGIN
  CREATE TYPE promotions_type_enum AS ENUM
    ('free_delivery', 'discount', 'popular_combo', 'daily_deal');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE promotions_status_enum AS ENUM
    ('draft', 'scheduled', 'active', 'paused', 'expired', 'ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE promotions_scope_enum AS ENUM
    ('order', 'product', 'category', 'combo');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE promotions_discountmethod_enum AS ENUM
    ('percentage', 'fixed', 'fixed_price');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE promotion_products_role_enum AS ENUM
    ('eligible', 'combo_item');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE promotion_usages_status_enum AS ENUM
    ('reserved', 'redeemed', 'released', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;
DO $migration$ BEGIN
  CREATE TYPE business_stories_status_enum AS ENUM
    ('draft', 'scheduled', 'active', 'expired', 'ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $migration$;

-- Persistent notifications and device registrations.
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "eventId" varchar(200) NOT NULL,
  "recipientKey" varchar(220) NOT NULL,
  "recipientUserId" varchar(128),
  "businessId" varchar(128),
  "recipientRole" varchar(40),
  "appType" varchar(24) NOT NULL,
  type varchar(100) NOT NULL,
  title varchar(180) NOT NULL,
  body text NOT NULL,
  "resourceType" varchar(60),
  "resourceId" varchar(128),
  route text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  "playSound" boolean NOT NULL DEFAULT true,
  sound varchar(32),
  "readAt" timestamptz,
  "realtimeEmittedAt" timestamptz,
  "pushAttemptedAt" timestamptz,
  "pushDispatchedAt" timestamptz,
  "pushAttempts" integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_notifications_event_recipient
  ON notifications ("eventId", "recipientKey");
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_created
  ON notifications ("recipientKey", "createdAt");
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_user
  ON notifications ("recipientUserId");
CREATE INDEX IF NOT EXISTS ix_notifications_business
  ON notifications ("businessId");
CREATE INDEX IF NOT EXISTS ix_notifications_event
  ON notifications ("eventId");
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_unread
  ON notifications ("recipientKey", "createdAt" DESC)
  WHERE "readAt" IS NULL;
CREATE INDEX IF NOT EXISTS ix_notifications_push_pending
  ON notifications ("pushAttemptedAt", "createdAt")
  WHERE "pushDispatchedAt" IS NULL;

CREATE TABLE IF NOT EXISTS notification_devices (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "tokenHash" char(64) NOT NULL,
  token varchar(4096) NOT NULL,
  "userId" varchar(128) NOT NULL,
  "appType" varchar(24) NOT NULL,
  platform varchar(16) NOT NULL,
  "recipientKeys" varchar[] NOT NULL,
  active boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "updatedAt" timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_devices_token_hash
  ON notification_devices ("tokenHash");
CREATE INDEX IF NOT EXISTS ix_notification_devices_user_app
  ON notification_devices ("userId", "appType");
CREATE INDEX IF NOT EXISTS ix_notification_devices_recipient_keys
  ON notification_devices USING gin ("recipientKeys")
  WHERE active = true;

-- Promotion entities.
CREATE TABLE IF NOT EXISTS promotions (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "businessId" uuid NOT NULL,
  type promotions_type_enum NOT NULL,
  status promotions_status_enum NOT NULL DEFAULT 'draft',
  scope promotions_scope_enum NOT NULL,
  "discountMethod" promotions_discountmethod_enum,
  name varchar(180) NOT NULL,
  description text NOT NULL DEFAULT '',
  terms text NOT NULL DEFAULT '',
  "imageUrl" text,
  "originalPrice" double precision,
  "promotionalPrice" double precision,
  "discountPercent" double precision,
  "discountAmount" double precision,
  "minPurchase" double precision NOT NULL DEFAULT 0,
  "maxDiscount" double precision,
  stock integer,
  "useLimit" integer,
  "perCustomerLimit" integer,
  "deliveryRadiusKm" double precision,
  "deliveryZones" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "daysOfWeek" jsonb NOT NULL DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
  "dailyStartTime" time without time zone,
  "dailyEndTime" time without time zone,
  "startsAt" timestamptz NOT NULL,
  "endsAt" timestamptz NOT NULL,
  "isStackable" boolean NOT NULL DEFAULT false,
  "allowWithFreeDelivery" boolean NOT NULL DEFAULT false,
  "autoApply" boolean NOT NULL DEFAULT true,
  "isFeatured" boolean NOT NULL DEFAULT false,
  "popularityScore" double precision NOT NULL DEFAULT 0,
  "popularitySource" varchar NOT NULL DEFAULT 'created',
  "createdByUserId" varchar,
  version integer NOT NULL,
  "createdAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  "updatedAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_promotions_business
    FOREIGN KEY ("businessId") REFERENCES businesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS promotion_products (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "promotionId" uuid NOT NULL,
  "productId" uuid NOT NULL,
  quantity double precision NOT NULL DEFAULT 1,
  role promotion_products_role_enum NOT NULL DEFAULT 'eligible',
  "unitPriceSnapshot" double precision NOT NULL,
  "productNameSnapshot" varchar(180) NOT NULL,
  "imageUrlSnapshot" text,
  CONSTRAINT fk_promotion_products_promotion
    FOREIGN KEY ("promotionId") REFERENCES promotions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS promotion_branches (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "promotionId" uuid NOT NULL,
  "branchId" uuid NOT NULL,
  CONSTRAINT fk_promotion_branches_promotion
    FOREIGN KEY ("promotionId") REFERENCES promotions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS promotion_conditions (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "promotionId" uuid NOT NULL,
  "conditionKey" varchar(80) NOT NULL,
  operator varchar(24) NOT NULL DEFAULT 'eq',
  value jsonb NOT NULL,
  CONSTRAINT fk_promotion_conditions_promotion
    FOREIGN KEY ("promotionId") REFERENCES promotions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS promotion_usages (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "promotionId" uuid NOT NULL,
  "orderId" varchar NOT NULL,
  "userId" varchar NOT NULL,
  quantity integer NOT NULL DEFAULT 1,
  "productDiscount" double precision NOT NULL DEFAULT 0,
  "deliveryDiscount" double precision NOT NULL DEFAULT 0,
  "orderSubtotal" double precision NOT NULL DEFAULT 0,
  status promotion_usages_status_enum NOT NULL DEFAULT 'reserved',
  "redeemedAt" timestamptz,
  "createdAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  "updatedAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_promotion_usages_promotion
    FOREIGN KEY ("promotionId") REFERENCES promotions(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS ix_promotions_business_status_window
  ON promotions ("businessId", status, "startsAt", "endsAt");
CREATE INDEX IF NOT EXISTS ix_promotions_type_status_window
  ON promotions (type, status, "startsAt", "endsAt");
CREATE INDEX IF NOT EXISTS ix_promotions_status_ends
  ON promotions (status, "endsAt");
CREATE UNIQUE INDEX IF NOT EXISTS ux_promotion_product_role
  ON promotion_products ("promotionId", "productId", role);
CREATE INDEX IF NOT EXISTS ix_promotion_products_product
  ON promotion_products ("productId", "promotionId");
CREATE UNIQUE INDEX IF NOT EXISTS ux_promotion_branch
  ON promotion_branches ("promotionId", "branchId");
CREATE INDEX IF NOT EXISTS ix_promotion_branches_branch
  ON promotion_branches ("branchId", "promotionId");
CREATE INDEX IF NOT EXISTS ix_promotion_conditions_key
  ON promotion_conditions ("promotionId", "conditionKey");
CREATE UNIQUE INDEX IF NOT EXISTS ux_promotion_usage_order
  ON promotion_usages ("promotionId", "orderId");
CREATE INDEX IF NOT EXISTS ix_promotion_usages_status_created
  ON promotion_usages ("promotionId", status, "createdAt");
CREATE INDEX IF NOT EXISTS ix_promotion_usages_customer
  ON promotion_usages ("promotionId", "userId", status);
CREATE INDEX IF NOT EXISTS ix_promotion_usages_order_status
  ON promotion_usages ("orderId", status);

-- Business story entity.
CREATE TABLE IF NOT EXISTS business_stories (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "businessId" uuid NOT NULL,
  "branchId" uuid,
  "productId" uuid,
  "imageUrl" text NOT NULL,
  title varchar(180) NOT NULL DEFAULT '',
  caption text NOT NULL DEFAULT '',
  status business_stories_status_enum NOT NULL DEFAULT 'draft',
  "publishedAt" timestamptz,
  "scheduledAt" timestamptz,
  "expiresAt" timestamptz,
  "businessScheduleReference" jsonb,
  "createdByUserId" varchar,
  "createdAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  "updatedAt" timestamp without time zone NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_business_stories_business
    FOREIGN KEY ("businessId") REFERENCES businesses(id) ON DELETE CASCADE,
  CONSTRAINT fk_business_stories_branch
    FOREIGN KEY ("branchId") REFERENCES businesses(id) ON DELETE CASCADE,
  CONSTRAINT fk_business_stories_product
    FOREIGN KEY ("productId") REFERENCES products(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS ix_business_stories_business_status_window
  ON business_stories ("businessId", status, "publishedAt", "expiresAt");
CREATE INDEX IF NOT EXISTS ix_business_stories_branch_status_expiry
  ON business_stories ("branchId", status, "expiresAt");
CREATE INDEX IF NOT EXISTS ix_business_stories_status_scheduled
  ON business_stories (status, "scheduledAt");

-- Functions directly invoked by NotificationsService and the notification
-- producer sweep worker.
CREATE OR REPLACE FUNCTION hamui_create_notification(
  p_event_id varchar,
  p_recipient_key varchar,
  p_recipient_user_id varchar,
  p_business_id varchar,
  p_recipient_role varchar,
  p_app_type varchar,
  p_type varchar,
  p_title varchar,
  p_body text,
  p_resource_type varchar,
  p_resource_id varchar,
  p_route text,
  p_payload jsonb,
  p_play_sound boolean,
  p_sound varchar
) RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_id uuid;
  v_play_sound boolean := COALESCE(p_play_sound, false);
BEGIN
  IF NULLIF(BTRIM(p_event_id), '') IS NULL
     OR NULLIF(BTRIM(p_recipient_key), '') IS NULL THEN
    RAISE EXCEPTION 'eventId and recipientKey are required';
  END IF;

  INSERT INTO notifications (
    "eventId", "recipientKey", "recipientUserId", "businessId",
    "recipientRole", "appType", type, title, body, "resourceType",
    "resourceId", route, payload, "playSound", sound
  ) VALUES (
    LEFT(BTRIM(p_event_id), 200),
    LEFT(BTRIM(p_recipient_key), 220),
    NULLIF(LEFT(BTRIM(p_recipient_user_id), 128), ''),
    NULLIF(LEFT(BTRIM(p_business_id), 128), ''),
    NULLIF(LEFT(BTRIM(p_recipient_role), 40), ''),
    LEFT(BTRIM(p_app_type), 24),
    LEFT(BTRIM(p_type), 100),
    LEFT(BTRIM(p_title), 180),
    p_body,
    NULLIF(LEFT(BTRIM(p_resource_type), 60), ''),
    NULLIF(LEFT(BTRIM(p_resource_id), 128), ''),
    p_route,
    COALESCE(p_payload, '{}'::jsonb),
    v_play_sound,
    CASE WHEN v_play_sound THEN COALESCE(NULLIF(p_sound, ''), 'hamui.wav') ELSE NULL END
  )
  ON CONFLICT ("eventId", "recipientKey") DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    PERFORM pg_notify(
      'hamui_notification_events',
      json_build_object('notificationId', v_id)::text
    );
  END IF;

  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION hamui_sweep_expiring_notifications(
  p_horizon_minutes integer DEFAULT 60,
  p_batch_size integer DEFAULT 100
) RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_horizon_minutes integer := LEAST(1440, GREATEST(5, p_horizon_minutes));
  v_batch_size integer := LEAST(500, GREATEST(1, p_batch_size));
  v_inserted integer := 0;
  v_id uuid;
  v_row record;
  v_event_id varchar(200);
BEGIN
  IF NOT pg_try_advisory_xact_lock(
    hashtext('hamui_notification_expiry_sweep')
  ) THEN
    RETURN 0;
  END IF;

  FOR v_row IN
    SELECT p.id, p."businessId", p.name, p.type::text AS type, p."endsAt"
    FROM promotions p
    JOIN businesses b ON b.id = p."businessId"
    WHERE p.status::text = 'active'
      AND p."endsAt" > NOW()
      AND p."endsAt" <= NOW() + make_interval(mins => v_horizon_minutes)
      AND b."isActive" = true
      AND b."isApproved" = true
      AND NOT EXISTS (
        SELECT 1
        FROM notifications n
        WHERE n."eventId" = LEFT(
          'promotion:' || p.id::text || ':expiring:' ||
          to_char(p."endsAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'),
          200
        )
          AND n."recipientKey" = 'business:' || p."businessId"::text
      )
    ORDER BY p."endsAt", p.id
    LIMIT v_batch_size
  LOOP
    v_event_id := LEFT(
      'promotion:' || v_row.id::text || ':expiring:' ||
      to_char(v_row."endsAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'),
      200
    );
    SELECT hamui_create_notification(
      v_event_id,
      'business:' || v_row."businessId"::text,
      NULL,
      v_row."businessId"::text,
      'business',
      'partners',
      'promotion.expiring',
      'Promocion por vencer',
      'La promocion ' || COALESCE(NULLIF(BTRIM(v_row.name), ''), 'activa') ||
        ' terminara pronto.',
      'promotion',
      v_row.id::text,
      '/business-dashboard/promotions/' || v_row.id::text || '/edit',
      jsonb_build_object(
        'promotionId', v_row.id,
        'businessId', v_row."businessId",
        'promotionType', v_row.type,
        'endsAt', v_row."endsAt"
      ),
      false,
      NULL
    ) INTO v_id;
    IF v_id IS NOT NULL THEN
      v_inserted := v_inserted + 1;
    END IF;
  END LOOP;

  IF v_inserted < v_batch_size THEN
    FOR v_row IN
      SELECT s.id, s."businessId", s."branchId", s.title, s."expiresAt"
      FROM business_stories s
      JOIN businesses b ON b.id = s."businessId"
      WHERE s.status::text = 'active'
        AND s."expiresAt" > NOW()
        AND s."expiresAt" <= NOW() + make_interval(mins => v_horizon_minutes)
        AND b."isActive" = true
        AND b."isApproved" = true
        AND NOT EXISTS (
          SELECT 1
          FROM notifications n
          WHERE n."eventId" = LEFT(
            'story:' || s.id::text || ':expiring:' ||
            to_char(s."expiresAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'),
            200
          )
            AND n."recipientKey" = 'business:' || s."businessId"::text
        )
      ORDER BY s."expiresAt", s.id
      LIMIT v_batch_size - v_inserted
    LOOP
      v_event_id := LEFT(
        'story:' || v_row.id::text || ':expiring:' ||
        to_char(v_row."expiresAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'),
        200
      );
      SELECT hamui_create_notification(
        v_event_id,
        'business:' || v_row."businessId"::text,
        NULL,
        v_row."businessId"::text,
        'business',
        'partners',
        'story.expiring',
        'Historia por expirar',
        'Una historia activa terminara pronto.',
        'story',
        v_row.id::text,
        '/business-dashboard/stories/' || v_row.id::text || '/edit',
        jsonb_build_object(
          'storyId', v_row.id,
          'businessId', v_row."businessId",
          'branchId', v_row."branchId",
          'expiresAt', v_row."expiresAt"
        ),
        false,
        NULL
      ) INTO v_id;
      IF v_id IS NOT NULL THEN
        v_inserted := v_inserted + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN v_inserted;
END;
$function$;

COMMIT;
