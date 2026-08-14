BEGIN;

CREATE TEMP TABLE orphan_business_ids ON COMMIT DROP AS
SELECT b.id
FROM businesses b
WHERE NULLIF(BTRIM(b."ownerUserIds"), '') IS NULL
   OR NOT EXISTS (
     SELECT 1
     FROM unnest(string_to_array(b."ownerUserIds", ',')) owner_id
     JOIN users u ON u.id::text = BTRIM(owner_id)
   );

DELETE FROM cashier_shift_events WHERE "businessId"::text IN (SELECT id::text FROM orphan_business_ids);
DELETE FROM cashier_shifts WHERE "businessId"::text IN (SELECT id::text FROM orphan_business_ids);
DELETE FROM business_staff WHERE "businessId"::text IN (SELECT id::text FROM orphan_business_ids);
DELETE FROM products WHERE "businessId"::text IN (SELECT id::text FROM orphan_business_ids);
DELETE FROM business_schedules WHERE "businessId"::text IN (SELECT id::text FROM orphan_business_ids);
DELETE FROM businesses WHERE id IN (SELECT id FROM orphan_business_ids);

CREATE TEMP TABLE orphan_driver_ids ON COMMIT DROP AS
SELECT d.id
FROM delivery_drivers d
WHERE NULLIF(BTRIM(d."userId"), '') IS NULL
   OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = d."userId");

DELETE FROM delivery_offers WHERE "deliveryId"::text IN (SELECT id::text FROM orphan_driver_ids);
DELETE FROM delivery_drivers WHERE id IN (SELECT id FROM orphan_driver_ids);

CREATE TEMP TABLE orphan_company_ids ON COMMIT DROP AS
SELECT c.id
FROM delivery_companies c
WHERE NULLIF(BTRIM(c."ownerUserId"), '') IS NULL
   OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = c."ownerUserId");

UPDATE delivery_drivers SET "companyId" = NULL
WHERE "companyId"::text IN (SELECT id::text FROM orphan_company_ids);
DELETE FROM delivery_companies WHERE id IN (SELECT id FROM orphan_company_ids);

DELETE FROM cashier_shift_events e
WHERE NOT EXISTS (SELECT 1 FROM business_staff s WHERE s.id::text = e."cashierId"::text);
DELETE FROM cashier_shifts s
WHERE NOT EXISTS (SELECT 1 FROM business_staff st WHERE st.id::text = s."cashierId"::text);
DELETE FROM business_staff s
WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = s."userId");

COMMIT;
