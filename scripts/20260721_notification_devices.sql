-- Device registrations used by the persistent notification outbox to deliver
-- data-only FCM messages. Safe to reapply after taking a normal DB backup.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS "pushAttemptedAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "pushDispatchedAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "pushAttempts" integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS ix_notifications_push_pending
  ON notifications ("pushAttemptedAt", "createdAt")
  WHERE "pushDispatchedAt" IS NULL;

CREATE TABLE IF NOT EXISTS notification_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tokenHash" char(64) NOT NULL,
  token varchar(4096) NOT NULL,
  "userId" varchar(128) NOT NULL,
  "appType" varchar(24) NOT NULL,
  platform varchar(16) NOT NULL,
  "recipientKeys" varchar[] NOT NULL,
  active boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_notification_devices_app_type CHECK (
    "appType" IN ('admin', 'partners', 'customer', 'delivery', 'cashier')
  ),
  CONSTRAINT ck_notification_devices_platform CHECK (
    platform IN ('android', 'ios', 'web')
  ),
  CONSTRAINT ck_notification_devices_recipient_keys CHECK (
    cardinality("recipientKeys") > 0
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_notification_devices_token_hash
  ON notification_devices ("tokenHash");
CREATE INDEX IF NOT EXISTS ix_notification_devices_user_app
  ON notification_devices ("userId", "appType");
CREATE INDEX IF NOT EXISTS ix_notification_devices_recipient_keys
  ON notification_devices USING gin ("recipientKeys")
  WHERE active = true;

COMMIT;
