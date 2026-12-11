import { randomUUID } from 'node:crypto';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { AdminService } from '../admin/admin.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { LocationsService } from './locations.service';
import { resolveWritableSiteWithin } from './authorized-site';

// Independent-verifier probes for S9/S11/S12: concurrent site quota,
// concurrent plan choices and the runtime over-limit rule on a real DB.
jest.setTimeout(120_000);
const NOT_OPERATIONAL = 'La sede seleccionada no está operativa';
const NOT_OVER = 'La organización no supera el límite de sedes del plan';
const NEEDS_STORE = 'Se debe conservar al menos una sucursal';

describe('Sites over the plan limit — concurrency and runtime rule (S9/S11/S12)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let planLimits: PlanLimitService;
  let locations: LocationsService;
  let locations2: LocationsService;
  let adminService: AdminService;
  let adminService2: AdminService;
  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  interface Tenant {
    organizationId: string;
    actor: RequestUser;
    superActor: RequestUser;
    siteIds: string[];
  }

  async function makeTenant(
    plan: PlanType,
    siteCount: number,
  ): Promise<Tenant> {
    const unique = `${stamp}-${randomUUID()}`;
    const organization = await prisma.organization.create({
      data: { name: unique, slug: unique, plan, active: true },
    });
    orgIds.push(organization.id);
    const user = await prisma.user.create({
      data: {
        email: `${unique}@example.test`,
        password: 'x',
        name: unique,
        tokenVersion: 0,
      },
    });
    userIds.push(user.id);
    await prisma.organizationUser.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: OrgRole.ADMIN,
      },
    });
    const siteIds: string[] = [];
    for (let i = 0; i < siteCount; i++) {
      const site = await prisma.location.create({
        data: {
          organizationId: organization.id,
          name: `Site ${i}`,
          isDefault: i === 0,
          createdAt: new Date(Date.UTC(2026, 0, i + 1)),
        },
      });
      siteIds.push(site.id);
    }
    const actor: RequestUser = {
      userId: user.id,
      email: user.email,
      organizationId: organization.id,
      role: OrgRole.ADMIN,
      tokenVersion: 0,
      isSuperAdmin: false,
    };
    const superActor: RequestUser = {
      ...actor,
      role: 'SUPER_ADMIN' as never,
      isSuperAdmin: true,
    };
    return { organizationId: organization.id, actor, superActor, siteIds };
  }

  const row = (id: string) =>
    prisma.location.findUniqueOrThrow({
      where: { id },
      select: { active: true, deactivatedByPlan: true, isDefault: true },
    });
  const snapshot = (orgId: string) =>
    prisma.location.findMany({
      where: { organizationId: orgId },
      select: {
        id: true,
        active: true,
        deactivatedByPlan: true,
        isDefault: true,
        type: true,
      },
      orderBy: { id: 'asc' },
    });
  const activeCount = (orgId: string) =>
    prisma.location.count({ where: { organizationId: orgId, active: true } });

  async function assertOneActiveDefault(orgId: string) {
    const rows = await snapshot(orgId);
    const defaults = rows.filter((r) => r.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]).toMatchObject({
      active: true,
      deactivatedByPlan: false,
    });
    expect(rows.filter((r) => r.active && r.deactivatedByPlan)).toHaveLength(0);
  }

  beforeAll(() => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    planLimits = new PlanLimitService(prisma as never);
    locations = new LocationsService(prisma as never, planLimits);
    locations2 = new LocationsService(
      prisma2 as never,
      new PlanLimitService(prisma2 as never),
    );
    const adminDeps = (client: PrismaClient) =>
      [
        client as never,
        {
          revokeOrganizationTokens: jest.fn().mockResolvedValue(undefined),
        } as never,
        new PlanLimitService(client as never) as never,
        {
          enabledModulesByOrganization: jest.fn().mockResolvedValue(new Map()),
        } as never,
      ] as const;
    adminService = new AdminService(...adminDeps(prisma));
    adminService2 = new AdminService(...adminDeps(prisma2));
  });

  afterAll(async () => {
    if (orgIds.length)
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    if (userIds.length)
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    await prisma2.$disconnect();
  });

  it('concurrent last-slot creates, admin vs SuperAdmin, on BASIC and PRO: exactly one wins', async () => {
    for (const [plan, existing, limit] of [
      [PlanType.BASIC, 1, 2],
      [PlanType.PRO, 4, 5],
    ] as const) {
      const t = await makeTenant(plan, existing);
      const results = await Promise.allSettled([
        locations.create(t.actor, {
          name: `race-admin-${randomUUID()}`,
          type: 'STORE' as never,
        }),
        locations2.create(t.superActor, {
          name: `race-super-${randomUUID()}`,
          type: 'STORE' as never,
        }),
      ]);
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason.getResponse()).toMatchObject({
        message: 'Plan limit exceeded for locations',
        limit,
        current: limit,
        exceeded: true,
        type: 'locations',
      });
      expect(await activeCount(t.organizationId)).toBe(limit);
    }
  });

  it('refreshes a primed cached site count right after a create', async () => {
    const t = await makeTenant(PlanType.BASIC, 1);
    expect(await planLimits.count('locations', t.organizationId)).toBe(1);
    await locations.create(t.actor, {
      name: 'cache-probe',
      type: 'STORE' as never,
    });
    expect(await planLimits.count('locations', t.organizationId)).toBe(2);
    await expect(
      planLimits.getLimitStatus('locations', t.organizationId),
    ).resolves.toMatchObject({
      current: 2,
      limit: 2,
      mustChoose: false,
    });
  });

  it('concurrent choices: exactly one wins, the other is refused as not over the limit', async () => {
    const t = await makeTenant(PlanType.BASIC, 3);
    const [d, a, b] = t.siteIds;
    const results = await Promise.allSettled([
      locations.chooseSitesToKeep(t.actor, [d, a]),
      locations2.chooseSitesToKeep(t.actor, [b]),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      status: 400,
      message: NOT_OVER,
    });
    await assertOneActiveDefault(t.organizationId);
    expect(await activeCount(t.organizationId)).toBeLessThanOrEqual(2);
  });

  it('choice racing a create keeps the org within its limit with one active default', async () => {
    const t = await makeTenant(PlanType.BASIC, 3);
    const results = await Promise.allSettled([
      locations.chooseSitesToKeep(t.actor, [t.siteIds[0]]),
      locations2.create(t.actor, {
        name: 'race-create',
        type: 'STORE' as never,
      }),
    ]);
    expect(results[0].status).toBe('fulfilled');
    await assertOneActiveDefault(t.organizationId);
    const active = await activeCount(t.organizationId);
    expect(active).toBeGreaterThanOrEqual(1);
    expect(active).toBeLessThanOrEqual(2);
  });

  it('choice racing an upgrade serializes and keeps the invariants in either order', async () => {
    const t = await makeTenant(PlanType.BASIC, 5);
    const [d, , , m1, m2] = t.siteIds;
    for (const id of [m1, m2]) {
      await prisma.location.update({
        where: { id },
        data: { active: false, deactivatedByPlan: true },
      });
    }
    const results = await Promise.allSettled([
      locations.chooseSitesToKeep(t.actor, [d]),
      adminService2.updatePlan(t.organizationId, { plan: PlanType.PRO }),
    ]);
    expect(results[1].status).toBe('fulfilled');
    if (results[0].status === 'rejected') {
      expect(results[0].reason).toMatchObject({
        status: 400,
        message: NOT_OVER,
      });
    }
    await assertOneActiveDefault(t.organizationId);
    expect(await activeCount(t.organizationId)).toBe(5);
  });

  it('downgrade with 4 sites rewrites nothing; only the default operates until the admin keeps another site', async () => {
    const t = await makeTenant(PlanType.PRO, 4);
    const [d, a, b, c] = t.siteIds;
    const before = await snapshot(t.organizationId);
    await adminService.updatePlan(t.organizationId, { plan: PlanType.BASIC });
    expect(await snapshot(t.organizationId)).toEqual(before);
    await expect(
      planLimits.getLimitStatus('locations', t.organizationId),
    ).resolves.toMatchObject({
      current: 4,
      limit: 2,
      mustChoose: true,
    });
    const resolve = (lid: string) =>
      prisma.$transaction((tx) => resolveWritableSiteWithin(tx, t.actor, lid));
    await expect(resolve(a)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
    await expect(resolve(d)).resolves.toMatchObject({ locationId: d });

    await locations.chooseSitesToKeep(t.actor, [a]);
    await expect(row(a)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: true,
    });
    for (const id of [d, b, c]) {
      await expect(row(id)).resolves.toMatchObject({
        active: false,
        deactivatedByPlan: true,
        isDefault: false,
      });
    }
    await assertOneActiveDefault(t.organizationId);
  });

  it('rejected choices write nothing', async () => {
    const t = await makeTenant(PlanType.BASIC, 3);
    const before = await snapshot(t.organizationId);
    await expect(
      locations.chooseSitesToKeep(t.actor, []),
    ).rejects.toMatchObject({ status: 400, message: NEEDS_STORE });
    expect(await snapshot(t.organizationId)).toEqual(before);
    await expect(
      locations.chooseSitesToKeep(t.actor, [randomUUID()]),
    ).rejects.toMatchObject({ status: 404 });
    expect(await snapshot(t.organizationId)).toEqual(before);
  });
});
