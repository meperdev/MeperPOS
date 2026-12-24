import { ConflictException, ForbiddenException } from '@nestjs/common';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { CashRegistersService } from '../cash-registers/cash-registers.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { AdminService } from './admin.service';

jest.setTimeout(30_000);

/**
 * S5/S-07 downgrade and S4 member quota against the real test database
 * (meperpos_test via global setup), driven through the services the way
 * `plan-limits.quota-concurrency.int.spec.ts` drives CashRegistersService.
 * BASIC allows exactly 2 active cash registers and 5 users, which makes the
 * downgrade and the full-quota duplicate observable without seeding 100 rows.
 */
describe('Plan downgrade and member quota (integration)', () => {
  let prisma: PrismaClient;
  let planLimits: PlanLimitService;
  let cashRegisters: CashRegistersService;
  let adminService: AdminService;

  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

  async function createOrg(plan: PlanType, suffix: string): Promise<string> {
    const org = await prisma.organization.create({
      data: {
        name: `plan-downgrade ${suffix}`,
        slug: `plan-downgrade-${stamp}-${suffix}`,
        plan,
        active: true,
      },
    });
    orgIds.push(org.id);
    return org.id;
  }

  // S13: registers belong to a site; each fixture org needs its default
  // site created (the database only provisions one lazily with the first
  // product, and these orgs have none).
  const defaultSiteIds = new Map<string, string>();
  async function defaultSiteId(organizationId: string): Promise<string> {
    const cached = defaultSiteIds.get(organizationId);
    if (cached) return cached;
    const site = await prisma.location.create({
      data: {
        organizationId,
        name: 'Sede principal',
        type: 'STORE',
        isDefault: true,
      },
      select: { id: true },
    });
    defaultSiteIds.set(organizationId, site.id);
    return site.id;
  }

  async function createRegister(
    organizationId: string,
    name: string,
    createdAt: string,
    isDefault = false,
    locationId?: string,
  ) {
    return prisma.cashRegister.create({
      data: {
        organizationId,
        locationId: locationId ?? (await defaultSiteId(organizationId)),
        name,
        isDefault,
        createdAt: new Date(createdAt),
      },
    });
  }

  const activeRegisterIds = async (organizationId: string) =>
    (
      await prisma.cashRegister.findMany({
        where: { organizationId, active: true },
        select: { id: true },
      })
    ).map((register) => register.id);

  beforeAll(async () => {
    prisma = new PrismaClient();
    planLimits = new PlanLimitService(prisma as never);
    cashRegisters = new CashRegistersService(
      prisma as never,
      planLimits as never,
    );
    adminService = new AdminService(
      prisma as never,
      {
        revokeOrganizationTokens: jest.fn().mockResolvedValue(undefined),
      } as never,
      planLimits as never,
      {
        enabledModulesByOrganization: jest.fn().mockResolvedValue(new Map()),
      } as never,
    );
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({
        where: { id: { in: orgIds } },
      });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it('deactivates the excess registers even when the cached register count is stale (S5)', async () => {
    const orgId = await createOrg(PlanType.PRO, 'stale-cache');
    const defaultRegister = await createRegister(
      orgId,
      'Caja principal',
      '2026-01-01T00:00:00Z',
      true,
    );

    // Prime this process's 60s cache at 1 active register, then add two more
    // without invalidation — as another process (or a create racing the
    // downgrade) would. The cached count is now stale at 1.
    await expect(planLimits.count('cashRegisters', orgId)).resolves.toBe(1);
    const second = await createRegister(
      orgId,
      'Caja segunda',
      '2026-01-02T00:00:00Z',
    );
    const third = await createRegister(
      orgId,
      'Caja tercera',
      '2026-01-03T00:00:00Z',
    );
    await expect(planLimits.count('cashRegisters', orgId)).resolves.toBe(1);

    const updated = await adminService.updatePlan(orgId, {
      plan: PlanType.BASIC,
    });

    expect(updated.plan).toBe(PlanType.BASIC);
    // BASIC keeps 2 registers: the default and the oldest of the rest.
    expect(await activeRegisterIds(orgId)).toEqual([
      defaultRegister.id,
      second.id,
    ]);

    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { settings: true },
    });
    const flags = (
      org?.settings as {
        downgradeFlags?: { cashRegistersDisabled?: string[] };
      } | null
    )?.downgradeFlags;
    expect(flags?.cashRegistersDisabled).toEqual([third.id]);
    // The cache is invalidated after commit, so the count is truthful again.
    await expect(planLimits.count('cashRegisters', orgId)).resolves.toBe(2);
  });

  it('ends with exactly the kept registers active when a register is created concurrently with the downgrade (S5)', async () => {
    const orgId = await createOrg(PlanType.PRO, 'concurrent-create');
    const defaultRegister = await createRegister(
      orgId,
      'Caja principal',
      '2026-01-01T00:00:00Z',
      true,
    );
    const secondRegister = await createRegister(
      orgId,
      'Caja segunda',
      '2026-01-02T00:00:00Z',
    );

    const [downgrade, create] = await Promise.allSettled([
      adminService.updatePlan(orgId, { plan: PlanType.BASIC }),
      cashRegisters.create(
        {
          name: 'Caja concurrente',
          locationId: await defaultSiteId(orgId),
        },
        orgId,
      ),
    ]);

    // The downgrade itself must land; the create may either have committed
    // under PRO and been deactivated by the downgrade, or waited out the
    // plan-limit lock and been rejected under BASIC.
    expect(downgrade.status).toBe('fulfilled');
    if (create.status === 'rejected') {
      // The only legitimate rejection is the BASIC plan-limit 403 the
      // create meets after waiting out the downgrade's lock (S16 test
      // gap): not any truthy failure.
      expect(create.reason).toBeInstanceOf(ForbiddenException);
      expect((create.reason as ForbiddenException).getResponse()).toMatchObject(
        {
          message: 'Plan limit exceeded for cashRegisters',
          limit: 2,
          current: 2,
          exceeded: true,
          type: 'cashRegisters',
        },
      );
    }

    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { plan: true },
    });
    expect(org?.plan).toBe(PlanType.BASIC);
    // BASIC keeps 2 registers, so the concurrent create (a third) must not
    // survive the downgrade either way it raced.
    expect(await activeRegisterIds(orgId)).toEqual([
      defaultRegister.id,
      secondRegister.id,
    ]);
  });

  it('answers ConflictException for a duplicate member even at full user quota (S4)', async () => {
    const orgId = await createOrg(PlanType.BASIC, 'full-quota-member');

    // BASIC allows 5 users: fill the org, keeping the first member's email.
    let existingEmail = '';
    for (let index = 0; index < 5; index += 1) {
      const user = await prisma.user.create({
        data: {
          name: `Downgrade member ${index}`,
          email: `plan-downgrade-${stamp}-member-${index}@example.test`,
          password: 'not-a-login-credential',
        },
      });
      userIds.push(user.id);
      if (index === 0) {
        existingEmail = user.email;
      }
      await prisma.organizationUser.create({
        data: {
          userId: user.id,
          organizationId: orgId,
          role: OrgRole.CASHIER,
        },
      });
    }

    await expect(
      adminService.addOrganizationMember(orgId, {
        email: existingEmail,
        role: OrgRole.CASHIER,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      adminService.addOrganizationMember(orgId, {
        email: existingEmail,
        role: OrgRole.CASHIER,
      }),
    ).rejects.toThrow('User is already a member of this organization');

    await expect(
      prisma.organizationUser.count({ where: { organizationId: orgId } }),
    ).resolves.toBe(5);
  });

  it('answers ConflictException (not a unique violation) when the same new email is added concurrently (B3)', async () => {
    const orgId = await createOrg(PlanType.PRO, 'concurrent-same-email');
    const email = `plan-downgrade-${stamp}-concurrent-same@example.test`;

    const results = await Promise.allSettled([
      adminService.addOrganizationMember(orgId, {
        email,
        role: OrgRole.CASHIER,
      }),
      adminService.addOrganizationMember(orgId, {
        email,
        role: OrgRole.CASHIER,
      }),
    ]);

    // Clean up the global account whichever call won, even on failure.
    const racedUser = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (racedUser) {
      userIds.push(racedUser.id);
    }

    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect((rejected?.reason as Error).message).toBe(
      'User is already a member of this organization',
    );
    await expect(prisma.user.count({ where: { email } })).resolves.toBe(1);
    await expect(
      prisma.organizationUser.count({ where: { organizationId: orgId } }),
    ).resolves.toBe(1);
  });

  it('keeps registers of operational sites first on downgrade (S13)', async () => {
    const orgId = await createOrg(PlanType.PRO, 'operational-first');
    const defaultSite = await defaultSiteId(orgId);
    // A site the plan has paused: its registers no longer operate.
    const pausedSite = await prisma.location.create({
      data: {
        organizationId: orgId,
        name: 'Sede pausada',
        active: false,
        deactivatedByPlan: true,
      },
      select: { id: true },
    });
    const pausedOldest = await createRegister(
      orgId,
      'Caja sede pausada',
      '2026-01-01T00:00:00Z',
      false,
      pausedSite.id,
    );
    const operatingMid = await createRegister(
      orgId,
      'Caja operativa',
      '2026-01-02T00:00:00Z',
      false,
      defaultSite,
    );
    const operatingDefault = await createRegister(
      orgId,
      'Caja principal operativa',
      '2026-01-03T00:00:00Z',
      true,
      defaultSite,
    );

    await adminService.updatePlan(orgId, { plan: PlanType.BASIC });

    // BASIC keeps 2: both registers of the operating site. The paused
    // site's oldest register is excess first, despite being the oldest.
    expect(await activeRegisterIds(orgId)).toEqual(
      expect.arrayContaining([operatingMid.id, operatingDefault.id]),
    );
    expect(await activeRegisterIds(orgId)).not.toContain(pausedOldest.id);
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { settings: true },
    });
    const flags = (
      org?.settings as {
        downgradeFlags?: { cashRegistersDisabled?: string[] };
      } | null
    )?.downgradeFlags;
    expect(flags?.cashRegistersDisabled).toEqual([pausedOldest.id]);
  });

  it('waits out an in-flight PRO create instead of letting it escape (S5/A2)', async () => {
    const orgId = await createOrg(PlanType.PRO, 'inflight-create');
    const def = await createRegister(
      orgId,
      'Caja principal',
      '2026-01-01T00:00:00Z',
      true,
    );
    const secondRegister = await createRegister(
      orgId,
      'Caja segunda',
      '2026-01-02T00:00:00Z',
    );
    let signal!: (id: string) => void;
    const inserted = new Promise<string>((resolve) => {
      signal = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const createPromise = prisma.$transaction(
      async (tx) => {
        await planLimits.assertCanCreateWithinTx(tx, 'cashRegisters', orgId);
        const reg = await tx.cashRegister.create({
          data: {
            name: 'Caja concurrente',
            organizationId: orgId,
            locationId: await defaultSiteId(orgId),
          },
        });
        signal(reg.id);
        await gate;
        return reg;
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    await inserted;
    const downgrade = adminService.updatePlan(orgId, {
      plan: PlanType.BASIC,
    });
    const outcome = await Promise.race([
      downgrade.then(() => 'completed'),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve('blocked'), 5000),
      ),
    ]);
    release();
    await createPromise;
    await downgrade;
    expect(outcome).toBe('blocked');
    // BASIC keeps 2 registers, so the in-flight third register is deactivated
    // by the downgrade that waited for it instead of escaping past it.
    expect(await activeRegisterIds(orgId)).toEqual([def.id, secondRegister.id]);
  });

  it('refreshes the cached user count when a member is removed (S-06)', async () => {
    const orgId = await createOrg(PlanType.BASIC, 'remove-member-cache');
    const memberIds: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const user = await prisma.user.create({
        data: {
          name: `Downgrade removable member ${index}`,
          email: `plan-downgrade-${stamp}-removable-${index}@example.test`,
          password: 'not-a-login-credential',
        },
      });
      userIds.push(user.id);
      memberIds.push(user.id);
      await prisma.organizationUser.create({
        data: {
          userId: user.id,
          organizationId: orgId,
          role: OrgRole.CASHIER,
        },
      });
    }

    await expect(planLimits.count('users', orgId)).resolves.toBe(2);

    await adminService.removeOrganizationMember(orgId, memberIds[0]);

    await expect(planLimits.count('users', orgId)).resolves.toBe(1);
  });
});
