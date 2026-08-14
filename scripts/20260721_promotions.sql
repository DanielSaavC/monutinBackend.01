BEGIN;

DO $$ BEGIN
  CREATE TYPE promotions_type_enum AS ENUM
    ('free_delivery', 'discount', 'popular_combo', 'daily_deal');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promotions_status_enum AS ENUM
    ('draft', 'scheduled', 'active', 'paused', 'expired', 'ended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promotions_scope_enum AS ENUM
    ('order', 'product', 'category', 'combo');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promotions_discountmethod_enum AS ENUM
    ('percentage', 'fixed', 'fixed_price');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promotion_products_role_enum AS ENUM
    ('eligible', 'combo_item');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE promotion_usages_status_enum AS ENUM
    ('reserved', 'redeemed', 'released', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "businessId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type promotions_type_enum NOT NULL,
  status promotions_status_enum NOT NULL DEFAULT 'draft',
  scope promotions_scope_enum NOT NULL,
  "discountMethod" promotions_discountmethod_enum NULL,
  name varchar(180) NOT NULL,
  description text NOT NULL DEFAULT '',
  terms text NOT NULL DEFAULT '',
  "imageUrl" text NULL,
  "originalPrice" double precision NULL,
  "promotionalPrice" double precision NULL,
  "discountPercent" double precision NULL,
  "discountAmount" double precision NULL,
  "minPurchase" double precision NOT NULL DEFAULT 0,
  "maxDiscount" double precision NULL,
  stock integer NULL,
  "useLimit" integer NULL,
  "perCustomerLimit" integer NULL,
  "deliveryRadiusKm" double precision NULL,
  "deliveryZones" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "daysOfWeek" jsonb NOT NULL DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
  "dailyStartTime" time NULL,
  "dailyEndTime" time NULL,
  "startsAt" timestamptz NOT NULL,
  "endsAt" timestamptz NOT NULL,
  "isStackable" boolean NOT NULL DEFAULT false,
  "allowWithFreeDelivery" boolean NOT NULL DEFAULT false,
  "autoApply" boolean NOT NULL DEFAULT true,
  "isFeatured" boolean NOT NULL DEFAULT false,
  "popularityScore" double precision NOT NULL DEFAULT 0,
  "popularitySource" varchar NOT NULL DEFAULT 'created',
  "createdByUserId" varchar NULL,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_promotions_dates CHECK ("endsAt" > "startsAt"),
  CONSTRAINT ck_promotions_prices CHECK (
    ("originalPrice" IS NULL OR "originalPrice" >= 0) AND
    ("promotionalPrice" IS NULL OR "promotionalPrice" >= 0) AND
    ("discountAmount" IS NULL OR "discountAmount" > 0) AND
    ("discountPercent" IS NULL OR
      ("discountPercent" > 0 AND "discountPercent" <= 100)) AND
    "minPurchase" >= 0 AND
    ("maxDiscount" IS NULL OR "maxDiscount" > 0)
  ),
  CONSTRAINT ck_promotions_limits CHECK (
    (stock IS NULL OR stock >= 0) AND
    ("useLimit" IS NULL OR "useLimit" > 0) AND
    ("perCustomerLimit" IS NULL OR "perCustomerLimit" > 0) AND
    ("useLimit" IS NULL OR "perCustomerLimit" IS NULL OR
      "perCustomerLimit" <= "useLimit")
  ),
  CONSTRAINT ck_promotions_daily_times CHECK (
    ("dailyStartTime" IS NULL AND "dailyEndTime" IS NULL) OR
    ("dailyStartTime" IS NOT NULL AND "dailyEndTime" IS NOT NULL)
  ),
  CONSTRAINT ck_promotions_popularity_source CHECK
    ("popularitySource" IN ('created', 'featured', 'metrics'))
);

CREATE TABLE IF NOT EXISTS promotion_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "promotionId" uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  "productId" uuid NOT NULL,
  quantity double precision NOT NULL DEFAULT 1 CHECK (quantity > 0),
  role promotion_products_role_enum NOT NULL DEFAULT 'eligible',
  "unitPriceSnapshot" double precision NOT NULL CHECK ("unitPriceSnapshot" >= 0),
  "productNameSnapshot" varchar(180) NOT NULL DEFAULT '',
  "imageUrlSnapshot" text NULL,
  CONSTRAINT ux_promotion_product_role UNIQUE ("promotionId", "productId", role)
);

