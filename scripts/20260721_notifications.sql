-- Persistent HAMUI notification center and at-most-once realtime outbox.
-- Idempotent: safe to apply more than once after taking a normal DB backup.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "eventId" varchar(200) NOT NULL,
  "recipientKey" varchar(220) NOT NULL,
  "recipientUserId" varchar(128) NULL,
  "businessId" varchar(128) NULL,
  "recipientRole" varchar(40) NULL,
  "appType" varchar(24) NOT NULL,
  type varchar(100) NOT NULL,
  title varchar(180) NOT NULL,
  body text NOT NULL,
  "resourceType" varchar(60) NULL,
  "resourceId" varchar(128) NULL,
  route text NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  "playSound" boolean NOT NULL DEFAULT true,
  sound varchar(32) NULL,
  "readAt" timestamptz NULL,
  "realtimeEmittedAt" timestamptz NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_notifications_hamui_sound CHECK (
    ("playSound" = true AND sound = 'hamui.wav')
    OR ("playSound" = false AND sound IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_notifications_event_recipient
  ON notifications ("eventId", "recipientKey");
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_created
  ON notifications ("recipientKey", "createdAt" DESC, id DESC);
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_unread
  ON notifications ("recipientKey", "createdAt" DESC)
  WHERE "readAt" IS NULL;
CREATE INDEX IF NOT EXISTS ix_notifications_recipient_user
  ON notifications ("recipientUserId", "createdAt" DESC)
  WHERE "recipientUserId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_notifications_business
  ON notifications ("businessId", "createdAt" DESC)
  WHERE "businessId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_notifications_event
  ON notifications ("eventId");
CREATE INDEX IF NOT EXISTS ix_notifications_resource
  ON notifications ("resourceType", "resourceId", "createdAt" DESC);

-- Repair routes written by an earlier revision of this idempotent migration.
UPDATE notifications
SET route = '/cashier/orders'
WHERE "appType" = 'cashier'
  AND route LIKE '/business-dashboard/orders/%';
UPDATE notifications
SET route = '/admin/uncovered-demand'
WHERE "appType" = 'admin'
  AND "resourceType" = 'quotation'
  AND route LIKE '/admin/quotation-requests/%';

-- The unique constraint is the persistent dedupe gate. pg_notify is executed
-- only for a row that won the insert, so retries never produce another sound.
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
AS $$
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
    LEFT(BTRIM(p_event_id), 200), LEFT(BTRIM(p_recipient_key), 220),
    NULLIF(LEFT(BTRIM(p_recipient_user_id), 128), ''),
    NULLIF(LEFT(BTRIM(p_business_id), 128), ''),
    NULLIF(LEFT(BTRIM(p_recipient_role), 40), ''),
    LEFT(BTRIM(p_app_type), 24), LEFT(BTRIM(p_type), 100),
    LEFT(BTRIM(p_title), 180), p_body, NULLIF(LEFT(BTRIM(p_resource_type), 60), ''),
    NULLIF(LEFT(BTRIM(p_resource_id), 128), ''), p_route,
    COALESCE(p_payload, '{}'::jsonb), v_play_sound,
    CASE WHEN v_play_sound THEN 'hamui.wav' ELSE NULL END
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
$$;

-- Order events are already the canonical audit stream. This trigger turns a
-- meaningful transition into scoped notifications without adding a second
-- emitter to each controller/service method.
CREATE OR REPLACE FUNCTION hamui_notify_order_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order record;
  v_event_id varchar(200);
  v_type varchar(100);
  v_version text;
  v_payload jsonb;
  v_customer_title varchar(180);
  v_customer_body text;
  v_business_title varchar(180);
  v_business_body text;
  v_delivery_title varchar(180);
  v_delivery_body text;
  v_delivery_id varchar(128);
BEGIN
  SELECT * INTO v_order FROM orders WHERE id::text = NEW."orderId"::text;
  IF NOT FOUND THEN RETURN NEW; END IF;

  v_version := COALESCE(
    NULLIF(NEW."workflowStatus", ''),
    NULLIF(v_order."workflowStatus"::text, ''),
    LOWER(NEW."actionType")
  );
  v_event_id := LEFT(
    'order:' || NEW."orderId" || ':' || LOWER(NEW."actionType") || ':' || v_version,
    200
  );
  v_delivery_id := NULLIF(
    COALESCE(NEW."deliveryId", v_order."deliveryId", ''),
    ''
  );
  IF NEW."actionType" = 'DELIVERY_ASSIGNED' AND v_delivery_id IS NOT NULL THEN
    v_event_id := LEFT(v_event_id || ':' || v_delivery_id, 200);
  END IF;
  v_type := LEFT('order.' || LOWER(NEW."actionType"), 100);
  v_payload := jsonb_build_object(
    'orderId', NEW."orderId",
    'actionType', NEW."actionType",
    'workflowStatus', v_version,
    'status', v_order.status,
    'businessId', v_order."businessId",
    'deliveryId', v_delivery_id
  );

  CASE NEW."actionType"
    WHEN 'BUSINESS_CONFIRMED' THEN
      v_customer_title := 'Pedido confirmado';
      v_customer_body := 'El negocio confirmó tu pedido.';
    WHEN 'BUSINESS_REJECTED' THEN
      v_customer_title := 'Pedido rechazado';
      v_customer_body := 'El negocio no pudo aceptar tu pedido.';
    WHEN 'PREPARING' THEN
      v_customer_title := 'Pedido en preparación';
      v_customer_body := 'El negocio ya está preparando tu pedido.';
    WHEN 'READY_FOR_PICKUP' THEN
      v_customer_title := 'Pedido listo';
      v_customer_body := 'Tu pedido está listo para el siguiente paso.';
      v_delivery_title := 'Pedido listo para recoger';
      v_delivery_body := 'El negocio terminó de preparar el pedido.';
    WHEN 'DELIVERY_ASSIGNED' THEN
      v_customer_title := 'Delivery asignado';
      v_customer_body := 'Ya asignamos un delivery a tu pedido.';
      v_business_title := 'Delivery asignado';
      v_business_body := 'Un delivery fue asignado al pedido.';
      v_delivery_title := 'Nuevo pedido asignado';
      v_delivery_body := 'Tienes un pedido para recoger.';
    WHEN 'PICKED_UP' THEN
      v_customer_title := 'Pedido recogido';
      v_customer_body := 'El delivery ya recogió tu pedido.';
      v_business_title := 'Pedido entregado al delivery';
      v_business_body := 'El delivery recogió el pedido.';
    WHEN 'COMPLETED' THEN
      v_customer_title := 'Pedido entregado';
      v_customer_body := 'Tu pedido fue entregado correctamente.';
      v_business_title := 'Pedido completado';
      v_business_body := 'El pedido fue entregado al cliente.';
      v_delivery_title := 'Entrega confirmada';
      v_delivery_body := 'La entrega quedó confirmada.';
    WHEN 'CUSTOMER_PICKUP_CONFIRMED' THEN
      v_customer_title := 'Recojo confirmado';
      v_customer_body := 'El recojo de tu pedido quedó confirmado.';
      v_business_title := 'Recojo completado';
      v_business_body := 'El cliente confirmó el recojo del pedido.';
    WHEN 'ORDER_CANCELLED' THEN
      v_customer_title := 'Pedido cancelado';
      v_customer_body := 'El pedido fue cancelado.';
      v_business_title := 'Pedido cancelado';
      v_business_body := 'El pedido fue cancelado.';
      v_delivery_title := 'Pedido cancelado';
      v_delivery_body := 'El pedido asignado fue cancelado.';
    WHEN 'CASH_PAYMENT_RECEIVED' THEN
      v_customer_title := 'Pago confirmado';
      v_customer_body := 'El pago de tu pedido quedó confirmado.';
      v_business_title := 'Pago en efectivo confirmado';
      v_business_body := 'Se confirmó el pago en efectivo del pedido.';
      v_delivery_title := 'Pago confirmado';
      v_delivery_body := 'Se confirmó el pago relacionado con la entrega.';
    WHEN 'ORDER_CREATED' THEN
      v_business_title := 'Nuevo pedido';
      v_business_body := 'Ingresó un nuevo pedido que requiere atención.';
    WHEN 'ORDER_CREATED_FROM_QUOTATION' THEN
      v_business_title := 'Nuevo pedido de una oferta';
      v_business_body := 'Una oferta aceptada se convirtió en pedido.';
    ELSE
      RETURN NEW;
  END CASE;

  IF v_customer_title IS NOT NULL
     AND NULLIF(BTRIM(v_order."userId"), '') IS NOT NULL THEN
    PERFORM hamui_create_notification(
      v_event_id, 'user:' || v_order."userId", v_order."userId", NULL,
      'user', 'customer', v_type, v_customer_title, v_customer_body,
      'order', NEW."orderId", '/order/' || NEW."orderId", v_payload,
      true, 'hamui.wav'
    );
  END IF;

  IF v_business_title IS NOT NULL
     AND NULLIF(BTRIM(v_order."businessId"), '') IS NOT NULL THEN
    PERFORM hamui_create_notification(
      v_event_id, 'business:' || v_order."businessId", NULL,
      v_order."businessId", 'business', 'partners', v_type,
      v_business_title, v_business_body, 'order', NEW."orderId",
      '/business-dashboard/orders/' || NEW."orderId", v_payload,
      true, 'hamui.wav'
    );
    PERFORM hamui_create_notification(
      v_event_id, 'cashier:' || v_order."businessId", NULL,
      v_order."businessId", 'cashier', 'cashier', v_type,
      v_business_title, v_business_body, 'order', NEW."orderId",
      '/cashier/orders', v_payload,
      true, 'hamui.wav'
    );
  END IF;

  IF v_delivery_title IS NOT NULL AND v_delivery_id IS NOT NULL THEN
    PERFORM hamui_create_notification(
      v_event_id, 'delivery:' || v_delivery_id, NULL, NULL,
      'delivery', 'delivery', v_type, v_delivery_title, v_delivery_body,
      'order', NEW."orderId", '/delivery/orders/' || NEW."orderId",
      v_payload, true, 'hamui.wav'
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hamui_order_event_notification ON order_events;
CREATE TRIGGER trg_hamui_order_event_notification
AFTER INSERT ON order_events
FOR EACH ROW EXECUTE FUNCTION hamui_notify_order_event();

COMMIT;
