import { OrgRole, ProductType, PromotionType } from '@prisma/client';
import {
  ProductChangeRejected,
  ProductsService,
  type ProductBatchChange,
  type ProductBatchStock,
} from './products.service';
import type { CreateProductDto } from './dto/product.dto';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { applySiteStockDelta } from '../inventory/site-stock';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

describe('ProductsService.updateBatch — Integration', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let service: ProductsService;
  let actor: RequestUser;
  let orgId: string;
  let categoryA: string;
  let otherCategoryA: string;
  let categoryB: string;
  let mainSite: string;
  let secondSite: string;
  let serial = 0;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('products-update-batch-int');
    prisma = fixture.prisma;
    orgId = fixture.orgAId;
    service = new ProductsService(
      prisma as never,
      {} as never,
      new PlanLimitService(prisma as never),
    );
    const category = async (organizationId: string, name: string) =>
      (await prisma.category.create({ data: { name, organizationId } })).id;
    categoryA = await category(orgId, 'Lote');
    otherCategoryA = await category(orgId, 'Otra');
    categoryB = await category(fixture.orgBId, 'Ajena');
    await prisma.organizationUser.create({
      data: {
        userId: fixture.userAId,
        organizationId: orgId,
        role: OrgRole.ADMIN,
      },
    });
    actor = {
      userId: fixture.userAId,
      organizationId: orgId,
      role: OrgRole.ADMIN,
      tokenVersion: 0,
      isSuperAdmin: false,
      email: 'a@example.com',
    };
    await create();
    mainSite = (
      await prisma.location.findFirstOrThrow({
        where: { organizationId: orgId, isDefault: true },
      })
    ).id;
    secondSite = (
      await prisma.location.create({
        data: { organizationId: orgId, name: 'Bodega' },
      })
    ).id;
  });

  afterAll(() =>
    fixture.teardown(async () => {
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.inventoryMovement.deleteMany({ where });
      await prisma.auditLog.deleteMany({ where });
      await prisma.product.deleteMany({ where });
      await prisma.category.deleteMany({ where });
      await prisma.organizationUser.deleteMany({ where });
      await prisma.location.deleteMany({ where });
    }),
  );

  async function create(extra: Partial<CreateProductDto> = {}) {
    const n = ++serial;
    const product = await service.create(
      {
        name: `Producto ${n}`,
        sku: `UPD-${n}`,
        barcode: `77000${n}`,
        description: `Detalle ${n}`,
        salePrice: 1000,
        costPrice: 600,
        taxable: true,
        taxRate: 19,
        taxCode: 'INC',
        stock: 10,
        minStock: 2,
        categoryId: categoryA,
        ...extra,
      },
      fixture.userAId,
      orgId,
    );
    return product.id;
  }

  const row = (id: string) =>
    prisma.product.findUniqueOrThrow({ where: { id } });

  const sites = async (productId: string) =>
    Object.fromEntries(
      (await prisma.productStock.findMany({ where: { productId } })).map(
        ({ locationId, stock }) => [
          locationId === mainSite ? 'main' : 'second',
          stock,
        ],
      ),
    );

  const movements = async (productId: string) =>
    (
      await prisma.inventoryMovement.findMany({
        where: { productId, reason: { not: 'Initial stock' } },
      })
    ).map(({ id, createdAt, productId: _, ...movement }) => movement);

  const audits = async (resourceId: string) =>
    (await prisma.auditLog.findMany({ where: { resourceId } }))
      .map(({ action, resource, userId, organizationId, metadata }) => ({
        action,
        resource,
        userId,
        organizationId,
        summary: (metadata as { summary: string }).summary,
      }))
      .sort((a, b) => a.action.localeCompare(b.action));

  const update = (
    changes: ProductBatchChange[],
    stock: ProductBatchStock = { mode: 'keep' },
  ) => service.updateBatch(changes, stock, actor);

  const replace = (locationId = mainSite): ProductBatchStock => ({
    mode: 'replace',
    locationId,
  });
  const add = (locationId = mainSite): ProductBatchStock => ({
    mode: 'add',
    locationId,
  });

  it('writes each row its own values and leaves every other column as stored', async () => {
    const first = await create();
    const second = await create();
    const untouched = await create();
    const before = [await row(first), await row(second), await row(untouched)];

    await expect(
      update([
        { id: first, fields: { salePrice: 1500.5 } },
        {
          id: second,
          fields: {
            name: "Arroz 'x' 500g",
            costPrice: 700,
            minStock: 9,
            description: 'Nueva',
            categoryId: otherCategoryA,
            barcode: ' 990001 ',
          },
        },
      ]),
    ).resolves.toEqual([true, true]);

    const after = [await row(first), await row(second), await row(untouched)];
    const { salePrice, version, updatedAt, ...kept } = after[0];
    expect(Number(salePrice)).toBe(1500.5);
    expect(version).toBe(before[0].version + 1);
    expect(Math.abs(updatedAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(before[0]).toMatchObject(kept);
    expect(after[1]).toMatchObject({
      name: "Arroz 'x' 500g",
      minStock: 9,
      description: 'Nueva',
      categoryId: otherCategoryA,
      barcode: '990001',
      salePrice: before[1].salePrice,
      taxRate: before[1].taxRate,
      taxCode: 'INC',
      sku: before[1].sku,
      stock: 10,
    });
    expect(Number(after[1].costPrice)).toBe(700);
    expect(after[2]).toEqual(before[2]);
    expect(await movements(first)).toEqual([]);
    expect(await audits(second)).toEqual([
      {
        action: 'PRODUCT_UPDATE',
        resource: 'Products',
        userId: fixture.userAId,
        organizationId: orgId,
        summary:
          'PRODUCT_UPDATE via import (name, barcode, description, costPrice, minStock, categoryId)',
      },
    ]);
  });

  it('writes nothing for a row that asks for what is stored', async () => {
    const id = await create();
    const before = await row(id);

    await expect(
      update(
        [
          {
            id,
            fields: { name: before.name, salePrice: 1000.001, taxRate: 19 },
            quantity: 10,
          },
        ],
        replace(),
      ),
    ).resolves.toEqual([false]);

    expect(await row(id)).toEqual(before);
    expect(await movements(id)).toEqual([]);
    expect(await audits(id)).toEqual([]);
  });

  it('removes the tax with a rate of 0 and follows the tax code rules', async () => {
    const id = await create();
    await update([{ id, fields: { taxable: false, taxRate: 0 } }]);
    expect(await row(id)).toMatchObject({ taxable: false, taxCode: null });
    expect(Number((await row(id)).taxRate)).toBe(0);

    await expect(update([{ id, fields: { taxCode: 'IVA' } }])).rejects.toThrow(
      'taxCode cannot be set when taxable is false',
    );
    await update([
      { id, fields: { taxable: true, taxRate: 8, taxCode: 'IVA' } },
    ]);
    expect(await row(id)).toMatchObject({ taxable: true, taxCode: 'IVA' });
    expect(Number((await row(id)).taxRate)).toBe(8);
  });

  it('refuses a price the stored promotion does not fit', async () => {
    const id = await create({
      promotionType: PromotionType.FIXED_PRICE,
      promotionValue: 800,
    });

    const refused = update([{ id, fields: { salePrice: 800 } }]);

    await expect(refused).rejects.toBeInstanceOf(ProductChangeRejected);
    await expect(refused).rejects.toMatchObject({
      productId: id,
      refusal: 'PROMOTION',
    });
    expect(Number((await row(id)).salePrice)).toBe(1000);
    await expect(update([{ id, fields: { salePrice: 900 } }])).resolves.toEqual(
      [true],
    );
  });

  it('refuses a barcode of a stored product or of an earlier row, and writes no row', async () => {
    const holder = await create();
    const first = await create();
    const second = await create();
    const { barcode } = await row(holder);

    await expect(
      update([
        { id: first, fields: { name: 'No queda' } },
        { id: second, fields: { barcode: barcode! } },
      ]),
    ).rejects.toMatchObject({ productId: second, refusal: 'BARCODE' });
    await expect(
      update([
        { id: first, fields: { barcode: 'IGUAL' } },
        { id: second, fields: { barcode: 'IGUAL' } },
      ]),
    ).rejects.toMatchObject({ productId: second, refusal: 'BARCODE' });

    expect((await row(first)).name).not.toBe('No queda');
    expect((await row(first)).barcode).not.toBe('IGUAL');
  });

  it('refuses products and categories of another organization, and inactive products', async () => {
    const mine = await create();
    const foreign = (
      await prisma.product.create({
        data: {
          name: 'Ajeno',
          sku: 'AJENO',
          salePrice: 1,
          costPrice: 1,
          categoryId: categoryB,
          organizationId: fixture.orgBId,
        },
      })
    ).id;
    const inactive = await create();
    await service.deactivate(inactive, orgId);
    const before = await row(mine);

    for (const [change, refusal] of [
      [{ id: foreign, fields: { name: 'Robado' } }, 'MISSING'],
      [{ id: inactive, fields: { name: 'Revivido' } }, 'MISSING'],
      [{ id: mine, fields: { categoryId: categoryB } }, 'CATEGORY'],
    ] as const) {
      await expect(
        update(
          [{ id: mine, fields: { name: 'No queda' } }, change].slice(
            change.id === mine ? 1 : 0,
          ),
        ),
      ).rejects.toMatchObject({ productId: change.id, refusal });
    }

    expect(await row(mine)).toEqual(before);
    expect((await row(foreign)).name).toBe('Ajeno');
    expect((await row(inactive)).active).toBe(false);
  });

  it('adds at the only site named and opens the site row it did not have', async () => {
    const id = await create();

    await update([{ id, fields: {}, quantity: 4 }], add(secondSite));

    expect(await sites(id)).toEqual({ main: 10, second: 4 });
    expect((await row(id)).stock).toBe(14);
    expect(await movements(id)).toEqual([
      expect.objectContaining({
        type: 'ADJUSTMENT_IN',
        quantity: 4,
        previousStock: 10,
        newStock: 14,
        reason: 'Importación: suma de existencias',
        userId: fixture.userAId,
        organizationId: orgId,
        locationId: secondSite,
      }),
    ]);
    expect(await audits(id)).toEqual([
      expect.objectContaining({
        action: 'PRODUCT_STOCK_ADJUST',
        summary:
          'PRODUCT_STOCK_ADJUST via import (locationId, quantity, reason)',
      }),
    ]);
    expect((await row(id)).version).toBe(1);
  });

  it('replaces the balance of one site, never the total', async () => {
    const id = await create();
    await update([{ id, fields: {}, quantity: 4 }], add(secondSite));

    await update(
      [{ id, fields: { salePrice: 1100 }, quantity: 6 }],
      replace(mainSite),
    );

    expect(await sites(id)).toEqual({ main: 6, second: 4 });
    expect((await row(id)).stock).toBe(10);
    expect((await movements(id)).find((m) => m.quantity < 0)).toMatchObject({
      type: 'ADJUSTMENT_OUT',
      quantity: -4,
      previousStock: 14,
      newStock: 10,
      reason: 'Importación: conteo físico',
      locationId: mainSite,
    });
  });

  it('ignores the quantity when the stock is not touched', async () => {
    const id = await create();

    await update([{ id, fields: {}, quantity: 99 }]);

    expect(await sites(id)).toEqual({ main: 10 });
    expect(await movements(id)).toEqual([]);
  });

  it('never leaves a site below what is reserved there', async () => {
    const id = await create();
    await prisma.$transaction((tx) =>
      applySiteStockDelta(tx, {
        organizationId: orgId,
        productId: id,
        locationId: mainSite,
        stockDelta: 0,
        reservedDelta: 3,
      }),
    );

    await expect(
      update([{ id, fields: {}, quantity: 2 }], replace()),
    ).rejects.toMatchObject({ productId: id, refusal: 'RESERVED' });
    expect(await sites(id)).toEqual({ main: 10 });

    await update([{ id, fields: {}, quantity: 3 }], replace());
    expect(await sites(id)).toEqual({ main: 3 });
  });

  it('refuses a quantity for a product whose units are not counted', async () => {
    const service_ = await create({ type: ProductType.SERVICE, stock: 0 });
    const untracked = await create({ tracksStock: false, stock: 0 });

    for (const id of [service_, untracked]) {
      await expect(
        update([{ id, fields: {}, quantity: 1 }], add()),
      ).rejects.toMatchObject({ productId: id, refusal: 'UNTRACKED' });
      await expect(
        update([{ id, fields: {}, quantity: 0 }], replace()),
      ).resolves.toEqual([false]);
      expect((await row(id)).stock).toBe(0);
    }
  });

  it('refuses a site of another organization', async () => {
    const id = await create();
    const foreignSite = (
      await prisma.location.findFirstOrThrow({
        where: { organizationId: fixture.orgBId },
      })
    ).id;

    await expect(
      update([{ id, fields: {}, quantity: 1 }], add(foreignSite)),
    ).rejects.toThrow('Location not found');
    expect(await sites(id)).toEqual({ main: 10 });
  });

  /** Runs `work` while a second writer holds its own uncommitted rows. */
  async function whileHeld(
    first: (tx: any) => Promise<unknown>,
    then: (tx: any) => Promise<unknown>,
    work: () => Promise<unknown>,
  ) {
    let started!: () => void;
    let release!: () => void;
    const holding = new Promise<void>((resolve) => (started = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const writer = prisma.$transaction(async (tx) => {
      await first(tx);
      started();
      await released;
      await then(tx);
    });
    await holding;
    const batch = work();
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await Promise.all([writer, batch]);
  }

  const sell = (tx: any, productId: string, units: number) =>
    applySiteStockDelta(tx, {
      organizationId: orgId,
      productId,
      locationId: mainSite,
      stockDelta: -units,
      reservedDelta: 0,
    });

  it('computes from the balance a concurrent sale leaves', async () => {
    const id = await create();

    await whileHeld(
      (tx) => sell(tx, id, 3),
      async () => {},
      () => update([{ id, fields: {}, quantity: 20 }], replace()),
    );

    expect((await row(id)).stock).toBe(20);
    expect(await sites(id)).toEqual({ main: 20 });
    expect(await movements(id)).toEqual([
      expect.objectContaining({
        quantity: 13,
        previousStock: 7,
        newStock: 20,
      }),
    ]);
  });

  it.each([5, 0])(
    'replaces with %d the balance a site opens while the batch waits',
    async (counted) => {
      const id = await create();
      const site = secondSite;

      // The site carried nothing: there was no row to lock beforehand.
      await whileHeld(
        (tx) =>
          applySiteStockDelta(tx, {
            organizationId: orgId,
            productId: id,
            locationId: site,
            stockDelta: 7,
            reservedDelta: 0,
          }),
        async () => {},
        () => update([{ id, fields: {}, quantity: counted }], replace(site)),
      );

      expect(await sites(id)).toEqual({ main: 10, second: counted });
      expect((await row(id)).stock).toBe(10 + counted);
      expect(await movements(id)).toEqual([
        expect.objectContaining({
          quantity: counted - 7,
          previousStock: 17,
          newStock: 10 + counted,
        }),
      ]);
    },
  );

  it('does not deadlock with a sale that references the product before moving its stock', async () => {
    const id = await create();

    // A sale inserts its line, whose foreign key pins the product, first.
    await whileHeld(
      (tx) =>
        tx.$queryRaw`SELECT 1 FROM "Product" WHERE "id" = ${id} FOR KEY SHARE`,
      (tx) => sell(tx, id, 3),
      () => update([{ id, fields: {}, quantity: 5 }], add()),
    );

    expect(await sites(id)).toEqual({ main: 12 });
  });
});