ALTER TABLE promotions
  ADD COLUMN IF NOT EXISTS terms text NOT NULL DEFAULT '';
ALTER TABLE promotion_products
  ADD COLUMN IF NOT EXISTS "productNameSnapshot" varchar(180) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "imageUrlSnapshot" text NULL;

CREATE TABLE IF NOT EXISTS promotion_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "promotionId" uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  "branchId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  CONSTRAINT ux_promotion_branch UNIQUE ("promotionId", "branchId")
);

CREATE TABLE IF NOT EXISTS promotion_conditions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "promotionId" uuid NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
  "conditionKey" varchar(80) NOT NULL,
  operator varchar(24) NOT NULL DEFAULT 'eq',
  value jsonb NOT NULL,
  CONSTRAINT ck_promotion_condition_operator CHECK
    (operator IN ('eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in'))
);

CREATE TABLE IF NOT EXISTS promotion_usages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "promotionId" uuid NOT NULL REFERENCES promotions(id) ON DELETE RESTRICT,
  "orderId" varchar NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  "userId" varchar NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  "productDiscount" double precision NOT NULL DEFAULT 0 CHECK ("productDiscount" >= 0),
  "deliveryDiscount" double precision NOT NULL DEFAULT 0 CHECK ("deliveryDiscount" >= 0),
  "orderSubtotal" double precision NOT NULL DEFAULT 0 CHECK ("orderSubtotal" >= 0),
  status promotion_usages_status_enum NOT NULL DEFAULT 'reserved',
  "redeemedAt" timestamptz NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ux_promotion_usage_order UNIQUE ("promotionId", "orderId")
);

CREATE INDEX IF NOT EXISTS ix_promotions_business_status_window
  ON promotions ("businessId", status, "startsAt", "endsAt");
CREATE INDEX IF NOT EXISTS ix_promotions_type_status_window
  ON promotions (type, status, "startsAt", "endsAt");
CREATE INDEX IF NOT EXISTS ix_promotions_active_public
  ON promotions (type, "endsAt", "businessId")
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS ix_promotions_expiry
  ON promotions (status, "endsAt");
CREATE INDEX IF NOT EXISTS ix_promotion_products_product
  ON promotion_products ("productId", "promotionId");
CREATE INDEX IF NOT EXISTS ix_promotion_branches_branch
  ON promotion_branches ("branchId", "promotionId");
CREATE INDEX IF NOT EXISTS ix_promotion_conditions_key
  ON promotion_conditions ("promotionId", "conditionKey");
CREATE INDEX IF NOT EXISTS ix_promotion_usages_status_created
  ON promotion_usages ("promotionId", status, "createdAt");
CREATE INDEX IF NOT EXISTS ix_promotion_usages_customer
  ON promotion_usages ("promotionId", "userId", status);
CREATE INDEX IF NOT EXISTS ix_promotion_usages_order_status
  ON promotion_usages ("orderId", status);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS "requestedPromotions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "appliedPromotionIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "promotionSnapshot" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "promotionReason" text NULL,
  ADD COLUMN IF NOT EXISTS "deliveryFeeOriginal" double precision NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "deliveryDiscount" double precision NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "promotionValidatedAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "deliveryZone" varchar NULL;

CREATE INDEX IF NOT EXISTS ix_orders_applied_promotions
  ON orders USING gin ("appliedPromotionIds");
CREATE INDEX IF NOT EXISTS ix_orders_promotion_validated
  ON orders ("promotionValidatedAt")
  WHERE jsonb_array_length("appliedPromotionIds") > 0;

COMMIT;
