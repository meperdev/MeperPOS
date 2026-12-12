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
 * An organization with two legacy default registers keeps the earliest
 * one as default (the rest are demoted, never deleted) so creating the
 * one-default-per-site index cannot abort the migration (S14); with equal
 * createdAt values the smallest id is the survivor (S15).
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
  const org3 = randomUUID();
  const org4 = randomUUID();
  const defaultSite = randomUUID();
  const olderSite = randomUUID();
  const onlySite = randomUUID();
  const duplicateDefaultSite = randomUUID();
  const tieBreakSite = randomUUID();
  const register1 = randomUUID();
  const register2 = randomUUID();
  // Id order is the reverse of createdAt order on purpose: the survivor
  // must be picked by createdAt first, with id only as the tie-break (S14).
  const duplicateEarlyRegister = '00000000-0000-4000-8000-000000000002';
  const duplicateLateRegister = '00000000-0000-4000-8000-000000000001';
  // S15: equal createdAt — the smallest id must survive, and the larger id
  // is inserted first below so insertion order cannot masquerade as the
  // id tie-break.
  const tieBreakSmallRegister = '00000000-0000-4000-8000-000000000011';
  const tieBreakLargeRegister = '00000000-0000-4000-8000-000000000012';
  let prisma: PrismaClient;

  const q = `"${schema}"`;

  beforeAll(async () => {
    prisma = new PrismaClient();
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);

    // Old-shape tables (pre-migration), then the migration file itself,
    // executed statement by statement on the scratch search_path.
    //
    // Reconstructing executable statements from the raw file rests on two
    // assumptions (S16) — keep them true when editing the migration:
    //
    // Execution constraint: the statements run inside the `$transaction`
    // below, which is already open, so the file's whole-line `BEGIN;` /
    // `COMMIT;` are stripped. Executing them would clash with Prisma's
    // transaction (and `COMMIT` would end the setup transaction early,
    // losing the `SET LOCAL search_path` scope and the all-or-nothing
    // scratch setup); the outer transaction supplies the atomicity the
    // migration's own BEGIN/COMMIT would have in production.
    //
    // Parser assumptions: splitting on /;\s*\n/ treats a semicolon at
    // end-of-line as a statement terminator. That holds only while every
    // statement ends that way and no string literal, comment, or
    // procedural block contains a ";" followed by a newline (or a
    // whole-line BEGIN;/COMMIT;). The current migration satisfies this;
    // a future body with such content needs a real SQL parser here, not a
    // wider regex. Leading `--` comments stay attached to the statement
    // they precede and are accepted by PostgreSQL as-is.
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
        `INSERT INTO "Organization" VALUES ('${org1}'), ('${org2}'), ('${org3}'), ('${org4}')`,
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
      // org3 (S14): two legacy default registers on its default site.
      // The early one must survive as the single default.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Location" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${duplicateDefaultSite}', '${org3}', 'Principal', true, '2026-01-01T00:00:00Z')`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "CashRegister" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${duplicateEarlyRegister}', '${org3}', 'Caja Temprana', true, '2026-01-01T00:00:00Z'),
                ('${duplicateLateRegister}', '${org3}', 'Caja Tardía', true, '2026-02-01T00:00:00Z')`,
      );
      // org4 (S15): two legacy default registers with identical createdAt;
      // the larger id is inserted first.
      await tx.$executeRawUnsafe(
        `INSERT INTO "Location" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${tieBreakSite}', '${org4}', 'Principal', true, '2026-01-01T00:00:00Z')`,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "CashRegister" ("id", "organizationId", "name", "isDefault", "createdAt")
         VALUES ('${tieBreakLargeRegister}', '${org4}', 'Caja Id Mayor', true, '2026-03-01T00:00:00Z'),
                ('${tieBreakSmallRegister}', '${org4}', 'Caja Id Menor', true, '2026-03-01T00:00:00Z')`,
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

  it('keeps only the earliest duplicate default per site and deletes none (S14)', async () => {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ id: string; locationId: string; isDefault: boolean }>
    >(
      `SELECT "id", "locationId", "isDefault" FROM ${q}."CashRegister" WHERE "organizationId" = '${org3}' ORDER BY "id"`,
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.locationId === duplicateDefaultSite)).toBe(
      true,
    );
    const defaults = rows.filter((row) => row.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.id).toBe(duplicateEarlyRegister);
    expect(
      rows.find((row) => row.id === duplicateLateRegister)?.isDefault,
    ).toBe(false);
  });

  it('keeps the smallest id when duplicate defaults share createdAt and deletes none (S15)', async () => {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ id: string; locationId: string; isDefault: boolean }>
    >(
      `SELECT "id", "locationId", "isDefault" FROM ${q}."CashRegister" WHERE "organizationId" = '${org4}' ORDER BY "id"`,
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.locationId === tieBreakSite)).toBe(true);
    const defaults = rows.filter((row) => row.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.id).toBe(tieBreakSmallRegister);
    expect(
      rows.find((row) => row.id === tieBreakLargeRegister)?.isDefault,
    ).toBe(false);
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
