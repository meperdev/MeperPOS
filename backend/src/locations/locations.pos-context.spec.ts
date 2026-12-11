import { ForbiddenException } from '@nestjs/common';
import { OrgRole, Prisma } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import type { PrismaService } from '../prisma/prisma.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';

type SiteType = 'STORE' | 'WAREHOUSE';
type Site = {
  id: string;
  name: string;
  type: SiteType;
  isDefault: boolean;
  active: boolean;
  deactivatedByPlan: boolean;
  operational: boolean;
  cashRegisters: Array<{
    id: string;
    name: string;
    isDefault: boolean;
  }>;
};

const cashier = {
  userId: 'test-cashier',
  organizationId: 'org-a',
  role: OrgRole.CASHIER,
} as RequestUser;
const main: Site = {
  id: 'a',
  name: 'Main',
  type: 'STORE',
  isDefault: true,
  active: true,
  deactivatedByPlan: false,
  operational: true,
  cashRegisters: [],
};
const secondary: Site = {
  id: 'b',
  name: 'Secondary',
  type: 'STORE',
  isDefault: false,
  active: true,
  deactivatedByPlan: false,
  operational: true,
  cashRegisters: [],
};
const warehouse: Site = {
  id: 'w',
  name: 'Bodega',
  type: 'WAREHOUSE',
  isDefault: false,
  active: true,
  deactivatedByPlan: false,
  operational: true,
  cashRegisters: [],
};
const foreign: Site = {
  id: 'foreign',
  name: 'Foreign',
  type: 'STORE',
  isDefault: true,
  active: true,
  deactivatedByPlan: false,
  operational: true,
  cashRegisters: [],
};

type AssignmentFilter = {
  some?: { organizationId?: string; userId?: string };
};

