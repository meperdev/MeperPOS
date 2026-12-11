BEGIN;

-- S13 (suscripciones-cierre T9): every cash register belongs to one site of
-- its organization, and a sale records the register it was charged at.
--
-- Existing registers move to their organization's default site (no data
-- loss); an organization without a default site falls back to its earliest
-- site. An organization with no site at all keeps a NULL locationId and the
-- SET NOT NULL below fails loudly instead of stranding a register.
ALTER TABLE "CashRegister" ADD COLUMN "locationId" TEXT;

UPDATE "CashRegister"
SET "locationId" = (
    SELECT "id" FROM "Location"
    WHERE "organizationId" = "CashRegister"."organizationId" AND "isDefault" = true
)
WHERE "locationId" IS NULL;

UPDATE "CashRegister"
SET "locationId" = (
    SELECT "id" FROM "Location"
    WHERE "organizationId" = "CashRegister"."organizationId"
    ORDER BY "createdAt" ASC, "id" ASC
    LIMIT 1
)
WHERE "locationId" IS NULL;

ALTER TABLE "CashRegister" ALTER COLUMN "locationId" SET NOT NULL;

-- Legacy sales keep a NULL register: the column is nullable and only sales
-- made after this migration may record one.
ALTER TABLE "Sale" ADD COLUMN "cashRegisterId" TEXT;

DROP INDEX "CashRegister_organizationId_name_key";
CREATE UNIQUE INDEX "CashRegister_organizationId_locationId_name_key"
    ON "CashRegister"("organizationId", "locationId", "name");
CREATE INDEX "CashRegister_locationId_organizationId_idx"
    ON "CashRegister"("locationId", "organizationId");
CREATE UNIQUE INDEX "CashRegister_one_default_per_site_idx"
    ON "CashRegister"("organizationId", "locationId") WHERE "isDefault";
CREATE INDEX "Sale_organizationId_cashRegisterId_idx"
    ON "Sale"("organizationId", "cashRegisterId");

ALTER TABLE "CashRegister" ADD CONSTRAINT "CashRegister_locationId_organizationId_fkey"
    FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_cashRegisterId_fkey"
    FOREIGN KEY ("cashRegisterId") REFERENCES "CashRegister"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
