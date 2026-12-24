import { ForbiddenException } from '@nestjs/common';
import { PlanType, PrismaClient } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { ProductsService } from './products.service';

jest.setTimeout(60_000);

/**
 * S14 (product reactivation) against the real test database
 * (meperpos_test via the jest global setup, same setup as
 * `plan-limits.entity-concurrency.int.spec.ts`).
 *
 * Reactivating a product consumes a quota slot, so at the BASIC product
 * limit (1000 active products) it must be rejected with the plan-limit
 * 403 from the in-transaction re-check and the product must stay
 * inactive; under the limit it reactivates.
 */
describe('Product reactivation quota (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let products: ProductsService;

  const stamp = `${Date.now()}`;
  let atLimitOrgId: string;
  let atLimitCategoryId: string;
  let atLimitInactiveId: string;
  let underLimitOrgId: string;
  let underLimitCategoryId: string;
  let underLimitInactiveId: string;

  beforeAll(async () => {
    prisma = new PrismaClient();
    const planLimits = new PlanLimitService(prisma as never);
    products = new ProductsService(
      prisma as never,
      {} as never,
      planLimits as never,
    );

    const [atLimitOrg, underLimitOrg] = await Promise.all([
      prisma.organization.create({
        data: {
          name: 'reactivate quota at-limit',
          slug: `reactivate-quota-atlimit-${stamp}`,
          plan: PlanType.BASIC,
          active: true,
        },
      }),
      prisma.organization.create({
        data: {
          name: 'reactivate quota under-limit',
          slug: `reactivate-quota-under-${stamp}`,
          plan: PlanType.BASIC,
          active: true,
        },
      }),
    ]);
    atLimitOrgId = atLimitOrg.id;
    underLimitOrgId = underLimitOrg.id;

    const [atLimitCategory, underLimitCategory] = await Promise.all([
      prisma.category.create({
        data: {
          name: 'Reactivate quota category',
          organizationId: atLimitOrgId,
        },
      }),
      prisma.category.create({
        data: {
          name: 'Reactivate quota category',
          organizationId: underLimitOrgId,
        },
      }),
    ]);
    atLimitCategoryId = atLimitCategory.id;
    underLimitCategoryId = underLimitCategory.id;

    await prisma.product.createMany({
      data: Array.from({ length: 1000 }, (_, i) => ({
        name: `At-limit product ${i + 1}`,
        sku: `reactivate-atlimit-${stamp}-${i + 1}`,
        costPrice: 100,
        salePrice: 1000,
        stock: 0,
        minStock: 0,
        categoryId: atLimitCategoryId,
        organizationId: atLimitOrgId,
      })),
    });
    const atLimitInactive = await prisma.product.create({
      data: {
        name: 'At-limit inactive product',
        sku: `reactivate-atlimit-${stamp}-inactive`,
        costPrice: 100,
        salePrice: 1000,
        stock: 0,
        minStock: 0,
        categoryId: atLimitCategoryId,
        organizationId: atLimitOrgId,
        active: false,
      },
    });
    atLimitInactiveId = atLimitInactive.id;

    await prisma.product.createMany({
      data: Array.from({ length: 2 }, (_, i) => ({
        name: `Under-limit product ${i + 1}`,
        sku: `reactivate-under-${stamp}-${i + 1}`,
        costPrice: 100,
        salePrice: 1000,
        stock: 0,
        minStock: 0,
        categoryId: underLimitCategoryId,
        organizationId: underLimitOrgId,
      })),
    });
    const underLimitInactive = await prisma.product.create({
      data: {
        name: 'Under-limit inactive product',
        sku: `reactivate-under-${stamp}-inactive`,
        costPrice: 100,
        salePrice: 1000,
        stock: 0,
        minStock: 0,
        categoryId: underLimitCategoryId,
        organizationId: underLimitOrgId,
        active: false,
      },
    });
    underLimitInactiveId = underLimitInactive.id;
  });

  afterAll(async () => {
    const orgIds = [atLimitOrgId, underLimitOrgId].filter(Boolean);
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
      await prisma.category.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.location.deleteMany({
        where: { organizationId: { in: orgIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: orgIds } },
      });
    }
    await prisma.$disconnect();
  });

  it('reactivating at the BASIC product limit is rejected with the plan-limit 403 and the product stays inactive', async () => {
    const error = await products
      .reactivate(atLimitInactiveId, atLimitOrgId)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      message: 'Plan limit exceeded for products',
      limit: 1000,
      current: 1000,
      exceeded: true,
      type: 'products',
    });
    await expect(
      prisma.product.findUniqueOrThrow({
        where: { id: atLimitInactiveId },
        select: { active: true },
      }),
    ).resolves.toEqual({ active: false });
    await expect(
      prisma.product.count({
        where: { organizationId: atLimitOrgId, active: true },
      }),
    ).resolves.toBe(1000);
  });

  it('reactivating under the limit reactivates the product', async () => {
    const updated = await products.reactivate(
      underLimitInactiveId,
      underLimitOrgId,
    );

    expect(updated).toMatchObject({ id: underLimitInactiveId, active: true });
    await expect(
      prisma.product.findUniqueOrThrow({
        where: { id: underLimitInactiveId },
        select: { active: true },
      }),
    ).resolves.toEqual({ active: true });
    await expect(
      prisma.product.count({
        where: { organizationId: underLimitOrgId, active: true },
      }),
    ).resolves.toBe(3);
  });
});
