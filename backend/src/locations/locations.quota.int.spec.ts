import { ForbiddenException } from '@nestjs/common';
import { LocationType, OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { PLAN_LIMIT_KEY } from '../plan-limits/plan-limits.decorator';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PlanLimitGuard } from '../plan-limits/plan-limits.guard';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { GUARDS_METADATA } from '@nestjs/common/constants';

jest.setTimeout(30_000);

/**
 * S9 against the real test database: creating a site respects the plan
 * quota like the other creates — the route carries `@PlanLimit('locations')`
 * behind PlanLimitGuard, and the service re-checks inside the write
 * transaction, SuperAdmin included. BASIC allows 2 sites, PRO allows 5.
 */
describe('Location quota (integration)', () => {
  let prisma: PrismaClient;
  let locations: LocationsService;
  const orgIds: string[] = [];
  const stamp = `${Date.now()}`;

  const adminOf = (organizationId: string): RequestUser => ({
    userId: 'quota-admin',
    email: 'quota-admin@example.test',
    organizationId,
    role: OrgRole.ADMIN,
    tokenVersion: 0,
    isSuperAdmin: false,
  });

  const superAdminOf = (organizationId: string): RequestUser => ({
    userId: 'quota-superadmin',
    email: 'quota-superadmin@example.test',
    organizationId,
    role: 'SUPER_ADMIN',
    tokenVersion: 0,
    isSuperAdmin: true,
  });

  async function createOrg(
    plan: PlanType,
    suffix: string,
    siteNames: string[],
  ): Promise<string> {
    const org = await prisma.organization.create({
      data: {
        name: `locations quota ${suffix}`,
        slug: `locations-quota-${stamp}-${suffix}`,
        plan,
        active: true,
        locations: {
          create: siteNames.map((name, index) => ({
            name,
            isDefault: index === 0,
          })),
        },
      },
    });
    orgIds.push(org.id);
    return org.id;
  }

  beforeAll(async () => {
    prisma = new PrismaClient();
    const planLimits = new PlanLimitService(prisma as never);
    locations = new LocationsService(prisma as never, planLimits as never);
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({
        where: { id: { in: orgIds } },
      });
    }
    await prisma.$disconnect();
  });

  it('declares the guard and the locations limit metadata on the create route', () => {
    const controllerGuards =
      Reflect.getMetadata(GUARDS_METADATA, LocationsController) ?? [];
    expect(controllerGuards).toContain(PlanLimitGuard);
    expect(
      Reflect.getMetadata(PLAN_LIMIT_KEY, LocationsController.prototype.create),
    ).toBe('locations');
  });

  it('creates sites under quota on BASIC, then rejects the third with nothing written', async () => {
    const orgId = await createOrg(PlanType.BASIC, 'basic-under', []);
    const actor = adminOf(orgId);

    const created = await locations.create(actor, {
      name: 'Sede principal',
      type: LocationType.STORE,
    });
    expect(created).toMatchObject({
      name: 'Sede principal',
      isDefault: false,
    });
    const second = await locations.create(actor, {
      name: 'Sede segunda',
      type: LocationType.STORE,
    });
    expect(second).toMatchObject({
      name: 'Sede segunda',
      isDefault: false,
    });
    expect(
      await prisma.location.count({ where: { organizationId: orgId } }),
    ).toBe(2);

    const error = await locations
      .create(actor, { name: 'Sede tercera', type: LocationType.STORE })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      message: 'Plan limit exceeded for locations',
      limit: 2,
      current: 2,
      exceeded: true,
      type: 'locations',
    });
    expect(
      await prisma.location.count({ where: { organizationId: orgId } }),
    ).toBe(2);
    expect(
      await prisma.location.count({
        where: { organizationId: orgId, name: 'Sede tercera' },
      }),
    ).toBe(0);
  });

  it('rejects a sixth site on PRO with nothing written', async () => {
    const orgId = await createOrg(PlanType.PRO, 'pro-full', [
      'Sede uno',
      'Sede dos',
      'Sede tres',
      'Sede cuatro',
      'Sede cinco',
    ]);

    const error = await locations
      .create(adminOf(orgId), { name: 'Sede seis', type: LocationType.STORE })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      message: 'Plan limit exceeded for locations',
      limit: 5,
      current: 5,
      exceeded: true,
      type: 'locations',
    });
    expect(
      await prisma.location.count({ where: { organizationId: orgId } }),
    ).toBe(5);
  });

  it('rejects a SuperAdmin creating over quota too (no bypass)', async () => {
    const orgId = await createOrg(PlanType.BASIC, 'superadmin-full', [
      'Sede principal',
      'Sede segunda',
    ]);

    const error = await locations
      .create(superAdminOf(orgId), {
        name: 'Sede del SuperAdmin',
        type: LocationType.STORE,
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      limit: 2,
      current: 2,
      type: 'locations',
    });
    expect(
      await prisma.location.count({ where: { organizationId: orgId } }),
    ).toBe(2);
  });
});
