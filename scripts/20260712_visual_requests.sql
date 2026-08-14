-- Manual production migration for visual recognition and quotation requests.
-- Review on staging, back up the database, then run as one transaction.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  CREATE TYPE visual_analysis_status AS ENUM
    ('pending','processing','completed','low_confidence','failed','blocked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE quotation_request_status AS ENUM
    ('draft','analyzing','needs_confirmation','published','receiving_offers',
     'offer_selected','converting_to_order','converted_to_order','unmatched',
     'under_admin_review','expired','cancelled','blocked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE quotation_recipient_status AS ENUM
    ('new','viewed','responded','unavailable','reported','closed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE business_quotation_status AS ENUM
    ('draft','published','accepted','not_selected','withdrawn','expired');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE uncovered_demand_status AS ENUM
    ('new','reviewing','assigned','rejected','resolved');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS visual_recognition_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "customerId" varchar NOT NULL,
  status visual_analysis_status NOT NULL,
  provider varchar NOT NULL DEFAULT 'disabled',
  "cacheKey" varchar NULL,
  "localBarcode" jsonb NULL,
  "localTexts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "normalizedResult" jsonb NULL,
  "confirmedResult" jsonb NULL,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  "allowWebDetection" boolean NOT NULL DEFAULT false,
  "consentConfirmed" boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  "processingTimeMs" integer NULL,
  "errorCode" varchar NULL,
  "expiresAt" timestamp NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL
);

CREATE TABLE IF NOT EXISTS visual_recognition_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "analysisId" uuid NOT NULL REFERENCES visual_recognition_analyses(id)
    ON DELETE CASCADE,
  "storageKey" varchar NOT NULL,
  "thumbnailKey" varchar NOT NULL,
  sha256 varchar NOT NULL,
  "mimeType" varchar NOT NULL,
  "byteSize" integer NOT NULL,
  width integer NULL,
  height integer NULL,
  "sortOrder" integer NOT NULL DEFAULT 0,
  "isPrimary" boolean NOT NULL DEFAULT false,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("analysisId", "sortOrder")
);

CREATE TABLE IF NOT EXISTS recognition_keyword_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  text varchar NOT NULL,
  "normalizedText" varchar NOT NULL,
  language varchar NOT NULL DEFAULT 'es',
  "categoryId" varchar NULL,
  "categoryName" varchar NULL,
  "subcategoryId" varchar NULL,
  "subcategoryName" varchar NULL,
  source varchar NOT NULL DEFAULT 'any',
  weight double precision NOT NULL DEFAULT 0.4,
  "minimumConfidence" double precision NOT NULL DEFAULT 0,
  "excludedWords" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL,
  CHECK (weight BETWEEN 0 AND 1),
  CHECK ("minimumConfidence" BETWEEN 0 AND 1)
);

CREATE TABLE IF NOT EXISTS category_recognition_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alias varchar NOT NULL,
  "normalizedAlias" varchar NOT NULL,
  language varchar NOT NULL DEFAULT 'es',
  "categoryId" varchar NULL,
  "categoryName" varchar NOT NULL,
  "subcategoryId" varchar NULL,
  "subcategoryName" varchar NULL,
  weight double precision NOT NULL DEFAULT 0.35,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL,
  CHECK (weight BETWEEN 0 AND 1)
);

CREATE TABLE IF NOT EXISTS recognition_exclusion_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  text varchar NOT NULL,
  "normalizedText" varchar NOT NULL,
  source varchar NOT NULL DEFAULT 'any',
  action varchar NOT NULL DEFAULT 'review',
  "categoryId" varchar NULL,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL
);

CREATE TABLE IF NOT EXISTS dynamic_category_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "categoryId" varchar NULL,
  "subcategoryId" varchar NULL,
  "fieldKey" varchar NOT NULL,
  label varchar NOT NULL,
  "fieldType" varchar NOT NULL,
  required boolean NOT NULL DEFAULT false,
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  "maxLength" integer NULL,
  "minValue" double precision NULL,
  "maxValue" double precision NULL,
  unit varchar NULL,
  "sortOrder" integer NOT NULL DEFAULT 0,
  "helpText" text NULL,
  "allowedRegex" varchar NULL,
  visible boolean NOT NULL DEFAULT true,
  dependencies jsonb NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL
);

