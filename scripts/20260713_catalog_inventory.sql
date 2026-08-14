-- HAMUI global catalog, per-business inventory and guided catalog migration.
-- Idempotent: it is safe to execute this file more than once. Seed rows are
-- inserted only when their stable code does not already exist, so later Admin
-- edits are never overwritten.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE IF EXISTS businesses
  ADD COLUMN IF NOT EXISTS "businessTypeCode" varchar NULL;
CREATE INDEX IF NOT EXISTS ix_businesses_type_active
  ON businesses ("businessTypeCode", "isActive", "isApproved");

ALTER TABLE IF EXISTS orders
  ADD COLUMN IF NOT EXISTS "stockReservedAt" timestamp NULL,
  ADD COLUMN IF NOT EXISTS "stockReleasedAt" timestamp NULL;

ALTER TABLE IF EXISTS categories
  ADD COLUMN IF NOT EXISTS code varchar NULL,
  ADD COLUMN IF NOT EXISTS "parentId" uuid NULL,
  ADD COLUMN IF NOT EXISTS level integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "businessTypeCode" varchar NULL,
  ADD COLUMN IF NOT EXISTS "iconKey" varchar NOT NULL DEFAULT 'category',
  ADD COLUMN IF NOT EXISTS "sortOrder" integer NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "isActive" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "allowPhoto" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "allowCode" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "generatesQuotation" boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX IF NOT EXISTS ux_categories_code
  ON categories (code) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_categories_parent_order
  ON categories ("parentId", "sortOrder", "isActive");
CREATE INDEX IF NOT EXISTS ix_categories_business_type
  ON categories ("businessTypeCode", "isActive", "sortOrder");

CREATE TABLE IF NOT EXISTS business_type_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar NOT NULL,
  name varchar NOT NULL,
  "iconKey" varchar NOT NULL DEFAULT 'store',
  "displayOrder" integer NOT NULL DEFAULT 100,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_business_type_code
  ON business_type_definitions (code);
CREATE INDEX IF NOT EXISTS ix_business_type_active_order
  ON business_type_definitions ("isActive", "displayOrder");

CREATE TABLE IF NOT EXISTS global_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "sourceKey" varchar NULL,
  "normalizedName" varchar NOT NULL,
  name varchar NOT NULL,
  "commercialName" varchar NOT NULL DEFAULT '',
  brand varchar NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  "categoryId" varchar NULL,
  "subcategoryId" varchar NULL,
  "categoryName" varchar NULL,
  "subcategoryName" varchar NULL,
  images jsonb NOT NULL DEFAULT '[]'::jsonb,
  presentation varchar NOT NULL DEFAULT '',
  unit varchar NOT NULL DEFAULT 'unit',
  measure varchar NULL,
  keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
  synonyms jsonb NOT NULL DEFAULT '[]'::jsonb,
  "technicalAttributes" jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar NOT NULL DEFAULT 'pending',
  "createdByUserId" varchar NULL,
  "reviewedByUserId" varchar NULL,
  "reviewedAt" timestamp NULL,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_global_products_source_key
  ON global_products ("sourceKey") WHERE "sourceKey" IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_global_products_name_brand
  ON global_products ("normalizedName", brand);
CREATE INDEX IF NOT EXISTS ix_global_products_category_status
  ON global_products ("categoryId", status, "isActive");

CREATE TABLE IF NOT EXISTS product_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "globalProductId" uuid NOT NULL REFERENCES global_products(id) ON DELETE CASCADE,
  "normalizedCode" varchar NOT NULL,
  "codeType" varchar NOT NULL,
  "isPrimary" boolean NOT NULL DEFAULT true,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdByUserId" varchar NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_product_codes_normalized_active
  ON product_codes ("normalizedCode") WHERE "isActive" = true;
CREATE INDEX IF NOT EXISTS ix_product_codes_product
  ON product_codes ("globalProductId", "isActive");