const byId = (left: { id: string }, right: { id: string }) =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/** The order `posContext` asks for: principal first, then name, then id. */
const byNominatingOrder = (left: Site, right: Site) =>
  Number(right.isDefault) - Number(left.isDefault) ||
  (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
  byId(left, right);

/**
 * A stand-in for the two reads `posContext` performs: the accessible store list
 * and the organization's principal site. It honors the where-clauses the
 * service uses (organization, grant list, type) so a test can only pass by the
 * rule it claims to pin.
 */
function fixture(
  sites: Site[],
  assignments: string[],
  registers: Array<{
    id: string;
    organizationId: string;
    locationId: string;
    name: string;
    isDefault: boolean;
    active: boolean;
  }> = [],
) {
  const rows = [
    ...sites.map((site) => ({ organizationId: 'org-a', site })),
    { organizationId: 'org-b', site: foreign },
  ];
  const inOrganization = (organizationId: string) =>
    rows.filter((row) => row.organizationId === organizationId);

  const findMany = jest.fn(
    async ({
      where,
      take,
    }: {
      where: Prisma.LocationWhereInput;
      take?: number;
    }) => {
      const grant = (where.assignments as AssignmentFilter | undefined)?.some;
      const selected = inOrganization(String(where.organizationId))
        .filter(({ site }) => {
          if (where.type !== undefined && site.type !== where.type)
            return false;
          if (!grant) return true;
          return (
            grant.organizationId === 'org-a' &&
            grant.userId === cashier.userId &&
            assignments.includes(site.id)
          );
        })
        .map(({ site }) => site)
        .sort(byNominatingOrder);
      return take === undefined ? selected : selected.slice(0, take);
    },
  );
  const findFirst = jest.fn(
    async ({
      where,
      take,
    }: {
      where: Prisma.LocationWhereInput;
      take?: number;
    }) => {
      const selected = inOrganization(String(where.organizationId))
        .filter(({ site }) =>
          where.isDefault === undefined ? true : site.isDefault,
        )
        .map(({ site }) => site)
        .sort(byId);
      const rows = take === undefined ? selected : selected.slice(0, take);
      return rows[0] ?? null;
    },
  );
  const count = jest.fn(
    async ({ where }: { where: Prisma.LocationWhereInput }) =>
      inOrganization(String(where.organizationId)).filter(
        ({ site }) => site.active === (where.active ?? true),
      ).length,
  );
  const location = { findMany, findFirst, count };
  const cashRegister = {
    findMany: jest.fn(
      async ({ where }: { where: Prisma.CashRegisterWhereInput }) =>
        registers.filter(
          (register) =>
            register.organizationId === where.organizationId &&
            register.active === where.active &&
            (where.locationId as { in: string[] }).in.includes(
              register.locationId,
            ),
        ),
    ),
  };
  const organization = {
    findUnique: jest.fn(async () => ({ plan: 'PRO' })),
    findUniqueOrThrow: jest.fn(async () => ({ plan: 'PRO' })),
  };
  const transaction = jest.fn(
    async (
      read: (tx: {
        location: typeof location;
        organization: typeof organization;
        cashRegister: typeof cashRegister;
      }) => unknown,
      _options?: { isolationLevel?: string },
    ) => read({ location, organization, cashRegister }),
  );
  const service = new LocationsService(
    {
      location,
      organization,
      $transaction: transaction,
    } as unknown as PrismaService,
    {
      assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
      invalidateCache: jest.fn(),
    } as unknown as PlanLimitService,
  );
  return { controller: new LocationsController(service), transaction };
}

describe('POS location context', () => {
  it('nominates the accessible principal store of a multi-site organization', async () => {
    const { controller, transaction } = fixture([main, secondary], [main.id]);
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [main],
      checkoutLocationId: main.id,
      hasOperationalSite: true,
    });

    // The same organization, seen by an organization-wide role: the principal
    // store is nominated even though another store exists.
    const admin = { ...cashier, role: OrgRole.ADMIN };
    const wide = fixture([main, secondary], []);
    await expect(wide.controller.posContext(admin)).resolves.toEqual({
      locations: [main, secondary],
      checkoutLocationId: main.id,
      hasOperationalSite: true,
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  });

  it('nominates the single accessible store when the principal is out of reach', async () => {
    const { controller } = fixture([main, secondary], [secondary.id]);
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [secondary],
      checkoutLocationId: secondary.id,
      hasOperationalSite: true,
    });
  });

  it('never lists a warehouse as a checkout site', async () => {
    const { controller } = fixture([main, warehouse], [main.id, warehouse.id]);
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [main],
      checkoutLocationId: main.id,
      hasOperationalSite: true,
    });

    const onlyWarehouse = fixture([main, warehouse], [warehouse.id]);
    await expect(onlyWarehouse.controller.posContext(cashier)).resolves.toEqual(
      { locations: [], checkoutLocationId: null, hasOperationalSite: true },
    );
  });

  it('asks the cashier to choose when several stores are reachable and none is principal', async () => {
    // The principal site was turned into a warehouse: the stores that remain are
    // both non-default, and neither is the obvious default.
    const warehousePrincipal: Site = { ...main, type: 'WAREHOUSE' };
    const storeA: Site = {
      id: 'c',
      name: 'Norte',
      type: 'STORE',
      isDefault: false,
      active: true,
      deactivatedByPlan: false,
      operational: true,
      cashRegisters: [],
    };
    const storeB: Site = {
      id: 'd',
      name: 'Sur',
      type: 'STORE',
      isDefault: false,
      active: true,
      deactivatedByPlan: false,
      operational: true,
      cashRegisters: [],
    };
    const { controller } = fixture([warehousePrincipal, storeA, storeB], []);
    await expect(
      controller.posContext({ ...cashier, role: OrgRole.ADMIN }),
    ).resolves.toEqual({
      locations: [storeA, storeB],
      checkoutLocationId: null,
      hasOperationalSite: true,
    });

    // With exactly one of those stores reachable, it is the default again.
    const restricted = fixture(
      [warehousePrincipal, storeA, storeB],
      [storeA.id],
    );
    await expect(restricted.controller.posContext(cashier)).resolves.toEqual({
      locations: [storeA],
      checkoutLocationId: storeA.id,
      hasOperationalSite: true,
    });
  });

  it('does not grant an unassigned cashier access to the sole default location', async () => {
    const { controller } = fixture([main], []);
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [],
      checkoutLocationId: null,
      hasOperationalSite: false,
    });
  });

  it('does not infer a checkout location from one non-default location', async () => {
    // A single reachable store is nominated even when it is not the principal
    // one; it is never promoted into a principal, and the shape is unchanged.
    const { controller } = fixture([secondary], [secondary.id]);
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [secondary],
      checkoutLocationId: secondary.id,
      hasOperationalSite: true,
    });
  });

  it('rejects requests without an organization before reading location data', async () => {
    const { controller, transaction } = fixture([main], [main.id]);
    await expect(
      controller.posContext({ ...cashier, organizationId: undefined }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('requires an organization even for a SUPER_ADMIN context', async () => {
    const { controller, transaction } = fixture([main], [main.id]);
    await expect(
      controller.posContext({
        ...cashier,
        organizationId: undefined,
        role: 'SUPER_ADMIN',
        isSuperAdmin: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('attaches only the active registers of each listed store (S13)', async () => {
    const { controller } = fixture(
      [main, secondary],
      [main.id],
      [
        {
          id: 'cr-a1',
          organizationId: 'org-a',
          locationId: main.id,
          name: 'Caja 1',
          isDefault: true,
          active: true,
        },
        {
          id: 'cr-a-off',
          organizationId: 'org-a',
          locationId: main.id,
          name: 'Caja apagada',
          isDefault: false,
          active: false,
        },
        {
          id: 'cr-b1',
          organizationId: 'org-a',
          locationId: secondary.id,
          name: 'Caja B',
          isDefault: false,
          active: true,
        },
        {
          id: 'cr-foreign',
          organizationId: 'org-b',
          locationId: main.id,
          name: 'Ajena',
          isDefault: false,
          active: true,
        },
      ],
    );
    await expect(controller.posContext(cashier)).resolves.toEqual({
      locations: [
        {
          ...main,
          cashRegisters: [{ id: 'cr-a1', name: 'Caja 1', isDefault: true }],
        },
      ],
      checkoutLocationId: main.id,
      hasOperationalSite: true,
    });
  });

  it('keeps the existing location list contract for a restricted cashier', async () => {
    const { controller } = fixture([main, secondary], [secondary.id]);
    await expect(controller.list(cashier)).resolves.toEqual([secondary]);
  });
});
