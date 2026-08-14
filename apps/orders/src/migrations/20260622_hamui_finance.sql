-- Producción: ejecutar dentro de una transacción antes de desplegar orders.
-- Desarrollo usa synchronize=true y crea el mismo esquema desde las entidades.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount double precision NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "frozenAt" timestamp NULL;

CREATE TABLE IF NOT EXISTS hamui_qr_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "displayName" varchar NOT NULL,
  "qrImageUrl" text NOT NULL, instructions text NOT NULL DEFAULT '',
  "isActive" boolean NOT NULL DEFAULT true, "createdBy" varchar NOT NULL,
  "updatedBy" varchar NULL, "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "orderId" varchar NOT NULL UNIQUE,
  "businessId" varchar NOT NULL, "userId" varchar NOT NULL, "orderCode" varchar NOT NULL UNIQUE,
  "expectedAmount" double precision NOT NULL, "reportedAmount" double precision NULL,
  subtotal double precision NOT NULL DEFAULT 0, "deliveryFee" double precision NOT NULL DEFAULT 0,
  "platformCommission" double precision NOT NULL DEFAULT 0, discount double precision NOT NULL DEFAULT 0,
  summary text NOT NULL DEFAULT '', status varchar NOT NULL DEFAULT 'pendiente', "qrConfigId" varchar NULL,
  "reviewedBy" varchar NULL, "reviewedAt" timestamp NULL, "reviewNote" text NULL,
  "expiresAt" timestamp NULL, "createdAt" timestamp NOT NULL DEFAULT now(), "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "paymentTransactionId" varchar NOT NULL,
  "orderId" varchar NOT NULL, "uploadedBy" varchar NOT NULL, "proofImageUrl" text NOT NULL,
  "paymentReference" varchar NULL, "reportedAmount" double precision NULL,
  status varchar NOT NULL DEFAULT 'submitted', "createdAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("paymentTransactionId", "proofImageUrl")
);

CREATE TABLE IF NOT EXISTS payout_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerType" varchar NOT NULL, "ownerId" varchar NOT NULL,
  "destinationName" varchar NOT NULL, "qrImageUrl" text NULL, "accountNumber" varchar NULL,
  "bankName" varchar NULL, status varchar NOT NULL DEFAULT 'pendiente_aprobacion', "createdBy" varchar NOT NULL,
  "approvedBy" varchar NULL, "approvedAt" timestamp NULL, "rejectionReason" text NULL,
  "createdAt" timestamp NOT NULL DEFAULT now(), "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payout_method_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "payoutMethodId" varchar NOT NULL,
  "ownerType" varchar NOT NULL, "ownerId" varchar NOT NULL, "changedBy" varchar NOT NULL,
  "previousValue" jsonb NULL, "newValue" jsonb NOT NULL, "approvalStatus" varchar NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS internal_balance_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerType" varchar NOT NULL, "ownerId" varchar NOT NULL,
  "pendingBalance" double precision NOT NULL DEFAULT 0, "availableBalance" double precision NOT NULL DEFAULT 0,
  "heldBalance" double precision NOT NULL DEFAULT 0, "withdrawnBalance" double precision NOT NULL DEFAULT 0,
  "createdAt" timestamp NOT NULL DEFAULT now(), "updatedAt" timestamp NOT NULL DEFAULT now(),
  UNIQUE ("ownerType", "ownerId"),
  CHECK ("pendingBalance" >= 0 AND "availableBalance" >= 0 AND "heldBalance" >= 0 AND "withdrawnBalance" >= 0)
);

CREATE TABLE IF NOT EXISTS balance_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "idempotencyKey" varchar NOT NULL UNIQUE,
  "ownerType" varchar NOT NULL, "ownerId" varchar NOT NULL, "orderId" varchar NULL,
  "withdrawalId" varchar NULL, amount double precision NOT NULL CHECK (amount >= 0), type varchar NOT NULL,
  status varchar NOT NULL DEFAULT 'completed', description text NOT NULL, "createdBy" varchar NOT NULL,
  metadata jsonb NULL, "createdAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerType" varchar NOT NULL, "ownerId" varchar NOT NULL,
  amount double precision NOT NULL CHECK (amount > 0), "payoutMethodId" varchar NOT NULL,
  "destinationName" varchar NOT NULL, reason varchar NOT NULL DEFAULT 'Retiro de ganancias por pedidos finalizados',
  note text NULL, status varchar NOT NULL DEFAULT 'pendiente', "requestedBy" varchar NOT NULL,
  "approvedBy" varchar NULL, "paidBy" varchar NULL, "proofImageUrl" text NULL,
  "paymentReference" varchar NULL, "rejectedReason" text NULL, "createdAt" timestamp NOT NULL DEFAULT now(),
  "approvedAt" timestamp NULL, "paidAt" timestamp NULL, "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS withdrawal_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "withdrawalId" varchar NOT NULL,
  "proofImageUrl" text NOT NULL, "paymentReference" varchar NULL, "uploadedBy" varchar NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_review ON payment_transactions(status, "businessId");
CREATE INDEX IF NOT EXISTS idx_balance_movements_owner ON balance_movements("ownerType", "ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawal_requests(status, "createdAt");