CREATE TABLE IF NOT EXISTS business_inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "businessId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  "globalProductId" uuid NOT NULL REFERENCES global_products(id) ON DELETE RESTRICT,
  "legacyProductId" uuid NULL,
  sku varchar NULL,
  price double precision NOT NULL,
  "previousPrice" double precision NULL,
  currency varchar NOT NULL DEFAULT 'BOB',
  stock double precision NULL,
  availability varchar NOT NULL DEFAULT 'available',
  "saleUnit" varchar NOT NULL DEFAULT 'unit',
  promotion varchar NULL,
  "preparationMinutes" integer NOT NULL DEFAULT 0,
  "pickupAvailable" boolean NOT NULL DEFAULT true,
  "deliveryAvailable" boolean NOT NULL DEFAULT true,
  "businessImageUrl" varchar NULL,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdByUserId" varchar NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  CHECK (price >= 0),
  CHECK (stock IS NULL OR stock >= 0),
  CHECK ("preparationMinutes" BETWEEN 0 AND 10080)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_inventory_business_product
  ON business_inventory_items ("businessId", "globalProductId");
CREATE INDEX IF NOT EXISTS ix_inventory_product_available
  ON business_inventory_items ("globalProductId", "isActive", availability);
CREATE INDEX IF NOT EXISTS ix_inventory_business_available
  ON business_inventory_items ("businessId", "isActive", availability);
CREATE INDEX IF NOT EXISTS ix_inventory_legacy_product
  ON business_inventory_items ("legacyProductId") WHERE "legacyProductId" IS NOT NULL;

CREATE TABLE IF NOT EXISTS catalog_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ownerType" varchar NOT NULL,
  "ownerId" uuid NOT NULL,
  "storageKey" varchar NOT NULL,
  "thumbnailKey" varchar NOT NULL,
  sha256 varchar NOT NULL,
  "mimeType" varchar NOT NULL DEFAULT 'image/jpeg',
  "byteSize" integer NOT NULL,
  width integer NULL,
  height integer NULL,
  "sortOrder" integer NOT NULL DEFAULT 0,
  "isPrimary" boolean NOT NULL DEFAULT false,
  "uploadedByUserId" varchar NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  CHECK ("ownerType" IN ('global_product','business_inventory','business_offer'))
);
CREATE INDEX IF NOT EXISTS ix_catalog_images_owner
  ON catalog_images ("ownerType", "ownerId", "sortOrder");
CREATE INDEX IF NOT EXISTS ix_catalog_images_sha256 ON catalog_images (sha256);

CREATE TABLE IF NOT EXISTS vehicle_brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar NOT NULL,
  name varchar NOT NULL,
  "sortOrder" integer NOT NULL DEFAULT 100,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_vehicle_brands_code ON vehicle_brands (code);

CREATE TABLE IF NOT EXISTS vehicle_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "brandId" uuid NOT NULL REFERENCES vehicle_brands(id) ON DELETE CASCADE,
  name varchar NOT NULL,
  "normalizedName" varchar NOT NULL,
  "sortOrder" integer NOT NULL DEFAULT 100,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_vehicle_models_brand_name
  ON vehicle_models ("brandId", "normalizedName");
CREATE INDEX IF NOT EXISTS ix_vehicle_models_brand_active
  ON vehicle_models ("brandId", "isActive", "sortOrder");

CREATE TABLE IF NOT EXISTS catalog_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "catalogType" varchar NOT NULL,
  code varchar NOT NULL,
  label varchar NOT NULL,
  "parentCode" varchar NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  "sortOrder" integer NOT NULL DEFAULT 100,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_catalog_options_type_code
  ON catalog_options ("catalogType", code);
CREATE INDEX IF NOT EXISTS ix_catalog_options_type_parent_order
  ON catalog_options ("catalogType", "parentCode", "sortOrder");

CREATE TABLE IF NOT EXISTS business_specialties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "businessId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  "businessTypeCode" varchar NOT NULL DEFAULT 'REPAIRS_TOOLS',
  "areaCode" varchar NOT NULL,
  "vehicleTypes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  fuels jsonb NOT NULL DEFAULT '[]'::jsonb,
  "brandIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "modelIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "yearMin" integer NULL,
  "yearMax" integer NULL,
  conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  "productCategories" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "toolTypes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "coverageRadiusKm" double precision NOT NULL DEFAULT 10,
  "pickupAvailable" boolean NOT NULL DEFAULT true,
  "deliveryAvailable" boolean NOT NULL DEFAULT true,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  CHECK ("coverageRadiusKm" > 0 AND "coverageRadiusKm" <= 500),
  CHECK ("yearMin" IS NULL OR "yearMax" IS NULL OR "yearMin" <= "yearMax")
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_business_specialty_area
  ON business_specialties ("businessId", "areaCode");
