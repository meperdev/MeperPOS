import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

jest.setTimeout(30_000);

/**
 * S13 migration against the real test database: the migration SQL is
 * replayed over old-shape tables in a scratch schema, so the backfill is
 * proven executed, not just declared. Existing registers move to their
 * organization's default site (else its earliest site); afterwards the
 * column is NOT NULL, names are unique per site, a site holds one default
 * register, and Sale.cashRegisterId is a nullable FK to CashRegister.
 */
const migrationSql = readFileSync(
  resolve(
    __dirname,
    '../../prisma/migrations/20261204120000_cash_register_site/migration.sql',
  ),
  'utf8',
);

describe('Cash register site migration (executed SQL, scratch schema)', () => {
  const schema = `s13_mig_${randomUUID().replace(/-/g, '')}`;
  const org1 = randomUUID();
  const org2 = randomUUID();
  const defaultSite = randomUUID();
  const olderSite = randomUUID();
  const onlySite = randomUUID();
  const register1 = randomUUID();
  const register2 = randomUUID();
  let prisma: PrismaClient;

  const q = `"${schema}"`;

  beforeAll(async () => {
    prisma = new PrismaClient();
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);

    // Old-shape tables (pre-migration), then the migration file itself,
    // executed statement by statement on the scratch search_path.
    const statements = migrationSql
      .split('\n')
      .filter((line) => !/^(BEGIN|COMMIT);?$/.test(line.trim()))
      .join('\n')
      .split(/;\s*\n/)
      .map((statement) => statement.trim())
      .filter(Boolean);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRawUnsafe(`
        CREATE TABLE "Organization" ("id" TEXT PRIMARY KEY)
      `);
      await tx.$executeRawUnsafe(`
        CREATE TABLE "Location" (
          "id" TEXT PRIMARY KEY,
          "organizationId" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "isDefault" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT "Location_id_organizationId_key" UNIQUE ("id", "organizationId")
        )
      `);
      await tx.$executeRawUnsafe(`
        CREATE TABLE "CashRegister" (
          "id" TEXT PRIMARY KEY,
          "organizationId" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "isDefault" BOOLEAN NOT NULL DEFAULT false,
          "active" BOOLEAN NOT NULL DEFAULT true,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      // Prisma's @@unique is an index, not a constraint — as in production.
      await tx.$executeRawUnsafe(
        `CREATE UNIQUE INDEX "CashRegister_organizationId_name_key" ON "CashRegister"("organizationId", "name")`,
      );
      await tx.$executeRawUnsafe(`
        CREATE TABLE "Sale" (
          "id" TEXT PRIMARY KEY,
          "organizationId" TEXT NOT NULL
        )
      `);
      await tx.$executeRawUnsafe(
        `INSERT INTO "Organization" VALUES ('${org1}'), ('${org2}')`,
      );
      // org1: an older non-default site and a newer default site; the
      // backfill must prefer the default, not the earliest.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Location" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${olderSite}', '${org1}', 'Antigua', false, '2026-01-01T00:00:00Z')`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "Location" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${defaultSite}', '${org1}', 'Principal', true, '2026-02-01T00:00:00Z')`,
      );
      // org2: no default site at all — the fallback is its only site.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Location" ("id", "organizationId", "name", "isDefault")
         VALUES ('${onlySite}', '${org2}', 'Única', false)`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "CashRegister" ("id", "organizationId", "name", "isDefault")
         VALUES ('${register1}', '${org1}', 'Caja Principal', true),
                ('${register2}', '${org2}', 'Caja Única', true)`,
      );

      for (const statement of statements) {
        await tx.$executeRawUnsafe(statement);
      }
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await prisma.$disconnect();
    }
  });

  it('backfills each register onto its organization default site, falling back to the earliest site', async () => {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ id: string; locationId: string }>
    >(`SELECT "id", "locationId" FROM ${q}."CashRegister" ORDER BY "id"`);
    const byId = new Map(rows.map((row) => [row.id, row.locationId]));
    expect(byId.get(register1)).toBe(defaultSite);
    expect(byId.get(register2)).toBe(onlySite);
  });

  it('refuses a register without a site (NOT NULL)', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name")
         VALUES ('${randomUUID()}', '${org1}', 'Sin sede')`,
      ),
    ).rejects.toThrow();
  });

  it('allows the same name on another site but not twice on one site', async () => {
    const mirrorId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name", "locationId")
       VALUES ('${mirrorId}', '${org1}', 'Caja Principal', '${olderSite}')`,
    );
    try {
      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name", "locationId")
           VALUES ('${randomUUID()}', '${org1}', 'Caja Principal', '${olderSite}')`,
        ),
      ).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(
        `DELETE FROM ${q}."CashRegister" WHERE "id" = '${mirrorId}'`,
      );
    }
  });

  it('allows one default register per site, not two', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name", "locationId", "isDefault")
         VALUES ('${randomUUID()}', '${org1}', 'Segunda principal', '${defaultSite}', true)`,
      ),
    ).rejects.toThrow();
    const otherDefaultId = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name", "locationId", "isDefault")
       VALUES ('${otherDefaultId}', '${org1}', 'Principal de la antigua', '${olderSite}', true)`,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM ${q}."CashRegister" WHERE "id" = '${otherDefaultId}'`,
    );
  });

  it('refuses a register whose site belongs to another organization (composite FK)', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO ${q}."CashRegister" ("id", "organizationId", "name", "locationId")
         VALUES ('${randomUUID()}', '${org1}', 'Cruzada', '${onlySite}')`,
      ),
    ).rejects.toThrow();
  });

  it('records a nullable register FK on Sale and refuses a dangling one', async () => {
    const legacySale = randomUUID();
    const chargedSale = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${q}."Sale" ("id", "organizationId", "cashRegisterId")
       VALUES ('${legacySale}', '${org1}', NULL), ('${chargedSale}', '${org1}', '${register1}')`,
    );
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO ${q}."Sale" ("id", "organizationId", "cashRegisterId")
         VALUES ('${randomUUID()}', '${org1}', '${randomUUID()}')`,
      ),
    ).rejects.toThrow();
  });
});
