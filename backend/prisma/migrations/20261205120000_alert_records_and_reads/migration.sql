-- Notifications kept on the server (S50): the history of what the bell showed
-- and each user's read marks. New tables only, no existing table is altered or
-- rewritten and nothing is backfilled: the history starts with the first scan.
CREATE TYPE "AlertCategory" AS ENUM ('billing', 'limits', 'stock', 'loans', 'tasks');

CREATE TABLE "AlertRecord" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "category" "AlertCategory" NOT NULL,
    "itemId" VARCHAR(64) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "detail" VARCHAR(200) NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "AlertRecord_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AlertHistoryState" (
    "organizationId" TEXT NOT NULL,
    "recordingSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AlertHistoryState_pkey" PRIMARY KEY ("organizationId")
);

CREATE TABLE "AlertReadMark" (
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "alertId" VARCHAR(64) NOT NULL,
    "revision" VARCHAR(64) NOT NULL,
    "members" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AlertReadMark_pkey" PRIMARY KEY ("organizationId", "userId", "alertId")
);

CREATE UNIQUE INDEX "AlertRecord_id_organizationId_key" ON "AlertRecord"("id", "organizationId");
CREATE INDEX "AlertRecord_organizationId_openedAt_id_idx" ON "AlertRecord"("organizationId", "openedAt", "id");
-- One open record per item: two processes scanning at once cannot both insert it.
CREATE UNIQUE INDEX "AlertRecord_one_open_per_item_idx"
    ON "AlertRecord"("organizationId", "category", "itemId") WHERE "resolvedAt" IS NULL;
CREATE INDEX "AlertReadMark_userId_idx" ON "AlertReadMark"("userId");

ALTER TABLE "AlertRecord" ADD CONSTRAINT "AlertRecord_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AlertHistoryState" ADD CONSTRAINT "AlertHistoryState_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AlertReadMark" ADD CONSTRAINT "AlertReadMark_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AlertReadMark" ADD CONSTRAINT "AlertReadMark_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