CREATE TABLE IF NOT EXISTS quotation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "customerId" varchar NOT NULL,
  "analysisId" varchar NULL,
  status quotation_request_status NOT NULL,
  "confirmedResult" jsonb NULL,
  barcode varchar NULL,
  "detectedTexts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "categoryId" varchar NULL,
  "categoryName" varchar NULL,
  "subcategoryId" varchar NULL,
  "subcategoryName" varchar NULL,
  title varchar NOT NULL,
  description text NOT NULL DEFAULT '',
  quantity double precision NOT NULL DEFAULT 1,
  "desiredCondition" varchar NOT NULL DEFAULT 'any',
  "initialFulfillment" varchar NOT NULL DEFAULT 'either',
  "approximateZone" varchar NOT NULL,
  "privateLatitude" double precision NULL,
  "privateLongitude" double precision NULL,
  "radiusKm" double precision NOT NULL DEFAULT 5,
  "publishedAt" timestamp NULL,
  "expiresAt" timestamp NULL,
  "acceptedOfferId" varchar NULL,
  "orderId" varchar NULL UNIQUE,
  "cancellationReason" varchar NULL,
  "recipientCount" integer NOT NULL DEFAULT 0,
  "offerCount" integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  "deletedAt" timestamp NULL,
  CHECK (quantity > 0),
  CHECK ("radiusKm" > 0)
);

CREATE TABLE IF NOT EXISTS quotation_request_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" uuid NOT NULL REFERENCES quotation_requests(id) ON DELETE CASCADE,
  "fieldKey" varchar NOT NULL,
  label varchar NOT NULL,
  value jsonb NOT NULL,
  source varchar NOT NULL DEFAULT 'manual',
  confirmed boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("requestId", "fieldKey")
);

CREATE TABLE IF NOT EXISTS quotation_request_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" uuid NOT NULL REFERENCES quotation_requests(id) ON DELETE CASCADE,
  "businessId" varchar NOT NULL,
  "matchScore" double precision NOT NULL,
  "matchReasons" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "approximateDistanceKm" double precision NULL,
  status quotation_recipient_status NOT NULL DEFAULT 'new',
  "deliveredAt" timestamp NOT NULL,
  "readAt" timestamp NULL,
  "respondedAt" timestamp NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("requestId", "businessId")
);

CREATE TABLE IF NOT EXISTS business_quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" uuid NOT NULL REFERENCES quotation_requests(id) ON DELETE CASCADE,
  "businessId" varchar NOT NULL,
  "businessName" varchar NOT NULL,
  "productName" varchar NOT NULL,
  "imageStorageKey" varchar NULL,
  brand varchar NULL,
  model varchar NULL,
  code varchar NULL,
  presentation varchar NULL,
  condition varchar NOT NULL DEFAULT 'new',
  compatibility varchar NULL,
  "unitPrice" double precision NOT NULL,
  "availableQuantity" double precision NOT NULL,
  "totalPrice" double precision NOT NULL,
  "preparationMinutes" integer NOT NULL DEFAULT 0,
  "pickupAvailable" boolean NOT NULL DEFAULT true,
  "deliveryAvailable" boolean NOT NULL DEFAULT true,
  notes text NOT NULL DEFAULT '',
  warranty varchar NULL,
  "matchType" varchar NOT NULL DEFAULT 'exact',
  status business_quotation_status NOT NULL DEFAULT 'draft',
  "expiresAt" timestamp NOT NULL,
  "acceptedAt" timestamp NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("requestId", "businessId"),
  CHECK ("unitPrice" > 0),
  CHECK ("availableQuantity" > 0),
  CHECK ("totalPrice" > 0)
);

CREATE TABLE IF NOT EXISTS uncovered_demand_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" varchar NOT NULL UNIQUE,
  reason varchar NOT NULL,
  "groupingKey" varchar NOT NULL,
  "suggestedCategoryId" varchar NULL,
  "suggestedCategoryName" varchar NULL,
  "suggestedSubcategoryId" varchar NULL,
  "suggestedSubcategoryName" varchar NULL,
  "approximateZone" varchar NOT NULL,
  "frequentTerms" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "similarRequestCount" integer NOT NULL DEFAULT 1,
  "firstRequestedAt" timestamp NOT NULL,
  "lastRequestedAt" timestamp NOT NULL,
  status uncovered_demand_status NOT NULL DEFAULT 'new',
  "adminNotes" varchar NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS uncovered_demand_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "customerId" varchar NOT NULL,
  "groupingKey" varchar NOT NULL,
  active boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("customerId", "groupingKey")
);

