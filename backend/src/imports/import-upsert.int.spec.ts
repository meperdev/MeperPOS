import {
  BadRequestException,
  ConflictException,
  ValidationPipe,
} from '@nestjs/common';
import { OrgRole, Prisma, ProductType, PromotionType } from '@prisma/client';
import { PrismaClient } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { ProductsService } from '../products/products.service';
import type { CreateProductDto } from '../products/dto/product.dto';
import { CustomersService } from '../customers/customers.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { applySiteStockDelta } from '../inventory/site-stock';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  ConfirmImportDto,
  type ConfirmImportProductsDto,
} from './dto/import.dto';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

/** The columns of a full product file, in the order the rows below use. */
const FULL = [
  'Nombre',
  'SKU',
  'Codigo de Barras',
  'Categoria',
  'Precio Venta',
  'Precio Costo',
  'Stock',
  'Stock Minimo',
  'Impuesto',
  'Descripcion',
];

describe('Import: existing products', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let products: ProductsService;
  let service: MultiSheetImportService;
  let actor: RequestUser;
  let orgId: string;
  let categoryId: string;
  const queries: string[] = [];
  let counted: PrismaClient;

  const importer = (client: unknown, productsService: ProductsService) =>
    new MultiSheetImportService(
      client as never,
      new PlanLimitService(client as never),
      productsService,
      new CustomersService(
        client as never,
        new PlanLimitService(client as never),
      ),
      {} as never,
      {} as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  const productsOn = (client: unknown) =>
    new ProductsService(
      client as never,
      {} as never,
      new PlanLimitService(client as never),
    );

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('import-upsert-int');
    prisma = fixture.prisma;
    orgId = fixture.orgAId;
    await prisma.organizationUser.create({
      data: {
        userId: fixture.userAId,
        organizationId: orgId,
        role: OrgRole.ADMIN,
        isPrimaryOwner: true,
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
  });

  async function empty() {
    const where = { organizationId: { in: [fixture.orgAId, fixture.orgBId] } };
    await prisma.inventoryMovement.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where });
    await prisma.product.deleteMany({ where });
    await prisma.category.deleteMany({ where });
    await prisma.customer.deleteMany({ where });
    await prisma.location.deleteMany({ where: { ...where, isDefault: false } });
  }

  beforeEach(async () => {
    await empty();
    categoryId = (
      await prisma.category.create({
        data: { name: 'Granos', organizationId: orgId },
      })
    ).id;
    products = productsOn(prisma);
    service = importer(prisma, products);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    service.onModuleDestroy();
    await counted?.$disconnect();
    await fixture.teardown(async () => {
      await empty();
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.organizationUser.deleteMany({ where });
      await prisma.location.deleteMany({ where });
    });
  });

  const seed = (sku: string, extra: Partial<CreateProductDto> = {}) =>
    products.create(
      {
        name: `Producto ${sku}`,
        sku,
        salePrice: 1000,
        costPrice: 600,
        taxable: true,
        taxRate: 19,
        stock: 10,
        minStock: 2,
        description: 'Original',
        categoryId,
        ...extra,
      },
      fixture.userAId,
      orgId,
    );

  /** Everything stored of a product, its site balances included. */
  const stored = (sku: string) =>
    prisma.product.findFirstOrThrow({
      where: { organizationId: orgId, sku },
      include: { locationStocks: { orderBy: { locationId: 'asc' } } },
    });

  const movements = () =>
    prisma.inventoryMovement.findMany({
      where: { organizationId: orgId, reason: { startsWith: 'Importación' } },
      orderBy: { quantity: 'asc' },
    });

  const secondSite = async () =>
    (
      await prisma.location.create({
        data: { organizationId: orgId, name: 'Bodega' },
      })
    ).id;

  const reserve = async (productId: string, units: number) => {
    const site = await prisma.location.findFirstOrThrow({
      where: { organizationId: orgId, isDefault: true },
    });
    await prisma.$transaction((tx) =>
      applySiteStockDelta(tx, {
        organizationId: orgId,
        productId,
        locationId: site.id,
        stockDelta: 0,
        reservedDelta: units,
      }),
    );
  };

  async function file(
    headers: string[],
    rows: ExcelJS.CellValue[][],
    name = 'Productos',
  ): Promise<Express.Multer.File> {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(name);
    worksheet.addRow(headers);
    for (const row of rows) worksheet.addRow(row);
    return {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      originalname: 'import.xlsx',
    } as Express.Multer.File;
  }

  const preview = async (
    headers: string[],
    rows: ExcelJS.CellValue[][],
    name?: string,
  ) =>
    service.startPreview(
      await file(headers, rows, name),
      fixture.userAId,
      orgId,
      OrgRole.ADMIN,
    );

  async function finished(jobId: string) {
    for (;;) {
      const status = service.getImportStatus(
        jobId,
        fixture.userAId,
        fixture.orgAId,
      );
      if (status.status === 'COMPLETED' || status.status === 'FAILED') {
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const confirm = (jobId: string, choice?: ConfirmImportProductsDto) =>
    service.confirmImport(
      jobId,
      fixture.userAId,
      orgId,
      OrgRole.ADMIN,
      choice && { products: choice, actor },
    );

  async function run(
    choice: ConfirmImportProductsDto | undefined,
    headers: string[],
    rows: ExcelJS.CellValue[][],
  ) {
    const { jobId } = await preview(headers, rows);
    await confirm(jobId, choice);
    return finished(jobId);
  }

  const update: ConfirmImportProductsDto = { existing: 'update' };
  const adding: ConfirmImportProductsDto = { existing: 'update', stock: 'add' };
  const replacing: ConfirmImportProductsDto = {
    existing: 'update',
    stock: 'replace',
  };

  const retry = (
    jobId: string,
    rowIndex: number,
    correctedData: Record<string, unknown>,
  ) =>
    service.retryImportRow(
      jobId,
      fixture.userAId,
      fixture.orgAId,
      { rowIndex, sheetId: 'productos', correctedData },
      OrgRole.ADMIN,
    );

  const codes = (status: { errors: Array<{ row: number; code: string }> }) =>
    status.errors.map(({ row, code }) => [row, code]);

  describe('S1 choice', () => {
    it.each([
      ['nothing is chosen', undefined],
      ['skip is chosen', { existing: 'skip', stock: 'replace' } as const],
    ])('changes nothing that exists when %s', async (_, choice) => {
      await seed('A-1');
      const before = await stored('A-1');

      const status = await run(choice, FULL, [
        ['Otro', 'A-1', '123', 'Aseo', 5000, 1, 99, 9, 0, 'Cambiada'],
        ['Nuevo', 'A-2', null, null, 100, null, 1],
      ]);

      expect(status).toMatchObject({
        importedCount: 1,
        skippedCount: 1,
        updated: 0,
        unchanged: 0,
        errorCount: 0,
      });
      expect(status.sheets[0]).toMatchObject({ skipped: 1, updated: 0 });
      expect(await stored('A-1')).toEqual(before);
      expect(await movements()).toEqual([]);
      expect(await prisma.category.count({ where: { name: 'Aseo' } })).toBe(0);
    });

    it('accepts a confirm without body and refuses other choices', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      });
      const validate = (body: unknown) =>
        pipe.transform(body, { type: 'body', metatype: ConfirmImportDto });

      expect((await validate(undefined))?.products).toBeUndefined();
      expect((await validate({})).products).toBeUndefined();
      await expect(
        validate({ products: { existing: 'update', stock: 'add' } }),
      ).resolves.toMatchObject({ products: { stock: 'add' } });
      for (const products of [
        {},
        { existing: 'yes' },
        { existing: 'update', stock: 'set' },
        { existing: 'update', locationId: 'x'.repeat(65) },
      ]) {
        await expect(validate({ products })).rejects.toThrow();
      }
    });
  });

  describe('S2 match', () => {
    const headers = ['Nombre', 'SKU', 'Codigo de Barras', 'Precio Venta'];
    const list = (rows: ExcelJS.CellValue[][]) =>
      run(update, [...headers, 'Stock'], rows);

    it('matches by exact SKU, else ignoring case only, then barcode', async () => {
      await seed('Café-1');
      await seed('b-2');
      await seed('B-2');
      await seed('C-3', { barcode: '777' });

      const status = await list([
        [null, 'CAFÉ-1', null, 1100],
        [null, 'B-2', null, 1200],
        [null, null, '777', 1300],
      ]);

      expect(status).toMatchObject({ updated: 3, errorCount: 0 });
      expect(Number((await stored('Café-1')).salePrice)).toBe(1100);
      expect(Number((await stored('B-2')).salePrice)).toBe(1200);
      expect(Number((await stored('b-2')).salePrice)).toBe(1000);
      expect(Number((await stored('C-3')).salePrice)).toBe(1300);
    });

    it('takes a SKU alike only without accents as another code, naming it', async () => {
      await seed('PIÑA');
      await seed('Café-1');
      const before = [await stored('PIÑA'), await stored('Café-1')];

      const status = await run(replacing, FULL, [
        ['Otra', 'PINA', null, null, 5000, null, 3],
        ['Otro', 'cafe-1', null, null, 5000, null, 3],
      ]);

      expect(codes(status)).toEqual([
        [2, 'MATCH_CONFLICT'],
        [3, 'MATCH_CONFLICT'],
      ]);
      expect(status.errors[0]).toMatchObject({ field: 'sku' });
      expect(status.errors[0].message).toContain('«PIÑA»');
      expect(status.errors[1].message).toContain('«Café-1»');
      expect(status).toMatchObject({ importedCount: 0, updated: 0 });
      expect([await stored('PIÑA'), await stored('Café-1')]).toEqual(before);
      expect(
        await prisma.product.count({ where: { organizationId: orgId } }),
      ).toBe(2);
    });

    it('never guesses between products, and names them', async () => {
      await seed('ab-1');
      await seed('AB-1');
      await seed('C-3', { barcode: '777' });
      await seed('D-4', { barcode: '888' });

      const status = await list([
        [null, 'Ab-1', null, 1],
        [null, 'C-3', '888', 1],
        [null, 'Z-9', '777', 1],
      ]);

      expect(codes(status)).toEqual([
        [2, 'MATCH_CONFLICT'],
        [3, 'MATCH_CONFLICT'],
        [4, 'MATCH_CONFLICT'],
      ]);
      expect(status.errors[1].message).toContain('«Producto D-4»');
      expect(status.errors[2].message).toContain('«Producto C-3»');
      expect(status).toMatchObject({ updated: 0, importedCount: 0 });
    });

    it('never matches a generated SKU: the stored IMP-001 stays', async () => {
      await seed('IMP-001', { name: 'El primero' });
      const before = await stored('IMP-001');

      const status = await run(update, FULL, [
        ['Otro producto', null, null, null, 5000, null, 3],
      ]);

      expect(status).toMatchObject({ importedCount: 1, updated: 0 });
      expect(await stored('IMP-001')).toEqual(before);
      expect((await stored('IMP-002')).name).toBe('Otro producto');
    });

    it('takes the second row of a product as a file duplicate', async () => {
      await seed('A-1', { barcode: '555' });

      const status = await list([
        [null, 'A-1', null, 1100],
        [null, 'a-1', null, 1200],
        [null, null, '555', 1300],
      ]);

      expect(codes(status)).toEqual([
        [3, 'DUPLICATE_SKU'],
        [4, 'DUPLICATE_BARCODE'],
      ]);
      expect(status).toMatchObject({ updated: 1 });
      expect(Number((await stored('A-1')).salePrice)).toBe(1100);
    });

    it('never updates or reactivates a deactivated product', async () => {
      const { id } = await seed('A-1');
      await products.deactivate(id, orgId);
      const before = await stored('A-1');
      const rows: ExcelJS.CellValue[][] = [[null, 'A-1', null, 5000]];

      const skipped = await run(undefined, headers, rows);
      const status = await list(rows);

      expect(skipped).toMatchObject({ skippedCount: 1, errorCount: 0 });
      expect(codes(status)).toEqual([[2, 'INACTIVE_PRODUCT']]);
      expect(status.errors[0].message).toContain('desactivado');
      expect(await stored('A-1')).toEqual(before);
    });

    it('never touches the product of another organization', async () => {
      const category = await prisma.category.create({
        data: { name: 'Granos', organizationId: fixture.orgBId },
      });
      const foreign = await prisma.product.create({
        data: {
          name: 'Ajeno',
          sku: 'A-1',
          barcode: '555',
          salePrice: 1,
          costPrice: 1,
          categoryId: category.id,
          organizationId: fixture.orgBId,
        },
      });

      const status = await run(replacing, FULL, [
        ['Mío', 'A-1', '555', null, 5000, null, 3],
      ]);

      expect(status).toMatchObject({ importedCount: 1, updated: 0 });
      expect(
        await prisma.product.findUnique({ where: { id: foreign.id } }),
      ).toEqual(foreign);
    });
  });

  describe('S3 only written cells', () => {
    it('changes only the price for a file with SKU and price', async () => {
      await seed('A-1', { barcode: '555', taxCode: 'INC' });
      const before = await stored('A-1');

      const status = await run(
        replacing,
        ['SKU', 'Precio Venta'],
        [['A-1', 1500]],
      );

      const after = await stored('A-1');
      expect(status).toMatchObject({ updated: 1, errorCount: 0 });
      expect(Number(after.salePrice)).toBe(1500);
      const { salePrice, version, updatedAt, ...kept } = after;
      expect(before).toMatchObject(kept);
      expect(await movements()).toEqual([]);
    });

    it('keeps everything stored when every cell is blank', async () => {
      await seed('A-1', { barcode: '555', taxCode: 'INC' });
      const before = await stored('A-1');

      const status = await run(replacing, FULL, [
        [null, 'A-1', null, null, null, null, null, null, null, null],
      ]);

      expect(status).toMatchObject({ updated: 0, unchanged: 1 });
      expect(await stored('A-1')).toEqual(before);
    });

    it('writes the written cells, and a written tax of 0 removes the tax', async () => {
      await seed('A-1', { taxCode: 'INC' });

      await run(update, FULL, [
        ['Nuevo', 'A-1', '999', 'aseo', 1500, 700, null, 5, 0, 'Otra'],
      ]);

      const after = await stored('A-1');
      expect(after).toMatchObject({
        name: 'Nuevo',
        barcode: '999',
        minStock: 5,
        taxable: false,
        taxCode: null,
        description: 'Otra',
        stock: 10,
      });
      expect(Number(after.costPrice)).toBe(700);
      expect(Number(after.taxRate)).toBe(0);
      const category = await prisma.category.findUniqueOrThrow({
        where: { id: after.categoryId },
      });
      expect(category.name).toBe('Aseo');
    });

    it('says which of type, tracking and SKU were not applied', async () => {
      await seed('A-1');
      const headers = [
        'SKU',
        'Precio Venta',
        'Tipo de Producto',
        'Maneja Inventario',
      ];

      const status = await run(update, headers, [
        ['a-1', 1500, 'Servicio', 'No'],
      ]);

      expect(await stored('A-1')).toMatchObject({
        sku: 'A-1',
        type: ProductType.PRODUCT,
        tracksStock: true,
      });
      expect(status.sheets[0].notices).toEqual([
        expect.objectContaining({
          code: 'NOT_UPDATED_FIELDS',
          count: 1,
          rows: [2],
          items: ['SKU', 'Tipo de Producto', 'Maneja Inventario'],
        }),
      ]);
    });

    it('writes no default when a failed update row is retried', async () => {
      await seed('A-1', {
        promotionType: PromotionType.FIXED_PRICE,
        promotionValue: 800,
      });
      const before = await stored('A-1');
      const failed = await run(
        replacing,
        ['SKU', 'Precio Venta'],
        [['A-1', 500]],
      );
      expect(codes(failed)).toEqual([[2, 'INVALID_PRICE']]);

      const status = await retry(failed.jobId, 2, { salePrice: '900' });

      expect(status).toMatchObject({ updated: 1, errorCount: 0 });
      const after = await stored('A-1');
      expect(Number(after.salePrice)).toBe(900);
      const { salePrice, version, updatedAt, ...kept } = after;
      expect(before).toMatchObject(kept);
    });
  });

  describe('S3 a create row corrected onto an existing product', () => {
    it('writes its written cells, never the defaults of a create', async () => {
      await seed('A-1');
      const before = await stored('A-1');
      const failed = await run(
        update,
        ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
        [[null, 'Z-9', 1500, 3]],
      );
      expect(codes(failed)).toEqual([[2, 'EMPTY_NAME']]);

      const status = await retry(failed.jobId, 2, { sku: 'A-1' });

      expect(status).toMatchObject({ updated: 1, errorCount: 0 });
      const after = await stored('A-1');
      expect(Number(after.salePrice)).toBe(1500);
      const { salePrice, version, updatedAt, ...kept } = after;
      expect(before).toMatchObject(kept);
    });
  });

  describe('S4 the rules of the edit', () => {
    it('bumps the version, leaves the audit entry and refuses a clash with the promotion', async () => {
      const { id } = await seed('A-1');
      await seed('B-2', {
        promotionType: PromotionType.FIXED_PRICE,
        promotionValue: 800,
      });
      const rows = [
        ['A-1', 1500],
        ['B-2', 500],
      ];

      const before = await preview(['SKU', 'Precio Venta'], rows);
      await confirm(before.jobId, update);
      const status = await finished(before.jobId);

      expect(before.sheets[0].existing?.blocked).toEqual([
        expect.objectContaining({ row: 3, code: 'INVALID_PRICE' }),
      ]);
      expect(codes(status)).toEqual([[3, 'INVALID_PRICE']]);
      expect((await stored('A-1')).version).toBe(1);
      expect(
        await prisma.auditLog.findMany({ where: { resourceId: id } }),
      ).toEqual([
        expect.objectContaining({
          action: 'PRODUCT_UPDATE',
          userId: fixture.userAId,
        }),
      ]);
      expect(Number((await stored('B-2')).salePrice)).toBe(1000);
    });
  });

  describe('S5 stock', () => {
    const headers = ['SKU', 'Stock'];

    it('adds or replaces at the only site, with one movement per change', async () => {
      await seed('A-1');

      await run(adding, headers, [['A-1', 5]]);
      expect((await stored('A-1')).stock).toBe(15);
      await run(replacing, headers, [['A-1', 4]]);
      expect((await stored('A-1')).stock).toBe(4);
      const same = await run(replacing, headers, [['A-1', 4]]);

      expect(same).toMatchObject({ unchanged: 1, updated: 0 });
      expect(await movements()).toEqual([
        expect.objectContaining({
          type: 'ADJUSTMENT_OUT',
          quantity: -11,
          reason: 'Importación: conteo físico',
        }),
        expect.objectContaining({
          type: 'ADJUSTMENT_IN',
          quantity: 5,
          reason: 'Importación: suma de existencias',
        }),
      ]);
    });

    it('asks for the site when there are several, and keeps the preview', async () => {
      await seed('A-1');
      const site = await secondSite();
      const before = await preview(headers, [['A-1', 3]]);
      const sites = before.sheets[0].existing!.sites;
      expect(sites.map(({ name, isDefault }) => [name, isDefault])).toEqual([
        ['Sede principal', true],
        ['Bodega', false],
      ]);
      const foreign = await prisma.location.create({
        data: { organizationId: fixture.orgBId, name: 'Ajena' },
      });

      await expect(confirm(before.jobId, replacing)).rejects.toThrow(
        'Elige la sede donde se aplica el stock del archivo',
      );
      await expect(
        confirm(before.jobId, { ...replacing, locationId: foreign.id }),
      ).rejects.toThrow('La sede seleccionada no es válida');

      // The per-choice numbers are those of the default site.
      expect(before.sheets[0].existing!.willUpdate).toEqual({
        keep: 0,
        add: 1,
        replace: 1,
      });

      await confirm(before.jobId, { ...replacing, locationId: site });
      const status = await finished(before.jobId);

      expect(status).toMatchObject({ updated: 1, errorCount: 0 });
      expect((await stored('A-1')).stock).toBe(13);
      expect(
        (await stored('A-1')).locationStocks.map((row) => row.stock).sort(),
      ).toEqual([10, 3]);
    });

    it('refuses to go below the reserved units, and a quantity without inventory', async () => {
      const { id } = await seed('A-1');
      await reserve(id, 4);
      await seed('S-1', { type: ProductType.SERVICE, stock: 0 });

      const status = await run(replacing, headers, [
        ['A-1', 2],
        ['S-1', 5],
      ]);

      expect(codes(status)).toEqual([
        [2, 'STOCK_BELOW_RESERVED'],
        [3, 'INVALID_STOCK'],
      ]);
      expect((await stored('A-1')).stock).toBe(10);
      expect(await movements()).toEqual([]);
    });

    it('ignores a damaged stock cell when the stock is not touched', async () => {
      await seed('A-1');
      const columns = ['SKU', 'Precio Venta', 'Stock'];
      const rows = [['A-1', 1500, 'muchas']];

      const added = await run(adding, columns, rows);
      expect(codes(added)).toEqual([[2, 'INVALID_STOCK']]);
      expect(Number((await stored('A-1')).salePrice)).toBe(1000);

      const kept = await run(update, columns, rows);
      expect(kept).toMatchObject({ updated: 1, errorCount: 0 });
      expect((await stored('A-1')).stock).toBe(10);
    });

    it('opens the stock of a new product on the default site', async () => {
      await seed('A-1');
      const site = await secondSite();

      await run({ ...replacing, locationId: site }, FULL, [
        ['Uno', 'A-1', null, null, null, null, 3],
        ['Dos', 'N-1', null, null, 100, null, 7],
      ]);

      const main = await prisma.location.findFirstOrThrow({
        where: { organizationId: orgId, isDefault: true },
      });
      expect((await stored('N-1')).locationStocks).toEqual([
        expect.objectContaining({ locationId: main.id, stock: 7 }),
      ]);
    });
  });

  describe('S6 all or nothing, never twice', () => {
    const rows = [
      ['A-1', 5],
      ['B-2', 5],
    ];

    it('goes one by one after a certain rollback', async () => {
      await seed('A-1');
      await seed('B-2');
      const real = products.updateBatch.bind(products);
      const spy = jest
        .spyOn(products, 'updateBatch')
        .mockRejectedValueOnce(new ConflictException('boom'))
        .mockImplementation(real);

      const status = await run(adding, ['SKU', 'Stock'], rows);

      expect(status).toMatchObject({ updated: 2, errorCount: 0 });
      expect(spy.mock.calls.map(([changes]) => changes.length)).toEqual([
        2, 1, 1,
      ]);
      expect((await stored('A-1')).stock).toBe(15);
    });

    it('never applies again a row whose outcome is unknown', async () => {
      await seed('A-1');
      await seed('B-2');
      const real = products.updateBatch.bind(products);
      const spy = jest
        .spyOn(products, 'updateBatch')
        .mockImplementation(async (...args) => {
          await real(...args);
          throw new Error('connection lost');
        });

      const status = await run(adding, ['SKU', 'Stock'], rows);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(codes(status)).toEqual([
        [2, 'UNCONFIRMED'],
        [3, 'UNCONFIRMED'],
      ]);
      expect(status.errors[0]).toMatchObject({ editableFields: [] });
      await expect(retry(status.jobId, 2, {})).rejects.toThrow(
        ConflictException,
      );
      expect((await stored('A-1')).stock).toBe(15);
    });

    it('does not update, on retry, a product the same file created', async () => {
      const failed = await run(adding, FULL, [
        ['Uno', 'N-1', null, null, 100, null, 7],
        ['Uno otra vez', 'N-1', null, null, 200, null, 7],
      ]);

      const status = await retry(failed.jobId, 3, {});

      expect(codes(status)).toEqual([[3, 'DUPLICATE_SKU']]);
      expect((await stored('N-1')).stock).toBe(7);
      expect(Number((await stored('N-1')).salePrice)).toBe(100);
    });
  });

  describe('S7 price lists', () => {
    const headers = ['SKU', 'Precio Venta'];

    it('accepts one when a row matches, and says what the others lack', async () => {
      await seed('A-1');
      const rows = [
        ['A-1', 1500],
        ['Z-9', 100],
      ];

      const before = await preview(headers, rows);
      await confirm(before.jobId, update);
      const status = await finished(before.jobId);

      expect(before).toMatchObject({
        willCreate: 0,
        errorCount: 1,
        existingCount: 1,
      });
      expect(before.sheets[0]).toMatchObject({
        rejected: false,
        missingRequiredFields: [],
      });
      expect(status).toMatchObject({ updated: 1, errorCount: 1 });
      expect(status.errors[0].message).toBe(
        'No existe un producto con este código. Para crearlo falta: «Nombre», «Stock».',
      );

      const retried = await retry(status.jobId, 3, {
        name: 'Nuevo',
        stock: '2',
      });
      expect(retried).toMatchObject({ errorCount: 0, importedCount: 1 });
      expect((await stored('Z-9')).stock).toBe(2);
    });

    it('rejects one that matches nothing, for its missing columns', async () => {
      await seed('A-1');

      const before = await preview(headers, [['Z-9', 100]]);

      expect(before.sheets[0]).toMatchObject({
        rejected: true,
        rejectionMessage:
          'Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega las columnas «Nombre», «Stock».',
        existing: null,
      });
    });
  });

  describe('S8 counted apart', () => {
    const rows: ExcelJS.CellValue[][] = [
      ['Nuevo', 'N-1', null, null, 100, null, 1],
      [null, 'A-1', null, 'Aseo', 1500, null, 3],
      [null, 'B-2', null, null, 1000, null, 10],
      [null, 'C-3', null, null, -1, null, 1],
      [null, 'D-4', null, null, null, null, 1],
      [null, 'E-5', null, null, null, null, 1],
    ];

    async function catalogue() {
      for (const sku of ['A-1', 'B-2', 'C-3']) await seed(sku);
      const { id } = await seed('D-4');
      await reserve(id, 4);
    }

    it('shows before and after of what exists', async () => {
      await catalogue();

      const before = await preview(FULL, rows);

      expect(before).toMatchObject({
        willCreate: 1,
        errorCount: 1,
        existingCount: 4,
      });
      const main = before.sheets[0].existing!.sites[0].id;
      expect(before.sheets[0].existing).toMatchObject({
        matched: 4,
        withChanges: 1,
        withStock: 4,
        blockedCount: { keep: 1, add: 1, replace: 2 },
        willUpdate: { keep: 1, add: 3, replace: 1 },
        newCategories: ['Aseo'],
        blocked: [
          {
            row: 5,
            code: 'INVALID_PRICE',
            field: 'salePrice',
            choices: ['keep', 'add', 'replace'],
          },
          {
            row: 6,
            code: 'STOCK_BELOW_RESERVED',
            field: 'stock',
            choices: ['replace'],
          },
        ],
      });
      expect(before.sheets[0].existing!.changes[0]).toEqual({
        row: 3,
        name: 'Producto A-1',
        sku: 'A-1',
        fields: [
          { field: 'salePrice', before: '1000', after: '1500' },
          { field: 'category', before: 'Granos', after: 'Aseo' },
        ],
        stock: { file: 3, current: { [main]: 10 } },
        choices: { [main]: ['keep', 'add', 'replace'] },
      });
      // Nothing to change without the stock; replacing row 6 would fail.
      expect(
        before.sheets[0].existing!.changes.map(({ choices }) => choices[main]),
      ).toEqual([['keep', 'add', 'replace'], ['add'], ['add']]);
      expect(before.sheets[0].existing!.changes.map(({ row }) => row)).toEqual([
        3, 4, 6,
      ]);
      expect(await prisma.category.count({ where: { name: 'Aseo' } })).toBe(0);
    });

    it.each([
      // skipped, updated, unchanged, errors
      ['skip', undefined, 4, 0, 0, 1],
      // Blocked without the stock: row 5 only.
      ['keep', update, 0, 1, 2, 2],
      ['add', adding, 0, 3, 0, 2],
      // Plus the reserved units of row 6.
      ['replace', replacing, 0, 1, 1, 3],
    ] as const)(
      'runs what the preview said with %s',
      async (_, choice, skipped, updated, unchanged, errors) => {
        await catalogue();
        const before = await preview(FULL, rows);
        const { existing } = before.sheets[0];

        await confirm(before.jobId, choice);
        const status = await finished(before.jobId);

        expect(status).toMatchObject({
          importedCount: before.willCreate,
          skippedCount: skipped,
          updated,
          unchanged,
          errorCount: errors,
        });
        const mode = _ === 'skip' ? undefined : _;
        const blocked = mode ? existing!.blockedCount[mode] : 0;
        expect(updated).toBe(mode ? existing!.willUpdate[mode] : 0);
        expect(
          existing!.blocked.filter(
            ({ choices }) => mode && choices.includes(mode),
          ),
        ).toHaveLength(blocked);
        expect(errors).toBe(before.errorCount + blocked);
        expect(skipped + updated + unchanged).toBe(existing!.matched - blocked);
        expect(status.sheets[0]).toMatchObject({
          skipped,
          updated,
          unchanged,
          processedRows: 6,
        });
      },
    );
  });

  describe('S12 categories only an update would create', () => {
    it('lists them, with those it would reactivate, not those of creates or refused rows', async () => {
      for (const sku of ['A-1', 'B-2', 'C-3', 'D-4']) await seed(sku);
      await prisma.category.create({
        data: { name: 'Vieja', active: false, organizationId: orgId },
      });

      const before = await preview(
        ['Nombre', 'SKU', 'Categoria', 'Precio Venta', 'Stock'],
        [
          ['Nuevo', 'N-1', 'Lácteos', 100, 1],
          [null, 'A-1', 'lácteos', null, null],
          [null, 'B-2', 'vieja', null, null],
          [null, 'C-3', 'Rechazada', -1, null],
          [null, 'D-4', 'Granos', null, null],
        ],
      );

      expect(before.sheets[0].existing!.newCategories).toEqual(['Vieja']);
      expect(before.sheets[0].existing!.willUpdate.keep).toBe(2);
    });
  });

  describe('S9 generated SKUs', () => {
    const headers = ['Nombre', 'SKU', 'Precio Venta', 'Stock'];

    it('takes the next free number, the same in the preview and the run', async () => {
      await seed('IMP-001');
      await seed('imp-003');

      const before = await preview(headers, [
        ['Uno', null, 100, 1],
        ['Dos', 'IMP-002', 100, 1],
        ['Tres', null, 100, 1],
      ]);
      await confirm(before.jobId);
      await finished(before.jobId);

      expect(before.sheets[0].sample.map(({ values }) => values.sku)).toEqual([
        'IMP-004',
        'IMP-002',
        'IMP-005',
      ]);
      expect((await stored('IMP-004')).name).toBe('Uno');
      expect((await stored('IMP-005')).name).toBe('Tres');
    });

    it('does not copy the catalogue when a file without codes is imported again', async () => {
      const rows = [['Azúcar', null, 100, 1]];
      await run(undefined, headers, rows);

      const again = await run(undefined, headers, [['azucar', null, 100, 1]]);

      expect(codes(again)).toEqual([[2, 'DUPLICATE_NAME']]);
      expect(again.errors[0].message).toContain('SKU');
      expect(
        await prisma.product.count({ where: { organizationId: orgId } }),
      ).toBe(1);
    });
  });

  describe('S10 queries by batch, not by row', () => {
    it('updates 2 or 150 products with the same number of queries', async () => {
      counted = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
      counted.$on(
        'query' as never,
        ((event: { query: string }) => queries.push(event.query)) as never,
      );
      service.onModuleDestroy();
      service = importer(counted, productsOn(counted));
      const measure = async (from: number, count: number) => {
        const skus = Array.from({ length: count }, (_, i) => `Q-${from + i}`);
        await products.createBatch(
          skus.map((sku) => ({
            name: sku,
            sku,
            salePrice: 100,
            costPrice: 50,
            stock: 1,
            minStock: 0,
            categoryId,
          })),
          fixture.userAId,
          orgId,
        );
        queries.length = 0;
        const status = await run(
          replacing,
          ['SKU', 'Precio Venta', 'Stock'],
          skus.map((sku) => [sku, 200, 9]),
        );
        expect(status).toMatchObject({ updated: count, errorCount: 0 });
        return queries.length;
      };

      expect(await measure(0, 150)).toBe(await measure(500, 2));
    }, 30_000);
  });

  it('S6 never applies twice a commit reported as an expired transaction', async () => {
    await seed('A-1');
    const real = products.updateBatch.bind(products);
    jest
      .spyOn(products, 'updateBatch')
      .mockImplementationOnce(async (...args) => {
        await real(...args);
        throw new Prisma.PrismaClientKnownRequestError(
          'Transaction already closed: A commit cannot be executed on an expired transaction.',
          { code: 'P2028', clientVersion: 'test' },
        );
      });

    const status = await run(adding, ['SKU', 'Stock'], [['A-1', 5]]);

    expect((await stored('A-1')).stock).toBe(15);
    expect(await movements()).toHaveLength(1);
    expect(codes(status)).toEqual([[2, 'UNCONFIRMED']]);
  });

  it('S13 refuses a confirm whose preview was replaced while the site was read', async () => {
    await seed('A-1');
    const rows = [['A-1', 5]];
    const first = await preview(['SKU', 'Stock'], rows);
    const loadSites = prisma.location.findMany.bind(prisma.location);
    let second = '';
    jest.spyOn(prisma.location, 'findMany').mockImplementationOnce((async (
      args: never,
    ) => {
      second = (await preview(['SKU', 'Stock'], rows)).jobId;
      return loadSites(args);
    }) as never);

    await expect(confirm(first.jobId, adding)).rejects.toThrow(
      'No se encontró la importación',
    );
    await confirm(second, adding);
    await finished(second);

    expect((await stored('A-1')).stock).toBe(15);
  });

  it('S7 creates a row of a price list corrected one field at a time', async () => {
    await seed('A-1');
    const headers = ['SKU', 'Precio Venta'];
    const { jobId } = await preview(headers, [
      ['A-1', 1500],
      ['NUEVO', 2000],
    ]);
    await confirm(jobId, undefined);
    await finished(jobId);
    const correct = (correctedData: Record<string, unknown>) =>
      service.retryImportRow(
        jobId,
        fixture.userAId,
        fixture.orgAId,
        { rowIndex: 3, sheetId: 'productos', correctedData },
        OrgRole.ADMIN,
      );

    expect((await correct({ name: 'Nuevo' })).errors[0].field).toBe('stock');
    expect((await correct({ stock: '4' })).errorCount).toBe(0);

    expect(await stored('NUEVO')).toMatchObject({ name: 'Nuevo', stock: 4 });
  });

  it('S10 reads a catalogue of thousands of products', async () => {
    const count = 10_000;
    const organization = { where: { id: orgId } };
    const { plan } = await prisma.organization.findUniqueOrThrow(organization);
    await prisma.organization.update({
      ...organization,
      data: { plan: 'PRO' },
    });
    // In parts, as the importer writes: one transaction for all of them can
    // outlast its 30 seconds on a slow disk.
    const part = 1_000;
    for (let from = 0; from < count; from += part) {
      await products.createBatch(
        Array.from({ length: part }, (_, index) => ({
          name: `Grande ${from + index}`,
          sku: `GR-${from + index}`,
          salePrice: 100,
          costPrice: 50,
          stock: 3,
          categoryId,
        })) as never,
        fixture.userAId,
        orgId,
      );
    }

    const review = await preview(
      ['SKU', 'Precio Venta', 'Stock'],
      [['GR-9999', 200, 4]],
    );

    await prisma.organization.update({ ...organization, data: { plan } });
    // Within this test's time: the hooks have less.
    await empty();

    expect(review.sheets[0].existing).toMatchObject({
      matched: 1,
      willUpdate: { keep: 1, add: 1, replace: 1 },
    });
    expect(
      Object.values(review.sheets[0].existing!.changes[0].stock!.current),
    ).toEqual([3]);
  }, 180_000);

  describe('S13 corrections', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const productCount = () =>
      prisma.product.count({ where: { organizationId: orgId } });
    const rows: ExcelJS.CellValue[][] = [['Cambiado', 'A-1', null, null, 5000]];

    // Form fields `products[0][existing]=skip` reach the pipe as such a list.
    it.each([
      [[]],
      [[[]]],
      [[{ existing: 'skip' }]],
      [[{ existing: 'update' }]],
      ['update'],
    ])('never updates with products = %j', async (products) => {
      await seed('A-1');
      const before = await stored('A-1');

      await expect(
        pipe.transform(
          { products },
          { type: 'body', metatype: ConfirmImportDto },
        ),
      ).rejects.toThrow();

      // And the service, were such a body to reach it.
      const status = await run(
        products as unknown as ConfirmImportProductsDto,
        FULL,
        rows,
      );
      expect(status).toMatchObject({
        importedCount: 0,
        skippedCount: 1,
        updated: 0,
      });
      expect(await stored('A-1')).toEqual(before);
      expect(await productCount()).toBe(1);
    });

    it('takes a null stock choice as do not touch', async () => {
      await seed('A-1');
      const body = await pipe.transform(
        { products: { existing: 'update', stock: null } },
        { type: 'body', metatype: ConfirmImportDto },
      );

      const status = await run(body.products, FULL, [
        [null, 'A-1', null, null, 1500, null, 3],
      ]);

      expect(status).toMatchObject({ updated: 1, errorCount: 0 });
      expect((await stored('A-1')).stock).toBe(10);
      expect(await movements()).toEqual([]);
    });

    const foreignSite = async () =>
      (
        await prisma.location.create({
          data: { organizationId: fixture.orgBId, name: 'Ajena' },
        })
      ).id;

    it('validates the site of a preview that had no match', async () => {
      const locationId = await foreignSite();
      const before = await preview(FULL, [
        ['Nuevo', 'N-1', null, null, 100, null, 1],
      ]);

      await expect(
        confirm(before.jobId, { ...adding, locationId }),
      ).rejects.toThrow(BadRequestException);
      await secondSite();
      await expect(confirm(before.jobId, replacing)).rejects.toThrow(
        'Elige la sede donde se aplica el stock del archivo',
      );

      expect(await productCount()).toBe(0);
      await confirm(before.jobId, update);
      expect(await finished(before.jobId)).toMatchObject({ importedCount: 1 });
    });

    it('refuses a site deactivated since the preview, which stays usable', async () => {
      await seed('A-1');
      const site = await secondSite();
      const before = await preview(['SKU', 'Stock'], [['A-1', 5]]);
      await prisma.location.update({
        where: { id: site },
        data: { active: false },
      });

      await expect(
        confirm(before.jobId, { ...adding, locationId: site }),
      ).rejects.toThrow(BadRequestException);

      expect((await stored('A-1')).stock).toBe(10);
      await confirm(before.jobId, adding);
      await finished(before.jobId);
      expect((await stored('A-1')).stock).toBe(15);
    });

    it('starts one run for a double confirm', async () => {
      await seed('A-1');
      const before = await preview(['SKU', 'Stock'], [['A-1', 5]]);
      const start = async () => confirm(before.jobId, adding);

      const results = await Promise.allSettled([start(), start()]);
      await finished(before.jobId);

      // Either may take the job: both read the sites first.
      const refused = results.filter((result) => result.status === 'rejected');
      expect(refused).toEqual([
        { status: 'rejected', reason: expect.any(ConflictException) },
      ]);
      expect((await stored('A-1')).stock).toBe(15);
    });

    it.each([
      ['skip', undefined],
      ['update', replacing],
    ])(
      'never creates from a matched row when its batch falls back (%s)',
      async (_, choice) => {
        await seed('P-1');
        const before = await stored('P-1');
        const headers = [
          'Nombre',
          'SKU',
          'Codigo de Barras',
          'Precio Venta',
          'Precio Costo',
          'Stock',
        ];

        // The first price does not fit its column: the batch rolls back.
        const review = await preview(headers, [
          ['Nuevo', 'NEW-1', 'B-9', 150000000, 1, 1],
          ['Arroz', 'p-1', 'B-9', 1500, 900, 4],
        ]);
        await confirm(review.jobId, choice);
        const status = await finished(review.jobId);

        expect(
          review.sheets[0].errors.map(({ row, code }) => [row, code]),
        ).toEqual([[3, 'DUPLICATE_BARCODE']]);
        expect(codes(status)).toEqual([
          [2, 'IMPORT_ROW_FAILED'],
          [3, 'DUPLICATE_BARCODE'],
        ]);
        expect(status).toMatchObject({
          importedCount: 0,
          skippedCount: 0,
          updated: 0,
          processedRows: 2,
        });
        expect(await stored('P-1')).toEqual(before);
        expect(await productCount()).toBe(1);
      },
    );

    it('never creates from a matched row retried after its code changed', async () => {
      const { id } = await seed('A-1', {
        promotionType: PromotionType.FIXED_PRICE,
        promotionValue: 800,
      });
      const failed = await run(update, FULL, [
        ['Uno', 'A-1', null, null, 500, null, 1],
      ]);
      await prisma.product.update({ where: { id }, data: { sku: 'A-9' } });

      const status = await retry(failed.jobId, 2, { salePrice: '900' });

      expect(codes(status)).toEqual([[2, 'MATCH_CONFLICT']]);
      expect(status).toMatchObject({ importedCount: 0, updated: 0 });
      expect(await productCount()).toBe(1);
      // Its new SKU, written by the person, is applied.
      const fixed = await retry(failed.jobId, 2, { sku: 'A-9' });
      expect(fixed).toMatchObject({ updated: 1, errorCount: 0 });
      expect(Number((await stored('A-9')).salePrice)).toBe(900);
    });

    it('never creates from a row that matched only on a retry', async () => {
      const { id } = await seed('A-1', {
        promotionType: PromotionType.FIXED_PRICE,
        promotionValue: 800,
      });
      const failed = await run(update, FULL, [
        ['Uno', 'Z-9', null, null, 500, null, 'x'],
      ]);
      const matched = await retry(failed.jobId, 2, { sku: 'A-1', stock: '1' });
      expect(codes(matched)).toEqual([[2, 'INVALID_PRICE']]);
      await prisma.product.update({ where: { id }, data: { sku: 'A-9' } });

      const status = await retry(failed.jobId, 2, { salePrice: '900' });
      // A blank code is not a code written by the person.
      const blank = await retry(failed.jobId, 2, { sku: ' ' });

      expect(codes(status)).toEqual([[2, 'MATCH_CONFLICT']]);
      expect(codes(blank)).toEqual([[2, 'MATCH_CONFLICT']]);
      expect(await productCount()).toBe(1);
    });

    it('applies a retry once however many times it arrives at once', async () => {
      await seed('A-1', {
        promotionType: PromotionType.FIXED_PRICE,
        promotionValue: 800,
      });
      const failed = await run(
        adding,
        ['SKU', 'Precio Venta', 'Stock'],
        [['A-1', 500, 5]],
      );
      const again = () => retry(failed.jobId, 2, { salePrice: '900' });

      const results = await Promise.allSettled([again(), again(), again()]);

      expect(results.map(({ status }) => status)).toEqual([
        'fulfilled',
        'rejected',
        'rejected',
      ]);
      for (const result of results.slice(1)) {
        expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
          ConflictException,
        );
      }
      expect((await stored('A-1')).stock).toBe(15);
      expect(await movements()).toHaveLength(1);
      expect(
        service.getImportStatus(failed.jobId, fixture.userAId, fixture.orgAId),
      ).toMatchObject({ updated: 1, errorCount: 0 });
    });

    it('says with which choices each listed row changes, at each site', async () => {
      const { id } = await seed('A-1');
      const site = await secondSite();
      await prisma.$transaction((tx) =>
        applySiteStockDelta(tx, {
          organizationId: orgId,
          productId: id,
          locationId: site,
          stockDelta: 5,
          reservedDelta: 4,
        }),
      );

      const review = await preview(['SKU', 'Stock'], [['A-1', 2]]);

      const existing = review.sheets[0].existing!;
      const main = existing.sites[0].id;
      expect(existing.changes[0].choices).toEqual({
        [main]: ['add', 'replace'],
        [site]: ['add'],
      });
    });

    it('lists the rows that change with a choice past quantity-only ones', async () => {
      const quantities = Array.from({ length: 21 }, (_, i) => `Q-${i}`);
      for (const sku of [...quantities, 'Z-1']) await seed(sku);

      const review = await preview(
        ['SKU', 'Precio Venta', 'Stock'],
        [...quantities.map((sku) => [sku, null, 10]), ['Z-1', 1500, null]],
      );

      const { changes, sites } = review.sheets[0].existing!;
      const listed = (choice: string) =>
        changes
          .filter((change) =>
            (change.choices[sites[0].id] as string[]).includes(choice),
          )
          .map(({ sku }) => sku);
      // Replacing 10 by 10 and not touching the stock change nothing.
      expect(listed('keep')).toEqual(['Z-1']);
      expect(listed('replace')).toEqual(['Z-1']);
      expect(listed('add').slice(0, 20)).toEqual(quantities.slice(0, 20));
    }, 30_000);
  });

  describe('S11 the other sheets', () => {
    it('keeps creating customers only', async () => {
      const headers = ['Nombre', 'Tipo de Documento', 'Documento'];
      const customers = [['Ana', 'CC', '1']];
      const first = await preview(headers, customers, 'Clientes');
      await confirm(first.jobId, replacing);
      await finished(first.jobId);

      const before = await preview(headers, [['Otra', 'CC', '1']], 'Clientes');
      await confirm(before.jobId, replacing);
      const status = await finished(before.jobId);

      expect(before.sheets[0].existing).toBeNull();
      expect(codes(status)).toEqual([[2, 'DUPLICATE_DOCUMENT']]);
      expect(
        await prisma.customer.findMany({ where: { organizationId: orgId } }),
      ).toEqual([expect.objectContaining({ name: 'Ana' })]);
    });
  });
});
