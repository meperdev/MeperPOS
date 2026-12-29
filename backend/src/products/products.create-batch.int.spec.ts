import { NotFoundException } from '@nestjs/common';
import { ProductType } from '@prisma/client';
import { ProductsService } from './products.service';
import { ExportsService } from '../exports/exports.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

describe('ProductsService.createBatch — Integration', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let service: ProductsService;
  let categoryA: string;
  let categoryB: string;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('products-batch-int');
    prisma = fixture.prisma;
    service = new ProductsService(
      prisma as never,
      {} as never,
      new PlanLimitService(prisma as never),
    );
    const category = async (organizationId: string) =>
      (await prisma.category.create({ data: { name: 'Lote', organizationId } }))
        .id;
    categoryA = await category(fixture.orgAId);
    categoryB = await category(fixture.orgBId);
  });

  afterAll(() =>
    fixture.teardown(async () => {
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.inventoryMovement.deleteMany({ where });
      await prisma.product.deleteMany({ where });
      await prisma.category.deleteMany({ where });
      await prisma.location.deleteMany({ where });
    }),
  );

  const items = (prefix: string) =>
    [
      { name: 'Con stock', stock: 5 },
      { name: 'Sin stock', stock: 0 },
      { name: 'Sin inventario', stock: 7, tracksStock: false },
      { name: 'Servicio', stock: 3, type: ProductType.SERVICE },
      { name: 'Gravado', stock: 1, taxable: true, taxRate: 19, barcode: ' ' },
    ].map((item, index) => ({
      ...item,
      sku: `${prefix}-${index}`,
      salePrice: 100,
      costPrice: 50,
      minStock: 1,
      categoryId: categoryA,
    }));

  /** What is stored for the products of one set, without their identities. */
  async function stored(prefix: string) {
    const rows = await prisma.product.findMany({
      where: { organizationId: fixture.orgAId, sku: { startsWith: prefix } },
      orderBy: { sku: 'asc' },
    });
    return Promise.all(
      rows.map(async ({ id, sku, createdAt, updatedAt, ...product }) => ({
        product,
        balances: (
          await prisma.productStock.findMany({ where: { productId: id } })
        ).map(({ productId, ...balance }) => balance),
        movements: (
          await prisma.inventoryMovement.findMany({ where: { productId: id } })
        ).map(({ id, productId, createdAt, ...movement }) => movement),
      })),
    );
  }

  const countA = () =>
    prisma.product.count({ where: { organizationId: fixture.orgAId } });

  it('stores what create stores: product, site balance and initial movement', async () => {
    for (const dto of items('ONE')) {
      await service.create(dto, fixture.userAId, fixture.orgAId);
    }
    const ids = await service.createBatch(
      items('LOT'),
      fixture.userAId,
      fixture.orgAId,
    );
    // The ids come back in the order the products were asked for.
    const skus = await prisma.product.findMany({
      where: { id: { in: ids } },
      select: { id: true, sku: true },
    });
    expect(ids.map((id) => skus.find((row) => row.id === id)?.sku)).toEqual(
      items('LOT').map((item) => item.sku),
    );

    const batched = await stored('LOT');
    expect(batched).toEqual(await stored('ONE'));
    expect(batched.map((row) => row.product.stock)).toEqual([5, 0, 0, 0, 1]);
    expect(batched.map((row) => row.balances.map((b) => b.stock))).toEqual([
      [5],
      [0],
      [0],
      [0],
      [1],
    ]);
    expect(batched.map((row) => row.movements.length)).toEqual([1, 0, 0, 0, 1]);
    expect(batched[0].movements[0]).toMatchObject({
      type: 'PURCHASE',
      quantity: 5,
      previousStock: 0,
      newStock: 5,
      reason: 'Initial stock',
      userId: fixture.userAId,
      locationId: batched[0].balances[0].locationId,
    });
  });

  it('refuses a category of another organization and writes nothing', async () => {
    const before = await countA();
    const rows = items('FOREIGN');
    rows[3].categoryId = categoryB;

    await expect(
      service.createBatch(rows, fixture.userAId, fixture.orgAId),
    ).rejects.toThrow(new NotFoundException('Category not found'));
    expect(await countA()).toBe(before);
  });

  it('writes nothing when one row of the batch is already taken', async () => {
    await service.create(items('TAKEN')[0], fixture.userAId, fixture.orgAId);
    const before = await countA();
    const movements = () =>
      prisma.inventoryMovement.count({
        where: { organizationId: fixture.orgAId },
      });
    const movementsBefore = await movements();

    await expect(
      service.createBatch(items('TAKEN'), fixture.userAId, fixture.orgAId),
    ).rejects.toThrow();
    expect(await countA()).toBe(before);
    expect(await movements()).toBe(movementsBefore);
  });

  it('checks the plan quota for the whole batch', async () => {
    const organizationId = fixture.orgBId;
    // BASIC allows 1.000 products.
    await prisma.product.createMany({
      data: Array.from({ length: 998 }, (_, i) => ({
        name: `Relleno ${i}`,
        sku: `FILL-${i}`,
        salePrice: 1,
        costPrice: 1,
        categoryId: categoryB,
        organizationId,
      })),
    });
    const rows = items('OVER')
      .slice(0, 3)
      .map((row) => ({ ...row, categoryId: categoryB }));
    const count = () => prisma.product.count({ where: { organizationId } });

    await expect(
      service.createBatch(rows, fixture.userBId, organizationId),
    ).rejects.toThrow('Plan limit exceeded for products');
    expect(await count()).toBe(998);

    await service.createBatch(
      rows.slice(0, 2),
      fixture.userBId,
      organizationId,
    );
    expect(await count()).toBe(1000);
  }, 30_000);

  // A batch shares one creation time, which alone does not order its rows.
  it('lists every row of a batch once across the pages', async () => {
    await service.createBatch(
      Array.from({ length: 200 }, (_, index) => ({
        name: `Paginado ${index}`,
        sku: `PAG-${index}`,
        salePrice: 100,
        costPrice: 50,
        stock: 1,
        categoryId: categoryA,
      })) as never,
      fixture.userAId,
      fixture.orgAId,
    );
    const where = { sku: { startsWith: 'PAG-' } };
    const movements = new ExportsService(
      prisma as never,
      {} as never,
      {} as never,
    );
    const products = new Set<string>();
    const lines = new Set<string>();
    for (let page = 1; page <= 20; page += 1) {
      const listed = await service.findAll(
        fixture.orgAId,
        page,
        10,
        'Paginado',
      );
      listed.data.forEach(({ id }) => products.add(id));
    }
    const total = await prisma.inventoryMovement.count({
      where: { organizationId: fixture.orgAId },
    });
    for (let page = 1; page <= Math.ceil(total / 10); page += 1) {
      const feed = await movements.getInventoryMovements(fixture.orgAId, {
        page,
        limit: 10,
      } as never);
      feed.data.forEach(({ id }: { id: string }) => lines.add(id));
    }

    expect(await prisma.product.count({ where })).toBe(200);
    expect(products.size).toBe(200);
    expect(lines.size).toBe(total);
  });
});
