import { ForbiddenException } from '@nestjs/common';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { CustomersService } from '../customers/customers.service';
import { ProductsService } from '../products/products.service';
import { UsersService } from '../users/users.service';
import { PlanLimitService } from './plan-limits.service';

jest.setTimeout(60_000);

/**
 * S-05 against the real test database (meperpos_test via global setup):
 * two concurrent creates at quota-1 for products (999/1000) and users
 * (4/5) — exactly one succeeds, the other is rejected with the guard's
 * 403, and the final count stays at the limit. Customers are unlimited
 * on BASIC, so both concurrent customer creates succeed.
 */
describe('Plan quotas — entity concurrency (integration)', () => {
  let prisma: PrismaClient;
  let planLimits: PlanLimitService;
  let products: ProductsService;
  let customers: CustomersService;
  let users: UsersService;

  let productsOrgId: string;
  let customersOrgId: string;
  let usersOrgId: string;
  let categoryId: string;
  const seededUserIds: string[] = [];
  const stamp = `${Date.now()}`;

  beforeAll(async () => {
    prisma = new PrismaClient();
    planLimits = new PlanLimitService(prisma as never);
    products = new ProductsService(
      prisma as never,
      {} as never,
      planLimits as never,
    );
    customers = new CustomersService(prisma as never, planLimits as never);
    users = new UsersService(prisma as never, planLimits as never, {} as never);

    const [productsOrg, customersOrg, usersOrg] = await Promise.all([
      prisma.organization.create({
        data: {
          name: 'quota entity products',
          slug: `quota-entity-products-${stamp}`,
          plan: PlanType.BASIC,
          active: true,
        },
      }),
      prisma.organization.create({
        data: {
          name: 'quota entity customers',
          slug: `quota-entity-customers-${stamp}`,
          plan: PlanType.BASIC,
          active: true,
        },
      }),
      prisma.organization.create({
        data: {
          name: 'quota entity users',
          slug: `quota-entity-users-${stamp}`,
          plan: PlanType.BASIC,
          active: true,
        },
      }),
    ]);
    productsOrgId = productsOrg.id;
    customersOrgId = customersOrg.id;
    usersOrgId = usersOrg.id;

    const category = await prisma.category.create({
      data: { name: 'Quota category', organizationId: productsOrgId },
    });
    categoryId = category.id;

    await prisma.product.createMany({
      data: Array.from({ length: 999 }, (_, i) => ({
        name: `Seed product ${i + 1}`,
        sku: `quota-seed-${stamp}-${i + 1}`,
        costPrice: 100,
        salePrice: 1000,
        stock: 0,
        minStock: 0,
        categoryId,
        organizationId: productsOrgId,
      })),
    });

    await prisma.user.createMany({
      data: [1, 2, 3, 4].map((n) => ({
        email: `quota-seed-user-${stamp}-${n}@example.com`,
        password: 'seed-hash-not-a-credential',
        name: `Seed user ${n}`,
      })),
    });
    const seedUsers = await prisma.user.findMany({
      where: { email: { startsWith: `quota-seed-user-${stamp}-` } },
      select: { id: true },
    });
    seededUserIds.push(...seedUsers.map((user) => user.id));
    await prisma.organizationUser.createMany({
      data: seedUsers.map((user) => ({
        userId: user.id,
        organizationId: usersOrgId,
        role: OrgRole.CASHIER,
      })),
    });
  });

  afterAll(async () => {
    const orgIds = [productsOrgId, customersOrgId, usersOrgId].filter(Boolean);
    if (orgIds.length > 0) {
      await prisma.inventoryMovement.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.productStock.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.product.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.customer.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      // Users created by the winning concurrent create join the seeded ones.
      const winners = await prisma.organizationUser.findMany({
        where: { organizationId: usersOrgId },
        select: { userId: true },
      });
      await prisma.organizationUser.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.user.deleteMany({
        where: {
          id: { in: [...seededUserIds, ...winners.map((w) => w.userId)] },
        },
      });
      await prisma.category.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    }
    await prisma.$disconnect();
  });

  const expectOneWinOneForbidden = (
    results: PromiseSettledResult<unknown>[],
  ) => {
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ForbiddenException);
  };

  it('two concurrent product creates at 999/1000: exactly one succeeds, final count 1000', async () => {
    const create = (n: number) =>
      products.create(
        {
          name: `Concurrent product ${n}`,
          sku: `quota-race-${stamp}-${n}`,
          costPrice: 100,
          salePrice: 1000,
          stock: 0,
          minStock: 0,
          taxable: false,
          categoryId,
        },
        'race-user',
        productsOrgId,
      );

    const results = await Promise.allSettled([create(1), create(2)]);
    expectOneWinOneForbidden(results);

    expect(
      await prisma.product.count({
        where: { organizationId: productsOrgId, active: true },
      }),
    ).toBe(1000);
  });

  it('two concurrent customer creates on BASIC (unlimited customers) both succeed', async () => {
    const create = (n: number) =>
      customers.create(
        {
          name: `Concurrent customer ${n}`,
          documentType: 'CC',
          documentNumber: `quota-race-${stamp}-${n}`,
        },
        customersOrgId,
      );

    const results = await Promise.allSettled([create(1), create(2)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);

    expect(
      await prisma.customer.count({
        where: { organizationId: customersOrgId, active: true },
      }),
    ).toBe(2);
  });

  it('two concurrent user creates at 4/5: exactly one succeeds, final count 5', async () => {
    const create = (n: number) =>
      users.create(
        {
          email: `quota-race-user-${stamp}-${n}@example.com`,
          password: 'Quota-Race-Pass-123!',
          name: `Concurrent user ${n}`,
          role: OrgRole.CASHIER,
        },
        usersOrgId,
      );

    const results = await Promise.allSettled([create(1), create(2)]);
    expectOneWinOneForbidden(results);

    expect(
      await prisma.organizationUser.count({
        where: { organizationId: usersOrgId },
      }),
    ).toBe(5);
  });
});
