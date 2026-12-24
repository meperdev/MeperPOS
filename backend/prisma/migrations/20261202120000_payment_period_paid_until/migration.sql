-- S3 (suscripciones-cierre T1): payments record the covered period and an
-- idempotency key; the organization records until when it has paid.
--
-- Existing PaymentRecord rows predate period/idempotency tracking, so their
-- new columns are backfilled from facts already on the row: periodStart is the
-- payment date, periodEnd is one month after it, and idempotencyKey is
-- 'legacy-' || id (unique, and outside the client-generated key space). These
-- backfilled values only satisfy NOT NULL/unique for historical rows; new
-- payments always supply a real period and key. No row is deleted.
-- Organization.paidUntil is intentionally NOT backfilled from legacy
-- payments: it stays NULL for existing organizations (legacy, pending the
-- operator), never derived from a backfilled period.
ALTER TABLE "Organization" ADD COLUMN "paidUntil" TIMESTAMP(3);

ALTER TABLE "PaymentRecord" ADD COLUMN "periodStart" TIMESTAMP(3);
ALTER TABLE "PaymentRecord" ADD COLUMN "periodEnd" TIMESTAMP(3);
ALTER TABLE "PaymentRecord" ADD COLUMN "idempotencyKey" TEXT;

UPDATE "PaymentRecord"
SET
  "periodStart" = "date",
  "periodEnd" = "date" + INTERVAL '1 month',
  "idempotencyKey" = 'legacy-' || "id"
WHERE "periodStart" IS NULL
   OR "periodEnd" IS NULL
   OR "idempotencyKey" IS NULL;

ALTER TABLE "PaymentRecord" ALTER COLUMN "periodStart" SET NOT NULL;
ALTER TABLE "PaymentRecord" ALTER COLUMN "periodEnd" SET NOT NULL;
ALTER TABLE "PaymentRecord" ALTER COLUMN "idempotencyKey" SET NOT NULL;

CREATE UNIQUE INDEX "PaymentRecord_organizationId_idempotencyKey_key"
    ON "PaymentRecord"("organizationId", "idempotencyKey");
