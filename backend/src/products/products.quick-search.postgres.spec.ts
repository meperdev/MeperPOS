import { Prisma } from '@prisma/client';
import { ProductsService } from './products.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

/**
 * Which product a code answers with, against a real PostgreSQL: the barcode
 * carrier wins over another product's SKU, and the code is compared as text,
 * never as an ILIKE pattern.
 */
describe('ProductsService quickSearch (real PostgreSQL)', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let service: ProductsService;
  let categoryAId: string;
  let categoryBId: string;
  let warehouseId: string;
  let sequence = 0;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('quick-search');
    prisma = fixture.prisma;
    service = new ProductsService(prisma as never, {} as never, {} as never);

    const [categoryA, categoryB] = await Promise.all(
      [fixture.orgAId, fixture.orgBId].map((organizationId) =>
        prisma.category.create({
          data: { name: `Quick ${organizationId}`, organizationId },
        }),
      ),
    );
    categoryAId = categoryA.id;
    categoryBId = categoryB.id;

    await prisma.location.create({
      data: {
        organizationId: fixture.orgAId,
        name: 'Principal',
        isDefault: true,
      },
    });
    const warehouse = await prisma.location.create({
      data: { organizationId: fixture.orgAId, name: 'Bodega' },
    });
    warehouseId = warehouse.id;
  });

  afterEach(async () => {
    const where = {
      organizationId: { in: [fixture.orgAId, fixture.orgBId] },
    };
    await prisma.productStock.deleteMany({ where });
    await prisma.product.deleteMany({ where });
  });

  afterAll(async () => {
    await fixture.teardown(async () => {
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.location.deleteMany({ where });
      await prisma.category.deleteMany({ where });
    });
  });

  const createProduct = (
    data: { sku: string; barcode?: string; active?: boolean },
    org: 'A' | 'B' = 'A',
  ) => {
    sequence += 1;
    return prisma.product.create({
      data: {
        name: `Quick ${sequence}`,
        salePrice: new Prisma.Decimal(1000),
        costPrice: new Prisma.Decimal(500),
        stock: 7,
        minStock: 1,
        organizationId: org === 'A' ? fixture.orgAId : fixture.orgBId,
        categoryId: org === 'A' ? categoryAId : categoryBId,
        ...data,
      },
    });
  };

  const search = (code: string, locationId?: string) =>
    service.quickSearch(code, fixture.orgAId, locationId);

  it('answers with the barcode carrier when it was created before the SKU twin', async () => {
    const carrier = await createProduct({ sku: 'A-1', barcode: '7701' });
    await createProduct({ sku: '7701' });

    expect((await search('7701'))?.id).toBe(carrier.id);
  });

  it('answers with the barcode carrier when the SKU twin was created first', async () => {
    await createProduct({ sku: '7702' });
    const carrier = await createProduct({ sku: 'A-2', barcode: '7702' });

    expect((await search('7702'))?.id).toBe(carrier.id);
  });

  it('prefers the exact barcode over one that only differs in case', async () => {
    await createProduct({ sku: 'B-LOW', barcode: 'abc-9' });
    const exact = await createProduct({ sku: 'B-UP', barcode: 'ABC-9' });
    const lower = await search('abc-9');

    expect((await search('ABC-9'))?.id).toBe(exact.id);
    expect(lower?.barcode).toBe('abc-9');
  });

  it('prefers a barcode that differs in case over an exact SKU', async () => {
    await createProduct({ sku: 'MIX-7' });
    const carrier = await createProduct({ sku: 'C-1', barcode: 'mix-7' });

    expect((await search('MIX-7'))?.id).toBe(carrier.id);
  });

  it('prefers the exact SKU over one that only differs in case', async () => {
    await createProduct({ sku: 'sku-case' });
    const exact = await createProduct({ sku: 'SKU-CASE' });

    expect((await search('SKU-CASE'))?.id).toBe(exact.id);
    expect((await search('sku-case'))?.sku).toBe('sku-case');
  });

  it('answers with the SKU, ignoring case, when no barcode matches', async () => {
    const product = await createProduct({ sku: 'Only-Sku', barcode: '999' });

    expect((await search('only-sku'))?.id).toBe(product.id);
  });

  it('does not read _ or % in a code as wildcards', async () => {
    await createProduct({ sku: 'AB1', barcode: '12345678' });

    expect(await search('A_1')).toBeNull();
    expect(await search('%%%%')).toBeNull();
    expect(await search('1234%')).toBeNull();
    expect(await search('1234567_')).toBeNull();
  });

  it.each(['A_1', '50%', 'A\\1', 'END\\'])(
    'finds the SKU %s as literal text',
    async (sku) => {
      const product = await createProduct({ sku });

      expect((await search(sku))?.id).toBe(product.id);
    },
  );

  it('ignores inactive products and other organizations', async () => {
    await createProduct({ sku: 'D-1', barcode: '8801', active: false });
    await createProduct({ sku: 'D-2', barcode: '8801' }, 'B');
    const own = await createProduct({ sku: '8801' });

    expect((await search('8801'))?.id).toBe(own.id);
    expect(await search('D-1')).toBeNull();
    expect(await search('D-2')).toBeNull();
  });

  it('projects the balance of the requested site', async () => {
    const product = await createProduct({ sku: 'E-1', barcode: '9901' });
    await prisma.productStock.create({
      data: {
        organizationId: fixture.orgAId,
        locationId: warehouseId,
        productId: product.id,
        stock: 3,
        reservedStock: 0,
      },
    });

    // The aggregate is the principal site's 7 plus the warehouse's 3.
    expect(await search('9901')).toMatchObject({ stock: 10 });
    expect(await search('9901', warehouseId)).toMatchObject({ stock: 3 });
  });
});
