import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PlanType } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { CashRegistersService } from './cash-registers.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

describe('CashRegistersService — Integration (Two-Org Isolation)', () => {
  let fixture: TwoOrgFixture;
  let service: CashRegistersService;
  let planLimits: PlanLimitService;
  let registerAId: string;
  let registerBId: string;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('cash-registers-int');
    planLimits = new PlanLimitService(fixture.prisma as never);
    service = new CashRegistersService(
      fixture.prisma as never,
      planLimits as never,
    );

    // S13: registers belong to a site; each fixture org needs its default
    // site created (the database only provisions one lazily with the first
    // product, and these orgs have none).
    const defaultSiteOf = async (organizationId: string) =>
      fixture.prisma.location.create({
        data: {
          organizationId,
          name: 'Sede principal',
          type: 'STORE',
          isDefault: true,
        },
        select: { id: true },
      });
    const [siteA, siteB] = await Promise.all([
      defaultSiteOf(fixture.orgAId),
      defaultSiteOf(fixture.orgBId),
    ]);
    const [registerA, registerB] = await Promise.all([
      fixture.prisma.cashRegister.create({
        data: {
          name: 'Caja A',
          organizationId: fixture.orgAId,
          locationId: siteA.id,
        },
      }),
      fixture.prisma.cashRegister.create({
        data: {
          name: 'Caja B',
          organizationId: fixture.orgBId,
          locationId: siteB.id,
        },
      }),
    ]);
    registerAId = registerA.id;
    registerBId = registerB.id;
  });

  afterAll(() =>
    fixture.teardown(async () => {
      await fixture.prisma.cashRegister.deleteMany({
        where: { organizationId: { in: [fixture.orgAId, fixture.orgBId] } },
      });
    }),
  );

  it('cross-org detail read returns 404 and leaks no foreign data', async () => {
    await expect(service.findOne(registerBId, fixture.orgAId)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.findOne(registerBId, fixture.orgAId)).rejects.toThrow(
      'Cash register not found',
    );
  });

  it('list returns zero foreign-org rows', async () => {
    const list = await service.findAll(fixture.orgAId);
    expect(list.map((register) => register.id)).toEqual([registerAId]);
  });

  it('cross-org update is denied and the foreign row stays unchanged', async () => {
    await expect(
      service.update(registerBId, { name: 'Hijacked' }, fixture.orgAId),
    ).rejects.toThrow(NotFoundException);

    const unchanged = await fixture.prisma.cashRegister.findUniqueOrThrow({
      where: { id: registerBId },
    });
    expect(unchanged.name).toBe('Caja B');
  });

  it('cross-org delete is denied and the foreign row stays intact', async () => {
    await expect(service.remove(registerBId, fixture.orgAId)).rejects.toThrow(
      NotFoundException,
    );

    const stillThere = await fixture.prisma.cashRegister.findUniqueOrThrow({
      where: { id: registerBId },
    });
    expect(stillThere.name).toBe('Caja B');
  });

  it('allows the same register name on another site and lists by site (S13)', async () => {
    const otherSite = await fixture.prisma.location.create({
      data: {
        name: 'Sucursal espejo',
        organizationId: fixture.orgAId,
      },
      select: { id: true },
    });
    const mirror = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja A',
        organizationId: fixture.orgAId,
        locationId: otherSite.id,
      },
    });
    try {
      const listed = await service.findAll(fixture.orgAId, otherSite.id);
      expect(listed.map((register) => register.id)).toEqual([mirror.id]);
      // The same name twice on one site is refused by the database.
      await expect(
        fixture.prisma.cashRegister.create({
          data: {
            name: 'Caja A',
            organizationId: fixture.orgAId,
            locationId: otherSite.id,
          },
        }),
      ).rejects.toThrow();
    } finally {
      await fixture.prisma.cashRegister.delete({
        where: { id: mirror.id },
      });
      await fixture.prisma.location.delete({
        where: { id: otherSite.id },
      });
    }
  });

  it('rejects reactivating a register at the BASIC cash-register limit and leaves it inactive (S14)', async () => {
    const siteA = await fixture.prisma.location.findFirstOrThrow({
      where: { organizationId: fixture.orgAId, isDefault: true },
    });
    const secondActive = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja A segunda',
        organizationId: fixture.orgAId,
        locationId: siteA.id,
      },
    });
    const inactive = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja A inactiva',
        organizationId: fixture.orgAId,
        locationId: siteA.id,
        active: false,
      },
    });
    try {
      // BASIC allows 2 active registers: registerAId + secondActive fill it.
      await expect(
        service.update(inactive.id, { active: true }, fixture.orgAId),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const after = await fixture.prisma.cashRegister.findUniqueOrThrow({
        where: { id: inactive.id },
      });
      expect(after.active).toBe(false);
    } finally {
      await fixture.prisma.cashRegister.deleteMany({
        where: { id: { in: [secondActive.id, inactive.id] } },
      });
    }
  });

  it('lets concurrent reactivations of the same register into the last slot all succeed (S14)', async () => {
    const siteA = await fixture.prisma.location.findFirstOrThrow({
      where: { organizationId: fixture.orgAId, isDefault: true },
    });
    const inactive = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja A ultima',
        organizationId: fixture.orgAId,
        locationId: siteA.id,
        active: false,
      },
    });
    try {
      // BASIC allows 2 active registers: registerAId fills one slot, so the
      // same register reactivated three times at once takes the last one.
      const results = await Promise.allSettled(
        [1, 2, 3].map(() =>
          service.update(inactive.id, { active: true }, fixture.orgAId),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([
        'fulfilled',
        'fulfilled',
        'fulfilled',
      ]);
      await expect(
        fixture.prisma.cashRegister.count({
          where: { organizationId: fixture.orgAId, active: true },
        }),
      ).resolves.toBe(2);
    } finally {
      await fixture.prisma.cashRegister.deleteMany({
        where: { id: inactive.id },
      });
    }
  });

  it('rejects moving a register to a site where its name already exists and changes nothing (S14)', async () => {
    const siteA = await fixture.prisma.location.findFirstOrThrow({
      where: { organizationId: fixture.orgAId, isDefault: true },
    });
    const targetSite = await fixture.prisma.location.create({
      data: {
        name: 'Sede destino',
        organizationId: fixture.orgAId,
        type: 'STORE',
        active: true,
      },
      select: { id: true },
    });
    // registerAId is named 'Caja A' at siteA; the same name at the target
    // site collides, and the target already has a default register.
    const colliding = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja A',
        organizationId: fixture.orgAId,
        locationId: targetSite.id,
      },
    });
    const previousDefault = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja destino principal',
        organizationId: fixture.orgAId,
        locationId: targetSite.id,
        isDefault: true,
      },
    });
    try {
      await expect(
        service.update(
          registerAId,
          { locationId: targetSite.id, isDefault: true },
          fixture.orgAId,
        ),
      ).rejects.toThrow('Cash register with this name already exists');
      const unchanged = await fixture.prisma.cashRegister.findUniqueOrThrow({
        where: { id: registerAId },
      });
      expect(unchanged.locationId).toBe(siteA.id);
      expect(unchanged.name).toBe('Caja A');
      const defaultAfter = await fixture.prisma.cashRegister.findUniqueOrThrow({
        where: { id: previousDefault.id },
      });
      expect(defaultAfter.isDefault).toBe(true);
    } finally {
      await fixture.prisma.cashRegister.deleteMany({
        where: { id: { in: [colliding.id, previousDefault.id] } },
      });
      await fixture.prisma.location.delete({
        where: { id: targetSite.id },
      });
    }
  });

  it('rolls back the default clearing when the promotion update fails (S14)', async () => {
    const siteA = await fixture.prisma.location.findFirstOrThrow({
      where: { organizationId: fixture.orgAId, isDefault: true },
    });
    const previousDefault = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja principal previa',
        organizationId: fixture.orgAId,
        locationId: siteA.id,
        isDefault: true,
      },
    });
    const candidate = await fixture.prisma.cashRegister.create({
      data: {
        name: 'Caja candidata',
        organizationId: fixture.orgAId,
        locationId: siteA.id,
        isDefault: false,
      },
    });
    // Simulate the promotion statement failing after the clearing
    // statement ran, inside the real transaction: the clearing must roll
    // back with it, leaving the previous default in place.
    const failPromotionUpdate = (tx: unknown): unknown => {
      const transaction = tx as Record<string, unknown>;
      return new Proxy(transaction, {
        get(target, property) {
          if (property === 'cashRegister') {
            const delegate = target.cashRegister as Record<string, unknown>;
            return new Proxy(delegate, {
              get(delegateTarget, delegateProperty) {
                if (delegateProperty === 'update') {
                  return () =>
                    Promise.reject(new Error('Simulated promotion failure'));
                }
                const value: unknown = Reflect.get(
                  delegateTarget,
                  delegateProperty,
                  delegateTarget,
                );
                return typeof value === 'function'
                  ? (value as (...args: unknown[]) => unknown).bind(
                      delegateTarget,
                    )
                  : value;
              },
            });
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    };
    const failingPrisma = new Proxy(fixture.prisma, {
      get(target, property) {
        if (property === '$transaction') {
          return (callback: (tx: unknown) => Promise<unknown>) =>
            target.$transaction((tx) => callback(failPromotionUpdate(tx)));
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const failingService = new CashRegistersService(
      failingPrisma as never,
      planLimits as never,
    );
    try {
      await expect(
        failingService.update(
          candidate.id,
          { isDefault: true },
          fixture.orgAId,
        ),
      ).rejects.toThrow('Simulated promotion failure');
      const previousAfter = await fixture.prisma.cashRegister.findUniqueOrThrow(
        {
          where: { id: previousDefault.id },
        },
      );
      expect(previousAfter.isDefault).toBe(true);
      const candidateAfter =
        await fixture.prisma.cashRegister.findUniqueOrThrow({
          where: { id: candidate.id },
        });
      expect(candidateAfter.isDefault).toBe(false);
    } finally {
      await fixture.prisma.cashRegister.deleteMany({
        where: { id: { in: [previousDefault.id, candidate.id] } },
      });
    }
  });

  it('lets one of two concurrent same-name creates win and answers the loser with the name conflict, never a 500 (S15)', async () => {
    const raceOrg = await fixture.prisma.organization.create({
      data: {
        name: 'cash-registers-int race Org',
        slug: `cash-registers-int-race-${Date.now()}`,
        // PRO has no cash-register quota, so the in-transaction quota
        // re-check cannot mask the name race with a 403.
        plan: PlanType.PRO,
        active: true,
      },
    });
    const raceSite = await fixture.prisma.location.create({
      data: {
        organizationId: raceOrg.id,
        name: 'Sede en carrera',
        type: 'STORE',
        isDefault: true,
        active: true,
      },
      select: { id: true },
    });
    try {
      for (const round of [1, 2, 3]) {
        const name = `Caja en carrera ${round}`;
        const results = await Promise.allSettled([
          service.create({ name, locationId: raceSite.id }, raceOrg.id),
          service.create({ name, locationId: raceSite.id }, raceOrg.id),
        ]);
        expect(
          results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(1);
        const loser = results.find((result) => result.status === 'rejected');
        expect(loser?.status).toBe('rejected');
        if (loser?.status === 'rejected') {
          expect(loser.reason).toBeInstanceOf(ConflictException);
          expect((loser.reason as Error).message).toContain(
            'Cash register with this name already exists',
          );
        }
        const stored = await fixture.prisma.cashRegister.findMany({
          where: { organizationId: raceOrg.id, locationId: raceSite.id, name },
        });
        expect(stored).toHaveLength(1);
        await fixture.prisma.cashRegister.deleteMany({
          where: { organizationId: raceOrg.id, name },
        });
      }
    } finally {
      await fixture.prisma.organization.delete({
        where: { id: raceOrg.id },
      });
    }
  });

  it('missing organization context is a hard error, never an all-orgs read', async () => {
    // url-identifier-policy §1: a missing organization context is a hard
    // error, never an implicit "all organizations" query (expenses
    // requireOrganizationId convention).
    await expect(service.findAll(undefined)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.findOne(registerBId, undefined)).rejects.toThrow(
      BadRequestException,
    );
  });
});
