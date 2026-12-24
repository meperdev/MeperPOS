import { ForbiddenException } from '@nestjs/common';
import { PlanType, PrismaClient } from '@prisma/client';
import { CashRegistersService } from '../cash-registers/cash-registers.service';
import { PlanLimitService } from './plan-limits.service';

jest.setTimeout(30_000);

/**
 * S-05/S-06 against the real test database (meperpos_test via global setup).
 * BASIC allows exactly 2 active cash registers, which makes the race
 * observable with two concurrent creates and no seeding of 1000 rows.
 */
describe('Plan quotas — concurrency and cache invalidation (integration)', () => {
  let prisma: PrismaClient;
  let planLimits: PlanLimitService;
  let cashRegisters: CashRegistersService;
  let orgAId: string;
  let orgBId: string;
  let orgCId: string;

  beforeAll(async () => {
    prisma = new PrismaClient();
    planLimits = new PlanLimitService(prisma as never);
    cashRegisters = new CashRegistersService(
      prisma as never,
      planLimits as never,
    );

    const stamp = `${Date.now()}`;
    const [orgA, orgB, orgC] = await Promise.all(
      ['a', 'b', 'c'].map((suffix) =>
        prisma.organization.create({
          data: {
            name: `quota-concurrency ${suffix}`,
            slug: `quota-concurrency-${stamp}-${suffix}`,
            plan: PlanType.BASIC,
            active: true,
          },
        }),
      ),
    );
    orgAId = orgA.id;
    orgBId = orgB.id;
    orgCId = orgC.id;
  });

  // S13: registers belong to a site; each fixture org needs its default
  // site created (the database only provisions one lazily with the first
  // product, and these orgs have none).
  async function defaultSiteId(organizationId: string): Promise<string> {
    const site = await prisma.location.create({
      data: {
        organizationId,
        name: 'Sede principal',
        type: 'STORE',
        isDefault: true,
      },
      select: { id: true },
    });
    return site.id;
  }

  afterAll(async () => {
    const orgIds = [orgAId, orgBId, orgCId].filter(Boolean);
    if (orgIds.length > 0) {
      await prisma.cashRegister.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: orgIds } },
      });
    }
    await prisma.$disconnect();
  });

  it('normal create under quota still works (previous behaviour)', async () => {
    const siteCId = await defaultSiteId(orgCId);
    const created = await cashRegisters.create(
      { name: 'Caja unica', locationId: siteCId },
      orgCId,
    );

    expect(created.name).toBe('Caja unica');
    expect(created.organizationId).toBe(orgCId);
    await expect(
      planLimits.checkLimit('cashRegisters', orgCId),
    ).resolves.toMatchObject({ allowed: true, current: 1, limit: 2 });

    const second = await cashRegisters.create(
      { name: 'Caja segunda', locationId: siteCId },
      orgCId,
    );
    expect(second.name).toBe('Caja segunda');
    await expect(
      planLimits.checkLimit('cashRegisters', orgCId),
    ).resolves.toMatchObject({ allowed: false, current: 2, limit: 2 });
  });

  it('two concurrent creates at quota-1: exactly one succeeds (S-05)', async () => {
    const siteAId = await defaultSiteId(orgAId);
    await prisma.cashRegister.create({
      data: {
        name: 'Caja inicial',
        organizationId: orgAId,
        locationId: siteAId,
      },
    });
    const results = await Promise.allSettled([
      cashRegisters.create(
        { name: 'Caja concurrente 1', locationId: siteAId },
        orgAId,
      ),
      cashRegisters.create(
        { name: 'Caja concurrente 2', locationId: siteAId },
        orgAId,
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ForbiddenException);

    const active = await prisma.cashRegister.count({
      where: { organizationId: orgAId, active: true },
    });
    expect(active).toBe(2);
  });

  it('removing a cash register frees the quota immediately, without waiting for the 60s cache (S-06)', async () => {
    const siteBId = await defaultSiteId(orgBId);
    const seeded = await prisma.cashRegister.create({
      data: {
        name: 'Caja a retirar',
        organizationId: orgBId,
        locationId: siteBId,
      },
    });
    await prisma.cashRegister.create({
      data: {
        name: 'Caja que queda',
        organizationId: orgBId,
        locationId: siteBId,
      },
    });

    // Prime the per-process cache at the BASIC limit.
    await expect(
      planLimits.checkLimit('cashRegisters', orgBId),
    ).resolves.toMatchObject({ allowed: false, current: 2, limit: 2 });

    await cashRegisters.remove(seeded.id, orgBId);

    await expect(
      planLimits.checkLimit('cashRegisters', orgBId),
    ).resolves.toMatchObject({ allowed: true, current: 1, limit: 2 });

    const created = await cashRegisters.create(
      { name: 'Caja repuesta', locationId: siteBId },
      orgBId,
    );
    expect(created.name).toBe('Caja repuesta');
  });
});