CREATE INDEX IF NOT EXISTS ix_business_specialty_type_active
  ON business_specialties ("businessTypeCode", "isActive");

CREATE TABLE IF NOT EXISTS quotation_business_match_diagnostics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "requestId" uuid NOT NULL,
  "businessId" uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  included boolean NOT NULL,
  score double precision NOT NULL DEFAULT 0,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  exclusions jsonb NOT NULL DEFAULT '[]'::jsonb,
  "distanceKm" double precision NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_match_diagnostic_request_business
  ON quotation_business_match_diagnostics ("requestId", "businessId");
CREATE INDEX IF NOT EXISTS ix_match_diagnostic_included
  ON quotation_business_match_diagnostics ("requestId", included, score DESC);

CREATE TABLE IF NOT EXISTS catalog_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "entityType" varchar NOT NULL,
  "entityId" varchar NOT NULL,
  action varchar NOT NULL,
  "actorId" varchar NOT NULL,
  "actorRole" varchar NOT NULL,
  metadata jsonb NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_catalog_audit_entity_created
  ON catalog_audit_events ("entityType", "entityId", "createdAt");

ALTER TABLE IF EXISTS quotation_requests
  ADD COLUMN IF NOT EXISTS "globalProductId" uuid NULL;
CREATE INDEX IF NOT EXISTS ix_quotation_global_product
  ON quotation_requests ("globalProductId") WHERE "globalProductId" IS NOT NULL;
ALTER TABLE IF EXISTS quotation_request_recipients
  ADD COLUMN IF NOT EXISTS "responseType" varchar NULL,
  ADD COLUMN IF NOT EXISTS "responseMessage" text NULL;
ALTER TABLE IF EXISTS business_quotations
  ADD COLUMN IF NOT EXISTS "responseType" varchar NOT NULL DEFAULT 'available';

-- Stable visual ordering. Do not update existing rows: Admin changes win.
INSERT INTO business_type_definitions (code,name,"iconKey","displayOrder","isActive") VALUES
  ('RESTAURANTS','Restaurantes','restaurant',10,true),
  ('PASTRY','Pastelería','cake',20,true),
  ('REPAIRS_TOOLS','Repuestos y herramientas','handyman',30,true),
  ('PHARMACY','Farmacia','local_pharmacy',40,true),
  ('MARKETS','Mercados','storefront',50,true),
  ('PETS','Mascotas','pets',60,true),
  ('LIQUOR','Licorería','liquor',70,true)
ON CONFLICT (code) DO NOTHING;

-- Preserve Admin choices. Only infer the stable code for legacy hardware
-- stores that predate business_type_definitions and remain unclassified.
UPDATE businesses
SET "businessTypeCode" = 'REPAIRS_TOOLS'
WHERE "businessTypeCode" IS NULL
  AND lower(btrim(category)) IN (
    'ferreteria', 'ferreterias',
    U&'ferreter\00EDa', U&'ferreter\00EDas'
  );

-- Root and area categories for the new business type.
INSERT INTO categories (name,code,"parentId",level,"businessTypeCode","iconKey","sortOrder","isActive","allowPhoto","allowCode","generatesQuotation") VALUES
  ('Repuestos y herramientas','REPAIRS_TOOLS_ROOT',NULL,0,'REPAIRS_TOOLS','handyman',40,true,true,true,true)
ON CONFLICT (code) WHERE code IS NOT NULL DO NOTHING;
INSERT INTO categories (name,code,"parentId",level,"businessTypeCode","iconKey","sortOrder","isActive","allowPhoto","allowCode","generatesQuotation") VALUES
  ('Autorepuestos','AUTOPARTS',(SELECT id FROM categories WHERE code='REPAIRS_TOOLS_ROOT'),1,'REPAIRS_TOOLS','directions_car',10,true,true,true,true),
  ('Herramientas','TOOLS',(SELECT id FROM categories WHERE code='REPAIRS_TOOLS_ROOT'),1,'REPAIRS_TOOLS','build',20,true,true,true,true),
  ('Material de construcción','CONSTRUCTION',(SELECT id FROM categories WHERE code='REPAIRS_TOOLS_ROOT'),1,'REPAIRS_TOOLS','construction',30,true,true,true,true)
