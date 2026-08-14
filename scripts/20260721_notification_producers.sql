-- Persisted notification producers for delivery, administrative alerts, and
-- bounded expiry warnings. Apply after 20260721_notifications.sql and after
-- the domain migrations that create the referenced tables.
--
-- Every producer delegates insertion to hamui_create_notification(). Its
-- unique (eventId, recipientKey) gate makes retries and concurrent triggers
-- safe and pg_notify only runs for the winning insert.
BEGIN;

CREATE OR REPLACE FUNCTION hamui_normalize_zone(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT regexp_replace(
    translate(
      lower(COALESCE(p_value, '')),
      'áéíóúüñàèìòùäëïöü',
      'aeiouunaeiouaeiou'
    ),
    '[^a-z0-9]+',
    '',
    'g'
  );
$$;

CREATE OR REPLACE FUNCTION hamui_distance_km(
  p_latitude_a double precision,
  p_longitude_a double precision,
  p_latitude_b double precision,
  p_longitude_b double precision
) RETURNS double precision
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_latitude_a IS NULL OR p_longitude_a IS NULL
      OR p_latitude_b IS NULL OR p_longitude_b IS NULL
      OR p_latitude_a NOT BETWEEN -90 AND 90
      OR p_latitude_b NOT BETWEEN -90 AND 90
      OR p_longitude_a NOT BETWEEN -180 AND 180
      OR p_longitude_b NOT BETWEEN -180 AND 180
    THEN NULL
    ELSE 6371.0 * 2.0 * asin(
      sqrt(
        LEAST(
          1.0,
          GREATEST(
            0.0,
            power(sin(radians((p_latitude_b - p_latitude_a) / 2.0)), 2)
            + cos(radians(p_latitude_a))
              * cos(radians(p_latitude_b))
              * power(
                sin(radians((p_longitude_b - p_longitude_a) / 2.0)),
                2
              )
          )
        )
      )
    )
  END;
$$;

-- A newly confirmed delivery order becomes visible to deliveries in the
-- business zone. This uses the same immediate-zone rule as OrdersService;
-- radius expansion remains a pull concern after its configured delay.
CREATE OR REPLACE FUNCTION hamui_notify_delivery_available()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order record;
  v_driver record;
  v_event_id varchar(200);
  v_payload jsonb;
BEGIN
  IF NEW."actionType" <> 'BUSINESS_CONFIRMED' THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO v_order
  FROM orders
  WHERE id::text = NEW."orderId"::text
    AND "businessConfirmed" = true
    AND "deliveryId" IS NULL
    AND ("fulfillmentMethod" IS NULL OR "fulfillmentMethod" = 'delivery')
    AND status::text IN ('pending', 'accepted')
    AND "workflowStatus"::text IN (
      'businessConfirmed',
      'waitingDeliveryOffers',
      'deliveryOfferReceived'
    );

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF hamui_normalize_zone(v_order."businessZone") = '' THEN
    RETURN NEW;
  END IF;

  v_event_id := LEFT(
    'order:' || v_order.id::text || ':delivery_available',
    200
  );
  v_payload := jsonb_build_object(
    'orderId', v_order.id,
    'businessId', v_order."businessId",
    'businessName', v_order."businessName",
    'businessZone', v_order."businessZone",
    'availableSince', COALESCE(v_order."businessConfirmedAt", NOW())
  );

  FOR v_driver IN
    SELECT
      d.id::text AS delivery_id,
      NULLIF(BTRIM(d."userId"::text), '') AS user_id
    FROM delivery_drivers d
    LEFT JOIN delivery_companies c ON c.id = d."companyId"
    WHERE d.status::text = 'active'
      AND d."isActive" = true
      AND d."isAvailable" = true
      AND d."isVerified" = true
      AND d."isConnected" = true
      AND d."isBlocked" = false
      AND (
        d."companyId" IS NULL
        OR (
          c.id IS NOT NULL
          AND c."isActive" = true
          AND c."isBlocked" = false
        )
      )
      AND hamui_normalize_zone(COALESCE(c.zone, d.zone)) =
          hamui_normalize_zone(v_order."businessZone")
    ORDER BY d."lastSeenAt" DESC NULLS LAST, d.id
    LIMIT 500
  LOOP
    PERFORM hamui_create_notification(
      v_event_id,
      'delivery:' || v_driver.delivery_id,
      v_driver.user_id,
      NULL,
      'delivery',
      'delivery',
      'order.delivery_available',
      'Pedido disponible',
      'Hay un pedido disponible en tu zona.',
      'order',
      v_order.id::text,
      '/delivery/orders/' || v_order.id::text,
      v_payload || jsonb_build_object('deliveryId', v_driver.delivery_id),
      true,
      'hamui.wav'
    );
  END LOOP;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.order_events') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_delivery_available ON order_events';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_delivery_available
      AFTER INSERT ON order_events
      FOR EACH ROW
      WHEN (NEW."actionType" = 'BUSINESS_CONFIRMED')
      EXECUTE FUNCTION hamui_notify_delivery_available()
    $trigger$;
  END IF;
END;
$$;

-- A driver that comes online after confirmation receives only currently
-- eligible orders. Static event ids prevent reconnect/availability flapping
-- from notifying the same driver twice for the same order.
CREATE OR REPLACE FUNCTION hamui_notify_delivery_availability_catchup()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company record;
  v_order record;
  v_zone text;
  v_event_id varchar(200);
BEGIN
  IF NEW.status::text <> 'active'
    OR NEW."isActive" IS NOT TRUE
    OR NEW."isAvailable" IS NOT TRUE
    OR NEW."isVerified" IS NOT TRUE
    OR NEW."isConnected" IS NOT TRUE
    OR NEW."isBlocked" IS TRUE
  THEN
    RETURN NEW;
  END IF;

  IF NEW."companyId" IS NOT NULL THEN
    SELECT * INTO v_company
    FROM delivery_companies
    WHERE id = NEW."companyId";
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF v_company."isActive" IS NOT TRUE
      OR v_company."isBlocked" IS TRUE THEN
      RETURN NEW;
    END IF;
    v_zone := v_company.zone;
  ELSE
    v_zone := NEW.zone;
  END IF;

  IF hamui_normalize_zone(v_zone) = '' THEN
    RETURN NEW;
  END IF;

  FOR v_order IN
    SELECT o.*
    FROM orders o
    WHERE o."businessConfirmed" = true
      AND o."deliveryId" IS NULL
      AND (o."fulfillmentMethod" IS NULL OR o."fulfillmentMethod" = 'delivery')
      AND o.status::text IN ('pending', 'accepted')
      AND o."workflowStatus"::text IN (
        'businessConfirmed',
        'waitingDeliveryOffers',
        'deliveryOfferReceived'
      )
      AND hamui_normalize_zone(o."businessZone") = hamui_normalize_zone(v_zone)
    ORDER BY o."businessConfirmedAt" DESC NULLS LAST, o."createdAt" DESC
    LIMIT 50
  LOOP
    v_event_id := LEFT(
      'order:' || v_order.id::text || ':delivery_available',
      200
    );
    PERFORM hamui_create_notification(
      v_event_id,
      'delivery:' || NEW.id::text,
      NULLIF(BTRIM(NEW."userId"::text), ''),
      NULL,
      'delivery',
      'delivery',
      'order.delivery_available',
      'Pedido disponible',
      'Hay un pedido disponible en tu zona.',
      'order',
      v_order.id::text,
      '/delivery/orders/' || v_order.id::text,
      jsonb_build_object(
        'orderId', v_order.id,
        'businessId', v_order."businessId",
        'businessName', v_order."businessName",
        'businessZone', v_order."businessZone",
        'deliveryId', NEW.id
      ),
      true,
      'hamui.wav'
    );
  END LOOP;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.delivery_drivers') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_delivery_availability_catchup ON delivery_drivers';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_delivery_availability_catchup
      AFTER UPDATE OF "isAvailable", "isConnected", status,
        "isActive", "isVerified", "isBlocked"
      ON delivery_drivers
      FOR EACH ROW
      WHEN (
        NEW."isAvailable" = true
        AND NEW."isConnected" = true
        AND (
          OLD."isAvailable" IS DISTINCT FROM true
          OR OLD."isConnected" IS DISTINCT FROM true
          OR OLD.status IS DISTINCT FROM NEW.status
          OR OLD."isActive" IS DISTINCT FROM NEW."isActive"
          OR OLD."isVerified" IS DISTINCT FROM NEW."isVerified"
          OR OLD."isBlocked" IS DISTINCT FROM NEW."isBlocked"
        )
      )
      EXECUTE FUNCTION hamui_notify_delivery_availability_catchup()
    $trigger$;
  END IF;
END;
$$;

-- Location samples remain normal order updates and websocket events. The
-- trigger persists only the first threshold crossing for each destination.
-- Override the 0.5 km default at database level when needed, for example:
-- ALTER DATABASE hamui_db SET hamui.delivery_near_km = '0.4';
CREATE OR REPLACE FUNCTION hamui_notify_delivery_near()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_threshold_km double precision := 0.5;
  v_distance_km double precision;
  v_event_id varchar(200);
  v_payload jsonb;
BEGIN
  BEGIN
    v_threshold_km := COALESCE(
      NULLIF(current_setting('hamui.delivery_near_km', true), '')::double precision,
      0.5
    );
  EXCEPTION WHEN invalid_text_representation THEN
    v_threshold_km := 0.5;
  END;
  v_threshold_km := LEAST(5.0, GREATEST(0.1, v_threshold_km));

  IF NEW.status::text NOT IN ('cancelled', 'delivered')
    AND NEW."workflowStatus"::text IN ('pickedUp', 'onTheWay')
    AND NULLIF(BTRIM(NEW."userId"::text), '') IS NOT NULL
  THEN
    v_distance_km := hamui_distance_km(
      NEW."deliveryLatitude",
      NEW."deliveryLongitude",
      COALESCE(NEW."userLatitude", NEW.latitude),
      COALESCE(NEW."userLongitude", NEW.longitude)
    );
    v_event_id := LEFT(
      'order:' || NEW.id::text || ':delivery_near_customer',
      200
    );
    IF v_distance_km IS NOT NULL
      AND v_distance_km <= v_threshold_km
      AND NOT EXISTS (
        SELECT 1 FROM notifications
        WHERE "eventId" = v_event_id
          AND "recipientKey" = 'user:' || NEW."userId"::text
      )
    THEN
      v_payload := jsonb_build_object(
        'orderId', NEW.id,
        'deliveryId', NEW."deliveryId",
        'distanceKm', ROUND(v_distance_km::numeric, 3),
        'thresholdKm', v_threshold_km,
        'latitude', NEW."deliveryLatitude",
        'longitude', NEW."deliveryLongitude"
      );
      PERFORM hamui_create_notification(
        v_event_id,
        'user:' || NEW."userId"::text,
        NEW."userId"::text,
        NULL,
        'user',
        'customer',
        'order.delivery_near',
        'Tu delivery esta cerca',
        'Preparate para recibir tu pedido.',
        'order',
        NEW.id::text,
        '/order/' || NEW.id::text,
        v_payload,
        true,
        'hamui.wav'
      );
    END IF;
  END IF;

  IF NEW.status::text NOT IN ('cancelled', 'delivered')
    AND NEW."trackingStage" = 'goingToRestaurant'
    AND NULLIF(BTRIM(NEW."businessId"::text), '') IS NOT NULL
  THEN
    v_distance_km := hamui_distance_km(
      NEW."deliveryLatitude",
      NEW."deliveryLongitude",
      NEW."businessLatitude",
      NEW."businessLongitude"
    );
    v_event_id := LEFT(
      'order:' || NEW.id::text || ':delivery_near_business',
      200
    );
    IF v_distance_km IS NOT NULL AND v_distance_km <= v_threshold_km THEN
      v_payload := jsonb_build_object(
        'orderId', NEW.id,
        'businessId', NEW."businessId",
        'deliveryId', NEW."deliveryId",
        'distanceKm', ROUND(v_distance_km::numeric, 3),
        'thresholdKm', v_threshold_km
      );
      PERFORM hamui_create_notification(
        v_event_id,
        'business:' || NEW."businessId"::text,
        NULL,
        NEW."businessId"::text,
        'business',
        'partners',
        'order.delivery_near_business',
        'Delivery cerca del negocio',
        'El delivery esta por llegar para recoger el pedido.',
        'order',
        NEW.id::text,
        '/business-dashboard/orders/' || NEW.id::text,
        v_payload,
        true,
        'hamui.wav'
      );
      PERFORM hamui_create_notification(
        v_event_id,
        'cashier:' || NEW."businessId"::text,
        NULL,
        NEW."businessId"::text,
        'cashier',
        'cashier',
        'order.delivery_near_business',
        'Delivery cerca del negocio',
        'El delivery esta por llegar para recoger el pedido.',
        'order',
        NEW.id::text,
        '/cashier/orders',
        v_payload,
        true,
        'hamui.wav'
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.orders') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_delivery_near ON orders';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_delivery_near
      AFTER UPDATE OF "deliveryLatitude", "deliveryLongitude" ON orders
      FOR EACH ROW
      WHEN (
        NEW."deliveryLatitude" IS NOT NULL
        AND NEW."deliveryLongitude" IS NOT NULL
      )
      EXECUTE FUNCTION hamui_notify_delivery_near()
    $trigger$;
  END IF;
END;
$$;

-- Business approval alerts only represent a real pending state. Current
-- admin-created/approved businesses do not generate this notification.
CREATE OR REPLACE FUNCTION hamui_notify_business_pending_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_version text;
BEGIN
  IF NEW."isApproved" IS NOT FALSE THEN
    RETURN NEW;
  END IF;
  v_version := to_char(
    COALESCE(NEW."updatedAt", NEW."createdAt", NOW()) AT TIME ZONE 'UTC',
    'YYYYMMDDHH24MISSMS'
  );
  PERFORM hamui_create_notification(
    LEFT('business:' || NEW.id::text || ':approval_pending:' || v_version, 200),
    'role:admin',
    NULL,
    NEW.id::text,
    'admin',
    'admin',
    'admin.business_approval_pending',
    'Negocio pendiente de aprobacion',
    COALESCE(NULLIF(BTRIM(NEW.name), ''), 'Un negocio') ||
      ' requiere revision administrativa.',
    'business',
    NEW.id::text,
    '/admin/businesses/' || NEW.id::text || '/manage',
    jsonb_build_object(
      'businessId', NEW.id,
      'name', NEW.name,
      'category', NEW.category,
      'isApproved', NEW."isApproved",
      'isActive', NEW."isActive"
    ),
    true,
    'hamui.wav'
  );
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.businesses') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_business_pending_insert ON businesses';
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_business_pending_update ON businesses';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_business_pending_insert
      AFTER INSERT ON businesses
      FOR EACH ROW
      WHEN (NEW."isApproved" = false)
      EXECUTE FUNCTION hamui_notify_business_pending_approval()
    $trigger$;
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_business_pending_update
      AFTER UPDATE OF "isApproved" ON businesses
      FOR EACH ROW
      WHEN (
        OLD."isApproved" IS DISTINCT FROM NEW."isApproved"
        AND NEW."isApproved" = false
      )
      EXECUTE FUNCTION hamui_notify_business_pending_approval()
    $trigger$;
  END IF;
END;
$$;

-- An order entering dispute is the canonical persisted conflict signal. No
-- synthetic complaint is created because HAMUI has no backend complaint
-- aggregate yet.
CREATE OR REPLACE FUNCTION hamui_notify_admin_order_dispute()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM hamui_create_notification(
    LEFT('order:' || NEW.id::text || ':dispute_opened', 200),
    'role:admin',
    NULL,
    NEW."businessId"::text,
    'admin',
    'admin',
    'admin.order_dispute',
    'Pedido en disputa',
    'Un pedido requiere intervencion administrativa.',
    'order',
    NEW.id::text,
    '/admin/orders',
    jsonb_build_object(
      'orderId', NEW.id,
      'businessId', NEW."businessId",
      'userId', NEW."userId",
      'deliveryId', NEW."deliveryId",
      'workflowStatus', NEW."workflowStatus",
      'paymentStatus', NEW."paymentStatus"
    ),
    true,
    'hamui.wav'
  );
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.orders') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_admin_order_dispute ON orders';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_admin_order_dispute
      AFTER UPDATE OF "workflowStatus" ON orders
      FOR EACH ROW
      WHEN (
        OLD."workflowStatus" IS DISTINCT FROM NEW."workflowStatus"
        AND NEW."workflowStatus"::text = 'en_disputa'
      )
      EXECUTE FUNCTION hamui_notify_admin_order_dispute()
    $trigger$;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION hamui_notify_admin_critical_payment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text := NEW.status::text;
  v_body text;
BEGIN
  v_body := CASE v_status
    WHEN 'monto_incorrecto' THEN 'El monto reportado no coincide con el esperado.'
    WHEN 'comprobante_falso' THEN 'Un comprobante fue marcado como posiblemente falso.'
    WHEN 'duplicado' THEN 'Se detecto un comprobante de pago duplicado.'
    WHEN 'reembolso_pendiente' THEN 'Un pago necesita seguimiento de reembolso.'
    ELSE 'Un pago requiere intervencion administrativa.'
  END;
  PERFORM hamui_create_notification(
    LEFT('payment:' || NEW.id::text || ':critical:' || v_status, 200),
    'role:admin',
    NULL,
    NEW."businessId"::text,
    'admin',
    'admin',
    'admin.payment_critical',
    'Alerta critica de pago',
    v_body,
    'payment',
    NEW.id::text,
    '/admin/payments',
    jsonb_build_object(
      'paymentId', NEW.id,
      'orderId', NEW."orderId",
      'businessId', NEW."businessId",
      'userId', NEW."userId",
      'status', v_status,
      'expectedAmount', NEW."expectedAmount",
      'reportedAmount', NEW."reportedAmount"
    ),
    true,
    'hamui.wav'
  );
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.payment_transactions') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_hamui_admin_critical_payment ON payment_transactions';
    EXECUTE $trigger$
      CREATE TRIGGER trg_hamui_admin_critical_payment
      AFTER UPDATE OF status ON payment_transactions
      FOR EACH ROW
      WHEN (
        OLD.status IS DISTINCT FROM NEW.status
        AND NEW.status::text IN (
          'monto_incorrecto',
          'comprobante_falso',
          'duplicado',
          'reembolso_pendiente'
        )
      )
      EXECUTE FUNCTION hamui_notify_admin_critical_payment()
    $trigger$;
  END IF;
END;
$$;

-- One caller-wide sweep replaces one timer per promotion/story. A transaction
-- advisory lock prevents parallel gateway replicas from processing the same
-- batch. Rows already notified are excluded before LIMIT, so old rows cannot
-- starve later expiring resources. Warnings are intentionally silent.
CREATE OR REPLACE FUNCTION hamui_sweep_expiring_notifications(
  p_horizon_minutes integer DEFAULT 60,
  p_batch_size integer DEFAULT 100
) RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_horizon_minutes integer := LEAST(1440, GREATEST(5, p_horizon_minutes));
  v_batch_size integer := LEAST(500, GREATEST(1, p_batch_size));
  v_inserted integer := 0;
  v_id uuid;
  v_row record;
  v_event_id varchar(200);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('hamui_notification_expiry_sweep')) THEN
    RETURN 0;
  END IF;

  IF to_regclass('public.promotions') IS NOT NULL THEN
    FOR v_row IN EXECUTE format(
      $query$
        SELECT p.id, p."businessId", p.name, p.type::text AS type,
               p."endsAt", b.name AS business_name
        FROM promotions p
        JOIN businesses b ON b.id = p."businessId"
        WHERE p.status::text = 'active'
          AND p."endsAt" > NOW()
          AND p."endsAt" <= NOW() + make_interval(mins => %s)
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
        LIMIT %s
      $query$,
      v_horizon_minutes,
      v_batch_size
    )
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
      IF v_id IS NOT NULL THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;

  IF to_regclass('public.business_stories') IS NOT NULL
    AND v_inserted < v_batch_size
  THEN
    FOR v_row IN EXECUTE format(
      $query$
        SELECT s.id, s."businessId", s."branchId", s.title, s."expiresAt"
        FROM business_stories s
        JOIN businesses b ON b.id = s."businessId"
        WHERE s.status::text = 'active'
          AND s."expiresAt" > NOW()
          AND s."expiresAt" <= NOW() + make_interval(mins => %s)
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
        LIMIT %s
      $query$,
      v_horizon_minutes,
      v_batch_size - v_inserted
    )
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
      IF v_id IS NOT NULL THEN v_inserted := v_inserted + 1; END IF;
    END LOOP;
  END IF;

  RETURN v_inserted;
END;
$$;

-- These partial indexes support the two producer paths without changing the
-- hot location-update query. They are conditional so the migration remains
-- safe when a domain migration is deployed separately.
DO $$
BEGIN
  IF to_regclass('public.delivery_drivers') IS NOT NULL THEN
    EXECUTE $index$
      CREATE INDEX IF NOT EXISTS ix_delivery_drivers_notification_eligible
      ON delivery_drivers (zone, "lastSeenAt" DESC, id)
      WHERE status = 'active'
        AND "isActive" = true
        AND "isAvailable" = true
        AND "isVerified" = true
        AND "isConnected" = true
        AND "isBlocked" = false
    $index$;
  END IF;
  IF to_regclass('public.orders') IS NOT NULL THEN
    EXECUTE $index$
      CREATE INDEX IF NOT EXISTS ix_orders_delivery_notification_available
      ON orders ("businessZone", "businessConfirmedAt" DESC, id)
      WHERE "businessConfirmed" = true
        AND "deliveryId" IS NULL
        AND status IN ('pending', 'accepted')
    $index$;
  END IF;
END;
$$;

COMMIT;