CREATE TABLE IF NOT EXISTS quotation_request_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" varchar NOT NULL,
  "actorId" varchar NOT NULL,
  "actorRole" varchar NOT NULL,
  action varchar NOT NULL,
  metadata jsonb NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_visual_analysis_customer_created
  ON visual_recognition_analyses ("customerId", "createdAt");
CREATE INDEX IF NOT EXISTS ix_visual_analysis_customer_cache_status
  ON visual_recognition_analyses ("customerId", "cacheKey", status);
CREATE INDEX IF NOT EXISTS ix_visual_image_sha256
  ON visual_recognition_images (sha256);
CREATE INDEX IF NOT EXISTS ix_keyword_rule_text_source_language
  ON recognition_keyword_rules ("normalizedText", source, language);
CREATE INDEX IF NOT EXISTS ix_category_alias_language
  ON category_recognition_aliases ("normalizedAlias", language);
CREATE INDEX IF NOT EXISTS ix_exclusion_text_source
  ON recognition_exclusion_rules ("normalizedText", source);
CREATE INDEX IF NOT EXISTS ix_dynamic_field_category_order
  ON dynamic_category_fields ("categoryId", "subcategoryId", "sortOrder");
CREATE INDEX IF NOT EXISTS ix_quotation_customer_status_created
  ON quotation_requests ("customerId", status, "createdAt");
CREATE INDEX IF NOT EXISTS ix_quotation_category_status_expiry
  ON quotation_requests ("categoryId", status, "expiresAt");
CREATE INDEX IF NOT EXISTS ix_quotation_zone_status
  ON quotation_requests ("approximateZone", status);
CREATE INDEX IF NOT EXISTS ix_recipient_business_status_delivery
  ON quotation_request_recipients ("businessId", status, "deliveredAt");
CREATE INDEX IF NOT EXISTS ix_offer_request_status_expiry
  ON business_quotations ("requestId", status, "expiresAt");
CREATE UNIQUE INDEX IF NOT EXISTS ux_offer_one_accepted_per_request
  ON business_quotations ("requestId") WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS ix_demand_status_last_requested
  ON uncovered_demand_reports (status, "lastRequestedAt");
CREATE INDEX IF NOT EXISTS ix_demand_group_zone
  ON uncovered_demand_reports ("groupingKey", "approximateZone");
CREATE INDEX IF NOT EXISTS ix_request_event_request_created
  ON quotation_request_events ("requestId", "createdAt");

-- Link the accepted quotation to the existing order workflow. These columns
-- contain references only; images and recognition payloads remain outside the
-- orders tables.
ALTER TABLE IF EXISTS orders
  ADD COLUMN IF NOT EXISTS "quotationRequestId" uuid NULL,
  ADD COLUMN IF NOT EXISTS "quotationOfferId" uuid NULL,
  ADD COLUMN IF NOT EXISTS "fulfillmentMethod" varchar NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_quotation_request
  ON orders ("quotationRequestId") WHERE "quotationRequestId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_quotation_offer
  ON orders ("quotationOfferId") WHERE "quotationOfferId" IS NOT NULL;

ALTER TABLE IF EXISTS order_items
  ADD COLUMN IF NOT EXISTS "sourceQuotationOfferId" varchar NULL;
ALTER TABLE IF EXISTS order_items
  ALTER COLUMN quantity TYPE double precision USING quantity::double precision;

ALTER TABLE IF EXISTS products
  ADD COLUMN IF NOT EXISTS barcode varchar NULL,
  ADD COLUMN IF NOT EXISTS brand varchar NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS model varchar NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "partNumber" varchar NULL,
  ADD COLUMN IF NOT EXISTS keywords jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS ix_products_barcode
  ON products (barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_products_part_number
  ON products ("partNumber") WHERE "partNumber" IS NOT NULL;

ALTER TABLE IF EXISTS businesses
  ADD COLUMN IF NOT EXISTS "isPharmacyAuthorized" boolean NOT NULL DEFAULT false;

COMMIT;