ON CONFLICT (code) WHERE code IS NOT NULL DO NOTHING;

INSERT INTO categories (name,code,"parentId",level,"businessTypeCode","iconKey","sortOrder","isActive","allowPhoto","allowCode","generatesQuotation") VALUES
  ('Herramientas manuales','TOOLS_MANUAL',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','hardware',10,true,true,true,true),
  ('Herramientas eléctricas','TOOLS_ELECTRIC',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','electrical_services',20,true,true,true,true),
  ('Herramientas a batería','TOOLS_BATTERY',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','battery_charging_full',30,true,true,true,true),
  ('Herramientas para construcción','TOOLS_CONSTRUCTION',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','construction',40,true,true,true,true),
  ('Herramientas automotrices','TOOLS_AUTOMOTIVE',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','car_repair',50,true,true,true,true),
  ('Equipos de medición','TOOLS_MEASUREMENT',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','straighten',60,true,true,true,true),
  ('Seguridad industrial','TOOLS_SAFETY',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','health_and_safety',70,true,true,true,true),
  ('Accesorios y repuestos de herramientas','TOOLS_PARTS',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','settings',80,true,true,true,true),
  ('Otros','TOOLS_OTHER',(SELECT id FROM categories WHERE code='TOOLS'),2,'REPAIRS_TOOLS','more_horiz',90,true,true,true,true)
ON CONFLICT (code) WHERE code IS NOT NULL DO NOTHING;

INSERT INTO categories (name,code,"parentId",level,"businessTypeCode","iconKey","sortOrder","isActive","allowPhoto","allowCode","generatesQuotation") VALUES
  ('Cemento y agregados','CONSTRUCTION_CEMENT',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','foundation',10,true,true,true,true),
  ('Ladrillos y bloques','CONSTRUCTION_BRICKS',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','view_module',20,true,true,true,true),
  ('Fierro y acero','CONSTRUCTION_STEEL',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','grid_on',30,true,true,true,true),
  ('Madera','CONSTRUCTION_WOOD',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','forest',40,true,true,true,true),
  ('Plomería','CONSTRUCTION_PLUMBING',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','plumbing',50,true,true,true,true),
  ('Electricidad','CONSTRUCTION_ELECTRIC',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','electrical_services',60,true,true,true,true),
  ('Pintura','CONSTRUCTION_PAINT',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','format_paint',70,true,true,true,true),
  ('Cerámica y pisos','CONSTRUCTION_FLOOR',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','grid_view',80,true,true,true,true),
  ('Techos','CONSTRUCTION_ROOF',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','roofing',90,true,true,true,true),
  ('Impermeabilización','CONSTRUCTION_WATERPROOF',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','water_drop',100,true,true,true,true),
  ('Ferretería','CONSTRUCTION_HARDWARE',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','hardware',110,true,true,true,true),
  ('Seguridad','CONSTRUCTION_SAFETY',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','security',120,true,true,true,true),
  ('Otros','CONSTRUCTION_OTHER',(SELECT id FROM categories WHERE code='CONSTRUCTION'),2,'REPAIRS_TOOLS','more_horiz',130,true,true,true,true)
ON CONFLICT (code) WHERE code IS NOT NULL DO NOTHING;

INSERT INTO catalog_options ("catalogType",code,label,"parentCode","sortOrder") VALUES
  ('vehicle_type','car','Automóvil particular',NULL,10),
  ('vehicle_type','pickup','Camioneta',NULL,20),
  ('vehicle_type','truck','Camión',NULL,30),
  ('vehicle_type','motorcycle','Motocicleta',NULL,40),
  ('vehicle_type','machinery','Maquinaria',NULL,50),
  ('vehicle_type','other','Otro',NULL,60),
  ('fuel','gasoline','Gasolina',NULL,10),
  ('fuel','diesel','Diésel',NULL,20),
  ('fuel','hybrid','Híbrido',NULL,30),
  ('fuel','electric','Eléctrico',NULL,40),
  ('fuel','gas','Gas',NULL,50),
  ('fuel','other','Otro',NULL,60),
  ('fuel','unknown','No sé',NULL,70),
  ('condition','new','Nuevo',NULL,10),
  ('condition','used','Usado',NULL,20),
  ('condition','unknown','No conozco este dato',NULL,30),
  ('part_side','left','Izquierdo',NULL,10),
  ('part_side','right','Derecho',NULL,20),
  ('part_side','front','Delantero',NULL,30),
  ('part_side','rear','Trasero',NULL,40),
  ('part_side','unknown','No conozco este dato',NULL,50),
  ('transmission','manual','Manual',NULL,10),
  ('transmission','automatic','Automática',NULL,20),
  ('transmission','other','Otra',NULL,30),
  ('transmission','unknown','No conozco este dato',NULL,40),
  ('tool_type','manual','Herramienta manual',NULL,10),
  ('tool_type','electric','Herramienta eléctrica',NULL,20),
  ('tool_type','battery','Herramienta a batería',NULL,30),
  ('tool_type','pneumatic','Herramienta neumática',NULL,40),
  ('tool_type','measurement','Equipo de medición',NULL,50),
  ('tool_type','automotive','Herramienta automotriz',NULL,60),
  ('tool_type','construction','Herramienta de construcción',NULL,70),
  ('tool_type','safety','Seguridad industrial',NULL,80),
  ('tool_type','other','Otra',NULL,90),
  ('unit','unit','Unidad',NULL,10),
  ('unit','box','Caja',NULL,20),
  ('unit','bag','Bolsa',NULL,30),
  ('unit','kilogram','Kilogramo',NULL,40),
  ('unit','meter','Metro',NULL,50),
  ('unit','square_meter','Metro cuadrado',NULL,60),
  ('unit','cubic_meter','Metro cúbico',NULL,70),
  ('unit','liter','Litro',NULL,80),
  ('unit','roll','Rollo',NULL,90),
  ('unit','package','Paquete',NULL,100)
ON CONFLICT ("catalogType",code) DO NOTHING;

INSERT INTO vehicle_brands (code,name,"sortOrder") VALUES
  ('TOYOTA','Toyota',10),('FORD','Ford',20),('MAZDA','Mazda',30),
  ('NISSAN','Nissan',40),('CHEVROLET','Chevrolet',50),('HYUNDAI','Hyundai',60),
  ('KIA','Kia',70),('MITSUBISHI','Mitsubishi',80),('VOLKSWAGEN','Volkswagen',90),
  ('HONDA','Honda',100),('SUZUKI','Suzuki',110),('OTHER','Otra',999)
ON CONFLICT (code) DO NOTHING;

INSERT INTO vehicle_models ("brandId",name,"normalizedName","sortOrder")
SELECT brand.id, model.name, lower(model.name), model.ord
FROM vehicle_brands brand
JOIN (VALUES
  ('TOYOTA','Corolla',10),('TOYOTA','Tundra',20),('TOYOTA','Hilux',30),
  ('TOYOTA','Yaris',40),('TOYOTA','RAV4',50),('TOYOTA','Land Cruiser',60),
  ('FORD','Ranger',10),('FORD','F-150',20),('MAZDA','Mazda 3',10),
  ('NISSAN','Frontier',10),('CHEVROLET','Tracker',10),('HYUNDAI','Tucson',10),
  ('KIA','Sportage',10),('MITSUBISHI','L200',10),('VOLKSWAGEN','Amarok',10),
  ('HONDA','Civic',10),('SUZUKI','Vitara',10)
) AS model(brand_code,name,ord) ON model.brand_code=brand.code
ON CONFLICT ("brandId","normalizedName") DO NOTHING;

-- Guided fields. The unique seed key is checked manually because historical
-- deployments did not enforce a field-level unique index.
INSERT INTO dynamic_category_fields ("categoryId","subcategoryId","fieldKey",label,"fieldType",required,options,"sortOrder","helpText",visible,dependencies)
SELECT (SELECT id::text FROM categories WHERE code='AUTOPARTS'),NULL,v.field_key,v.label,v.field_type,v.required,'[]'::jsonb,v.ord,v.help,true,v.dependencies::jsonb
FROM (VALUES
 ('vehicleType','Tipo de vehículo','single_select',true,10,'Selecciona el tipo de vehículo','{}'),
 ('fuelType','Combustible o motorización','single_select',false,20,'Puedes elegir No sé','{"dependsOn":"vehicleType"}'),
 ('vehicleBrand','Marca','brand',true,30,'Las marcas se administran desde HAMUI','{}'),
 ('vehicleModel','Modelo del vehículo','model',false,40,'Depende de la marca seleccionada','{"dependsOn":"vehicleBrand"}'),
 ('vehicleYear','Año del vehículo','year',false,50,'No es el nombre del modelo','{}'),
 ('partName','Nombre de la pieza','text',false,60,'Si lo conoces','{}'),
 ('partNumber','Número de pieza','text',false,70,'Opcional','{}'),
 ('oemCode','Código OEM','text',false,80,'Opcional','{}'),
 ('engine','Motor o cilindrada','text',false,90,'Opcional','{}'),
 ('transmission','Transmisión','single_select',false,100,'Puedes elegir No conozco este dato','{}'),
 ('side','Lado o posición','single_select',false,110,'Opcional','{}'),
 ('condition','Condición','single_select',false,120,'Nuevo, usado o no sé','{}'),
 ('quantity','Cantidad','number',true,130,'Cantidad requerida','{}'),
 ('description','Descripción','text',false,140,'Agrega detalles útiles','{}'),
 ('additionalPhotos','Fotografías adicionales','additional_photo',false,150,'Hasta cuatro fotografías privadas','{}'),
 ('comment','Comentario','text',false,160,'Comentario libre','{}')
) AS v(field_key,label,field_type,required,ord,help,dependencies)
WHERE NOT EXISTS (
  SELECT 1 FROM dynamic_category_fields f
  WHERE f."categoryId"=(SELECT id::text FROM categories WHERE code='AUTOPARTS')
    AND f."fieldKey"=v.field_key AND f."deletedAt" IS NULL
);

INSERT INTO dynamic_category_fields ("categoryId","subcategoryId","fieldKey",label,"fieldType",required,options,"sortOrder",visible)
SELECT (SELECT id::text FROM categories WHERE code='TOOLS'),NULL,v.field_key,v.label,v.field_type,v.required,'[]'::jsonb,v.ord,true
FROM (VALUES
 ('toolName','Nombre','text',true,10),('toolType','Tipo','single_select',false,20),
 ('brand','Marca','text',false,30),('model','Modelo','text',false,40),
 ('power','Potencia','text',false,50),('voltage','Voltaje','text',false,60),
 ('measure','Medida','measurement',false,70),('batteryType','Tipo de batería','text',false,80),
 ('use','Uso','text',false,90),('condition','Condición','single_select',false,100),
 ('quantity','Cantidad','number',true,110),('description','Descripción','text',false,120)
) AS v(field_key,label,field_type,required,ord)
WHERE NOT EXISTS (
  SELECT 1 FROM dynamic_category_fields f
  WHERE f."categoryId"=(SELECT id::text FROM categories WHERE code='TOOLS')
    AND f."fieldKey"=v.field_key AND f."deletedAt" IS NULL
);

INSERT INTO dynamic_category_fields ("categoryId","subcategoryId","fieldKey",label,"fieldType",required,options,"sortOrder",visible)
SELECT (SELECT id::text FROM categories WHERE code='CONSTRUCTION'),NULL,v.field_key,v.label,v.field_type,v.required,'[]'::jsonb,v.ord,true
FROM (VALUES
 ('productName','Producto','text',true,10),('brand','Marca','text',false,20),
 ('type','Tipo','text',false,30),('material','Material','material',false,40),
 ('measure','Medida','measurement',false,50),('diameter','Diámetro','measurement',false,60),
 ('length','Longitud','measurement',false,70),('thickness','Espesor','measurement',false,80),
 ('color','Color','color',false,90),('unit','Unidad','single_select',true,100),
 ('quantity','Cantidad','number',true,110),('description','Descripción','text',false,120)
) AS v(field_key,label,field_type,required,ord)
WHERE NOT EXISTS (
  SELECT 1 FROM dynamic_category_fields f
  WHERE f."categoryId"=(SELECT id::text FROM categories WHERE code='CONSTRUCTION')
    AND f."fieldKey"=v.field_key AND f."deletedAt" IS NULL
);

-- Match CatalogCodeService: UPC-E keeps the existing six-digit policy, while
-- EAN-8, UPC-A and EAN-13 must have a valid GTIN check digit. This prevents a
-- malformed legacy barcode from collapsing unrelated products together.
CREATE OR REPLACE FUNCTION hamui_valid_catalog_barcode(raw_code text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  code text := regexp_replace(raw_code,'[[:space:]-]','','g');
  digit_sum integer := 0;
  check_digit integer;
  position integer;
  code_length integer := length(code);
BEGIN
  IF code !~ '^[0-9]+$' THEN
    RETURN false;
  END IF;
  IF code_length = 6 THEN
    RETURN true;
  END IF;
  IF code_length NOT IN (8,12,13) THEN
    RETURN false;
  END IF;
  check_digit := substring(code FROM code_length FOR 1)::integer;
  FOR position IN 1..(code_length - 1) LOOP
    digit_sum := digit_sum +
      substring(code FROM position FOR 1)::integer *
      CASE WHEN mod((code_length - 1) - position, 2) = 0 THEN 3 ELSE 1 END;
  END LOOP;
  RETURN mod(10 - mod(digit_sum,10),10) = check_digit;
END;
$$;

-- Migrate existing real products into the global/inventory split. Barcode rows
-- converge on one global identity; products without a trustworthy code retain
-- a one-to-one legacy source until Admin can merge them.
INSERT INTO global_products (
  "sourceKey","normalizedName",name,"commercialName",brand,description,
  "categoryId","categoryName",images,presentation,unit,keywords,
  "technicalAttributes",status,"isActive"
)
SELECT DISTINCT ON (source_key)
  source_key,
  lower(regexp_replace(trim(p.name),'[^[:alnum:]]+',' ','g')),
  p.name,p.name,COALESCE(p.brand,''),COALESCE(p.description,''),
  p."categoryId"::text,COALESCE(p."categoryName",c.name),
  CASE WHEN p."imageUrl" ~ '^https?://' THEN jsonb_build_array(p."imageUrl") ELSE '[]'::jsonb END,
  '', 'unit', COALESCE(p.keywords,'[]'::jsonb),
  jsonb_strip_nulls(jsonb_build_object('model',NULLIF(p.model,''),'partNumber',p."partNumber")),
  'approved',COALESCE(p."isActive",true)
FROM (
  SELECT p.*,
    CASE
      WHEN hamui_valid_catalog_barcode(COALESCE(p.barcode,''))
        THEN 'barcode:'||regexp_replace(p.barcode,'[[:space:]-]','','g')
      ELSE 'legacy:'||p.id::text
    END AS source_key
  FROM products p
) p
LEFT JOIN categories c ON c.id=p."categoryId"
ORDER BY source_key,p."updatedAt" DESC NULLS LAST,p.id
ON CONFLICT ("sourceKey") WHERE "sourceKey" IS NOT NULL DO NOTHING;

INSERT INTO product_codes ("globalProductId","normalizedCode","codeType","isPrimary","isActive")
SELECT g.id,regexp_replace(p.barcode,'[[:space:]-]','','g'),
  CASE length(regexp_replace(p.barcode,'[[:space:]-]','','g'))
    WHEN 8 THEN 'EAN_8' WHEN 12 THEN 'UPC_A' WHEN 13 THEN 'EAN_13' ELSE 'UPC_E' END,
  true,true
FROM products p
JOIN global_products g ON g."sourceKey"='barcode:'||regexp_replace(p.barcode,'[[:space:]-]','','g')
WHERE hamui_valid_catalog_barcode(COALESCE(p.barcode,''))
ON CONFLICT ("normalizedCode") WHERE "isActive" = true DO NOTHING;

INSERT INTO business_inventory_items (
  "businessId","globalProductId","legacyProductId",price,currency,stock,
  availability,"saleUnit","pickupAvailable","deliveryAvailable","isActive"
)
SELECT p."businessId",g.id,p.id,p.price,'BOB',p.stock,
  CASE WHEN COALESCE(p."isAvailable",true) THEN 'available' ELSE 'unavailable' END,
  'unit',true,true,COALESCE(p."isActive",true)
FROM products p
JOIN global_products g ON g."sourceKey"=
  CASE
    WHEN hamui_valid_catalog_barcode(COALESCE(p.barcode,''))
      THEN 'barcode:'||regexp_replace(p.barcode,'[[:space:]-]','','g')
    ELSE 'legacy:'||p.id::text
  END
WHERE p."businessId" IS NOT NULL
ON CONFLICT ("businessId","globalProductId") DO NOTHING;

COMMIT;
