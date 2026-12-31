import type { Prisma } from '@prisma/client';
import { ForbiddenException } from '@nestjs/common';
import { ImportsService } from './imports.service';
import { ProductsService } from '../products/products.service';
import { createAlwaysAllowPlanLimitStub } from '../testing/plan-limit-stub';
import * as ExcelJS from 'exceljs';
import * as protectedDiagnostics from '../common/errors/protected-diagnostics';

async function buildXlsxBuffer(
  rows: Array<Array<string | number>>,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Productos');
  const headers = [
    'Nombre',
    'SKU',
    'Precio Venta',
    'Precio Costo',
    'Stock',
    'Stock Minimo',
    'Impuesto (%)',
    'Codigo de Barras',
    'Categoria',
  ];
  worksheet.addRow(headers);
  for (const row of rows) {
    worksheet.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function makeFile(
  buffer: Buffer,
  name = 'inventario.xlsx',
): Express.Multer.File {
  return {
    buffer,
    originalname: name,
    mimetype:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  } as Express.Multer.File;
}

/**
 * One product per row: name, SKU, sale price, stock, barcode. A `{ value,
 * numFmt }` cell is a number shown through that format.
 */
type CodeCell = string | number | { value: number; numFmt: string };

async function buildCodesXlsxBuffer(rows: CodeCell[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Productos');
  worksheet.addRow([
    'Nombre',
    'SKU',
    'Precio Venta',
    'Stock',
    'Codigo de Barras',
  ]);
  rows.forEach((cells, rowOffset) => {
    cells.forEach((cell, columnOffset) => {
      const target = worksheet.getCell(rowOffset + 2, columnOffset + 1);
      if (typeof cell === 'object') {
        target.value = cell.value;
        target.numFmt = cell.numFmt;
      } else {
        target.value = cell;
      }
    });
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('ImportsService', () => {
  let service: ImportsService;
  let prisma: any;
  let productsService: { create: jest.Mock };
  let planLimits: { getLimitStatus: jest.Mock; invalidateCache: jest.Mock };

  beforeEach(() => {
    prisma = {
      product: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      category: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'cat-1', name: 'General', active: true }),
        update: jest.fn(),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'cat-9', name: 'Nueva', active: true }),
      },
    };
    productsService = { create: jest.fn().mockResolvedValue(undefined) };
    planLimits = {
      getLimitStatus: jest
        .fn()
        .mockResolvedValue({ current: 0, limit: -1, exceeded: false }),
      invalidateCache: jest.fn(),
    };
    service = new ImportsService(
      prisma,
      productsService as never,
      planLimits as never,
    );
  });

  async function flush() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('rejects the whole import before writing anything when it would exceed the product quota', async () => {
    planLimits.getLimitStatus.mockResolvedValue({
      current: 99,
      limit: 100,
      exceeded: false,
    });
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
      ['Otro', 'OTRO-1', 6000, '', 5, '', 0, ''],
    ]);

    await expect(
      service.startProductsImport(makeFile(buffer), 'user-1', 'org-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(planLimits.getLimitStatus).toHaveBeenCalledWith('products', 'org-1');
    expect(productsService.create).not.toHaveBeenCalled();
    expect(prisma.category.create).not.toHaveBeenCalled();
  });

  it('accepts a file whose duplicate, invalid and skipped rows push the raw count over the limit but whose real creates fit', async () => {
    planLimits.getLimitStatus.mockResolvedValue({
      current: 99,
      limit: 100,
      exceeded: false,
    });
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
      ['Otro', 'PAN-1', 6000, '', 5, '', 0, ''],
      ['Mal', 'MAL-1', '', '', 10, '', 0, ''],
      ['', 'SKIP-1', 5000, '', 10, '', 0, ''],
    ]);

    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    expect(productsService.create).toHaveBeenCalledTimes(1);
    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(1);
    expect(status.skippedCount).toBe(1);
    expect(status.errors.map((error) => error.code)).toEqual([
      'DUPLICATE_SKU_FILE',
      'INVALID_PRICE',
    ]);
  });

  it('does not count DB SKU, DB barcode or in-file barcode duplicates in the gate', async () => {
    planLimits.getLimitStatus.mockResolvedValue({
      current: 99,
      limit: 100,
      exceeded: false,
    });
    prisma.product.findMany.mockResolvedValue([
      { sku: 'EXISTING-1', barcode: 'BC-EXIST' },
    ]);
    const buffer = await buildXlsxBuffer([
      ['Dup Sku', 'EXISTING-1', 5000, '', 10, '', 0, ''],
      ['Dup Barcode', 'NEW-1', 5000, '', 10, '', 0, 'BC-EXIST'],
      ['Real', 'NEW-2', 5000, '', 10, '', 0, 'BC-NEW'],
      ['Dup In-File Barcode', 'NEW-3', 5000, '', 10, '', 0, 'BC-NEW'],
    ]);

    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    expect(productsService.create).toHaveBeenCalledTimes(1);
    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(1);
    expect(status.errors.map((error) => error.code)).toEqual([
      'DUPLICATE_SKU_DB',
      'DUPLICATE_BARCODE_DB',
      'DUPLICATE_BARCODE_FILE',
    ]);
  });

  it('rejects the whole file when a stale low cached count hides a full quota', async () => {
    let cachedCurrent = 0;
    planLimits.invalidateCache.mockImplementation(() => {
      cachedCurrent = 100;
    });
    planLimits.getLimitStatus.mockImplementation(() =>
      Promise.resolve({
        current: cachedCurrent,
        limit: 100,
        exceeded: cachedCurrent >= 100,
      }),
    );
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
      ['Otro', 'PAN-2', 6000, '', 5, '', 0, ''],
    ]);

    let caught: any;
    try {
      await service.startProductsImport(makeFile(buffer), 'user-1', 'org-1');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ForbiddenException);
    expect(caught.getResponse()).toMatchObject({
      message: 'Plan limit exceeded for products',
      limit: 100,
      current: 100,
      exceeded: true,
      type: 'products',
    });
    expect(productsService.create).not.toHaveBeenCalled();
    expect(prisma.category.create).not.toHaveBeenCalled();
  });

  it('accepts an import when a stale high cached count overstates the current products', async () => {
    let cachedCurrent = 100;
    planLimits.invalidateCache.mockImplementation(() => {
      cachedCurrent = 99;
    });
    planLimits.getLimitStatus.mockImplementation(() =>
      Promise.resolve({
        current: cachedCurrent,
        limit: 100,
        exceeded: cachedCurrent >= 100,
      }),
    );
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
    ]);

    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    expect(productsService.create).toHaveBeenCalledTimes(1);
    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(1);
    expect(status.errorCount).toBe(0);
  });

  it('imports under the product quota (previous behaviour preserved)', async () => {
    planLimits.getLimitStatus.mockResolvedValue({
      current: 98,
      limit: 100,
      exceeded: false,
    });
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-OK', 5000, '', 10, '', 0, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();
    expect(productsService.create).toHaveBeenCalledTimes(1);
    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.importedCount).toBe(1);
  });

  it('imports a product and returns a sheet-aware job status', async () => {
    const buffer = await buildXlsxBuffer([
      ['Pan', '', 5000, '', 10, '', 19, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    expect(productsService.create).toHaveBeenCalledTimes(1);

    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(1);
    expect(status.sheets).toHaveLength(1);
    expect(status.sheets[0].sheetId).toBe('productos');
    expect(status.sheets[0].imported).toBe(1);
    expect(status.correlationId).toEqual(expect.any(String));
  });

  it('skips rows without a product name instead of failing them', async () => {
    const buffer = await buildXlsxBuffer([['', '', 5000, '', 10, '', 19, '']]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    expect(productsService.create).not.toHaveBeenCalled();

    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.skippedCount).toBe(1);
    expect(status.errorCount).toBe(0);
  });

  it('reports an in-file duplicate SKU with the productos sheet and sheetId on the error', async () => {
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
      ['Otro', 'PAN-1', 6000, '', 5, '', 0, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.errorCount).toBe(1);
    expect(status.errors[0].code).toBe('DUPLICATE_SKU_FILE');
    expect(status.errors[0].sheetId).toBe('productos');
    expect(status.sheets[0].sheetId).toBe('productos');
  });

  it('defaults a retry to the productos sheet and reconciles counters', async () => {
    const buffer = await buildXlsxBuffer([['Pan', '', '', '', 10, '', 0, '']]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    let status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.errors[0].code).toBe('INVALID_PRICE');

    status = await service.retryImportRow(started.jobId, 'user-1', 'org-1', {
      rowIndex: status.errors[0].row,
      correctedData: { salePrice: 5000 },
    });

    expect(productsService.create).toHaveBeenCalledTimes(1);
    expect(status.importedCount).toBe(1);
    expect(status.errorCount).toBe(0);
    expect(status.errors[0].retriedSuccess).toBe(true);
    expect(status.errors[0].sheetId).toBe('productos');
  });

  // The parser is shared: what it now keeps for a retry must still do here.
  it('keeps the generated SKU and the inferred cost of a retried row', async () => {
    const buffer = await buildXlsxBuffer([
      ['Pan', '', 5000, '', 'x', '', 0, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    const status = await service.retryImportRow(
      started.jobId,
      'user-1',
      'org-1',
      {
        rowIndex: 2,
        correctedData: { stock: 3 },
      },
    );

    expect(productsService.create).toHaveBeenCalledWith(
      expect.objectContaining({ sku: 'IMP-001', costPrice: 5000, stock: 3 }),
      'user-1',
      'org-1',
    );
    expect(status.warnings).toEqual([
      expect.objectContaining({ row: 2, code: 'COST_INFERRED' }),
    ]);
  });

  it('reports PLAN_LIMIT_EXCEEDED on the row when a retry arrives at a full quota and creates nothing', async () => {
    planLimits.getLimitStatus.mockResolvedValue({
      current: 0,
      limit: 100,
      exceeded: false,
    });
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', '', '', 10, '', 0, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    let status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.errors[0].code).toBe('INVALID_PRICE');

    planLimits.getLimitStatus.mockResolvedValue({
      current: 100,
      limit: 100,
      exceeded: true,
    });
    status = await service.retryImportRow(started.jobId, 'user-1', 'org-1', {
      rowIndex: status.errors[0].row,
      correctedData: { salePrice: 5000 },
    });

    expect(productsService.create).not.toHaveBeenCalled();
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(0);
    expect(status.errorCount).toBe(1);
    expect(status.errors[0]).toMatchObject({
      row: 2,
      code: 'PLAN_LIMIT_EXCEEDED',
      message: 'Supera el límite del plan',
      retried: true,
      retriedSuccess: false,
    });
    expect(status.sheets[0].rowErrors?.[0]).toMatchObject({
      code: 'PLAN_LIMIT_EXCEEDED',
      message: 'Supera el límite del plan',
      retriedSuccess: false,
    });
  });

  it('maps a plan-limit throw from create to a PLAN_LIMIT_EXCEEDED row error', async () => {
    productsService.create.mockRejectedValue(
      new ForbiddenException({
        message: 'Plan limit exceeded for products',
        limit: 100,
        current: 100,
        exceeded: true,
        type: 'products',
      }),
    );
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
    ]);

    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(0);
    expect(status.errorCount).toBe(1);
    expect(status.errors[0]).toMatchObject({
      row: 2,
      code: 'PLAN_LIMIT_EXCEEDED',
      message: 'Supera el límite del plan',
    });
    expect(status.sheets[0].rowErrors?.[0]).toMatchObject({
      code: 'PLAN_LIMIT_EXCEEDED',
      message: 'Supera el límite del plan',
    });
  });

  it('maps a plan-limit throw from create on retry to a PLAN_LIMIT_EXCEEDED row error', async () => {
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', '', '', 10, '', 0, ''],
    ]);
    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
    );
    await flush();

    let status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    expect(status.errors[0].code).toBe('INVALID_PRICE');

    productsService.create.mockRejectedValue(
      new ForbiddenException({
        message: 'Plan limit exceeded for products',
        limit: 100,
        current: 100,
        exceeded: true,
        type: 'products',
      }),
    );
    status = await service.retryImportRow(started.jobId, 'user-1', 'org-1', {
      rowIndex: status.errors[0].row,
      correctedData: { salePrice: 5000 },
    });

    expect(productsService.create).toHaveBeenCalledTimes(1);
    expect(status.status).toBe('COMPLETED');
    expect(status.importedCount).toBe(0);
    expect(status.errorCount).toBe(1);
    expect(status.errors[0]).toMatchObject({
      row: 2,
      code: 'PLAN_LIMIT_EXCEEDED',
      message: 'Supera el límite del plan',
      retried: true,
      retriedSuccess: false,
    });
  });

  it('sanitizes unexpected row creation diagnostics in status and events', async () => {
    const marker = 'sensitive-products-db-marker';
    productsService.create.mockRejectedValueOnce(new Error(marker));
    const recordDiagnostic = jest.spyOn(
      protectedDiagnostics,
      'recordProtectedDiagnostic',
    );
    const buffer = await buildXlsxBuffer([
      ['Pan', 'PAN-1', 5000, '', 10, '', 0, ''],
    ]);

    const started = await service.startProductsImport(
      makeFile(buffer),
      'user-1',
      'org-1',
      'request-products-1',
    );
    await flush();

    const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(marker);
    expect(status.errors[0]).toMatchObject({
      code: 'IMPORT_ROW_FAILED',
      message: 'The row could not be imported',
      row: 2,
    });
    expect(status.errors[0]).not.toHaveProperty('rawData');
    expect(status.errors[0]).not.toHaveProperty('mappedData');
    expect(
      status.recentEvents.every((event) => !event.message.includes(marker)),
    ).toBe(true);
    expect(recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: started.jobId, row: 2 }),
      expect.any(Error),
    );
  });

  describe('codes read from the file', () => {
    async function importFile(buffer: Buffer, name?: string) {
      const started = await service.startProductsImport(
        makeFile(buffer, name),
        'user-1',
        'org-1',
      );
      await flush();
      return started.jobId;
    }

    const createdProducts = () =>
      productsService.create.mock.calls.map(
        ([dto]) => dto as Record<string, unknown>,
      );

    it('keeps the zeros a zero-only number format shows', async () => {
      await importFile(
        await buildCodesXlsxBuffer([
          [
            'Pan',
            { value: 123, numFmt: '000000' },
            { value: 5000, numFmt: '000000' },
            { value: 10, numFmt: '000' },
            { value: 7701, numFmt: '0000000000000' },
          ],
        ]),
      );

      expect(createdProducts()).toEqual([
        expect.objectContaining({
          sku: '000123',
          barcode: '0000000007701',
          salePrice: 5000,
          costPrice: 5000,
          stock: 10,
        }),
      ]);
    });

    // A document or a phone already stored without its zeros must still match.
    it('reads other columns as before, whatever their number format', async () => {
      await importFile(
        await buildCodesXlsxBuffer([
          [{ value: 123, numFmt: '000000' }, 'A', 5000, 10, ''],
          [{ value: 7.7e12, numFmt: '0.00E+00' }, 'B', 5000, 10, ''],
        ]),
      );

      expect(createdProducts().map(({ name }) => name)).toEqual([
        '123',
        '7700000000000',
      ]);
    });

    it('reads plain, General, one-zero and decimal numbers unchanged and drops a leading apostrophe', async () => {
      await importFile(
        await buildCodesXlsxBuffer([
          ['Uno', 'A', 5000, 10, 7702011021005],
          ['Dos', 'B', 5000, 10, { value: 7701, numFmt: 'General' }],
          ['Tres', 'C', { value: 5000.5, numFmt: '0' }, 10, ''],
          ['Cuatro', 'D', 5000, 10, "'0007702"],
        ]),
      );

      expect(
        createdProducts().map(({ barcode, salePrice }) => [barcode, salePrice]),
      ).toEqual([
        ['7702011021005', 5000],
        ['7701', 5000],
        [undefined, 5000.5],
        ['0007702', 5000],
      ]);
    });

    // Opening the damaged CSV in a spreadsheet and saving it turns the text
    // into the rounded number; a whole code shown that way is still intact.
    it('reports a barcode stored as the rounded number it shows and keeps a whole one', async () => {
      await importFile(
        await buildCodesXlsxBuffer([
          ['Dañado', 'A', 5000, 10, { value: 7.7e12, numFmt: '0.00E+00' }],
          [
            'Intacto',
            'B',
            5000,
            10,
            { value: 7702011021005, numFmt: '0.00E+00' },
          ],
          ['Redondo', 'C', 5000, 10, 7700000000000],
        ]),
      );

      expect(createdProducts().map(({ barcode }) => barcode)).toEqual([
        '7702011021005',
        '7700000000000',
      ]);
    });

    it.each(['7.70E+12', '7,70E+12'])(
      'reports the barcode %s and stores nothing, also on an uncorrected retry',
      async (barcode) => {
        const jobId = await importFile(
          await buildCodesXlsxBuffer([['Pan', 'PAN-1', 5000, 10, barcode]]),
        );

        const rejected = {
          code: 'INVALID_BARCODE',
          field: 'barcode',
          row: 2,
        };
        expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject(
          {
            importedCount: 0,
            errorCount: 1,
            errors: [rejected],
          },
        );

        const retried = await service.retryImportRow(jobId, 'user-1', 'org-1', {
          rowIndex: 2,
          correctedData: { name: 'Pan integral' },
        });

        expect(retried).toMatchObject({
          importedCount: 0,
          errorCount: 1,
          errors: [rejected],
        });
        expect(productsService.create).not.toHaveBeenCalled();
        expect(prisma.category.create).not.toHaveBeenCalled();

        const corrected = await service.retryImportRow(
          jobId,
          'user-1',
          'org-1',
          {
            rowIndex: 2,
            correctedData: { barcode: '7700000000123' },
          },
        );

        expect(corrected).toMatchObject({ importedCount: 1, errorCount: 0 });
        expect(createdProducts()).toEqual([
          expect.objectContaining({ barcode: '7700000000123' }),
        ]);
      },
    );

    it('rejects a scientific barcode from a CSV file and accepts an alphanumeric one', async () => {
      const jobId = await importFile(
        Buffer.from(
          'Nombre;SKU;Precio Venta;Stock;Codigo de Barras\n' +
            'Pan;PAN-1;5000;10;7,70E+12\n' +
            'Cable;CAB-1;5000;10;ABC-1E5\n',
        ),
        'inventario.csv',
      );

      expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject({
        importedCount: 1,
        errors: [{ code: 'INVALID_BARCODE', row: 2 }],
      });
      expect(createdProducts()).toEqual([
        expect.objectContaining({ barcode: 'ABC-1E5' }),
      ]);
    });

    it('keeps the exact value of numeric cells, also on a retry', async () => {
      const buffer = await buildXlsxBuffer([
        ['Uno', 'A', 2.375, 1.125, 10, '', 0, ''],
        ['Dos', 'A', 2.375, 1.125, 10, '', 0, ''],
      ]);
      const jobId = await importFile(buffer);

      await service.retryImportRow(jobId, 'user-1', 'org-1', {
        rowIndex: 3,
        correctedData: { sku: 'B' },
      });

      expect(
        createdProducts().map(({ sku, salePrice, costPrice }) => [
          sku,
          salePrice,
          costPrice,
        ]),
      ).toEqual([
        ['A', 2.375, 1.125],
        ['B', 2.375, 1.125],
      ]);
    });

    // The product-only importer skips a row without a name, not a broken one.
    it('reports an Excel error cell and imports the row once corrected', async () => {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Productos');
      worksheet.addRow(['Nombre', 'SKU', 'Precio Venta', 'Stock']);
      worksheet.addRow([
        '',
        'A',
        { formula: 'NA()', result: { error: '#N/A' } },
      ]);
      const jobId = await importFile(
        Buffer.from(await workbook.xlsx.writeBuffer()),
      );

      expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject({
        importedCount: 0,
        skippedCount: 0,
        errorCount: 1,
        errors: [{ row: 2, code: 'INVALID_CELL', field: 'salePrice' }],
      });
      expect(productsService.create).not.toHaveBeenCalled();
      expect(prisma.category.create).not.toHaveBeenCalled();

      await service.retryImportRow(jobId, 'user-1', 'org-1', {
        rowIndex: 2,
        correctedData: { name: 'Pan', salePrice: '$ 1.500', stock: '1.000' },
      });

      expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject({
        importedCount: 1,
        errorCount: 0,
      });
      expect(createdProducts()).toEqual([
        expect.objectContaining({ salePrice: 1500, stock: 1000 }),
      ]);
    });

    it('serves a template whose SKU and barcode columns are text', async () => {
      const send = jest.fn();
      await service.downloadTemplate({ setHeader: jest.fn(), send });

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(send.mock.calls[0][0]);
      const sheet = workbook.getWorksheet('Productos')!;
      const headers = sheet.getRow(1).values as string[];

      for (const header of ['SKU', 'Codigo de Barras']) {
        const column = headers.indexOf(header);
        expect(sheet.getColumn(column).numFmt).toBe('@');
        expect(sheet.getRow(2).getCell(column).numFmt).toBe('@');
      }
      expect(
        sheet.getColumn(headers.indexOf('Precio Venta')).numFmt,
      ).toBeUndefined();
    });
  });

  it('creates nothing from the untouched products template', async () => {
    const send = jest.fn();
    await service.downloadTemplate({ setHeader: jest.fn(), send });
    const buffer = send.mock.calls[0][0] as Buffer;

    await expect(
      service.startProductsImport(makeFile(buffer), 'user-1', 'org-1'),
    ).rejects.toThrow(
      'El archivo no contiene filas de productos para importar',
    );
    expect(productsService.create).not.toHaveBeenCalled();
    expect(prisma.category.create).not.toHaveBeenCalled();

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(send.mock.calls[0][0]);
    const examples = workbook
      .getWorksheet('Instrucciones')!
      .getColumn(1)
      .values.join('\n');
    expect(examples).toContain('Productos - Ejemplo: Nombre: ');
  });

  it('turns parser failures into a safe import exception and protected diagnostic', async () => {
    const marker = 'sensitive-parser-marker';
    const recordDiagnostic = jest.spyOn(
      protectedDiagnostics,
      'recordProtectedDiagnostic',
    );
    (service as any).parseFile = jest.fn().mockRejectedValue(new Error(marker));

    await expect(
      service.startProductsImport(
        makeFile(Buffer.from('invalid')),
        'user-1',
        'org-1',
        'request-products-2',
      ),
    ).rejects.toMatchObject({
      message: 'The import file could not be processed',
    });
    expect(recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        boundary: 'product-import-parser',
        requestId: 'request-products-2',
      }),
      expect.any(Error),
    );
  });
});

describe('Product opening — atomic stock and kárdex', () => {
  type ProductWrite = Prisma.ProductUncheckedCreateInput;
  type Movement = Prisma.InventoryMovementUncheckedCreateInput;
  type Store = {
    products: Array<{
      id: string;
      sku?: string | null;
      barcode?: string | null;
    }>;
    siteStock: Array<{ productId: string; locationId: string; stock: number }>;
    movements: Movement[];
  };

  const category = {
    id: 'cat-general',
    name: 'General',
    organizationId: 'org-1',
    active: true,
    taxable: false,
    defaultTaxRate: null,
    defaultTaxCode: null,
  };
  const USER_ID = 'user-1';
  const ORG_ID = 'org-1';
  const openingDto = {
    name: 'Pan',
    sku: 'PAN-1',
    costPrice: 1000,
    salePrice: 2000,
    stock: 10,
    minStock: 0,
    categoryId: 'cat-general',
  };
  let committed: Store;
  let failMovement: string | null;
  let nextProductId: number;
  let invalidateCache: jest.Mock;
  let invalidatedWith: { products: number; movements: number } | null;
  let productsService: ProductsService;
  let service: ImportsService;

  const clientFor = (store: Store) => ({
    location: {
      findFirst: jest.fn().mockResolvedValue({ id: 'site-1' }),
    },
    category: {
      findFirst: jest.fn().mockResolvedValue(category),
      findMany: jest.fn().mockResolvedValue([category]),
    },
    product: {
      findMany: jest.fn(() => Promise.resolve([...store.products])),
      findUnique: jest.fn(
        ({ where }: { where: Prisma.ProductWhereUniqueInput }) =>
          Promise.resolve(
            store.products.find(
              (row) => row.sku === where.organizationId_sku?.sku,
            ) ?? null,
          ),
      ),
      create: jest.fn(({ data }: { data: ProductWrite }) => {
        const row = {
          ...data,
          id: `prod-${++nextProductId}`,
          stock: data.stock ?? 0,
          reservedStock: 0,
          category,
        };
        store.products.push(row);
        // Stand-in for the Product AFTER INSERT trigger that opens the default
        // site row inside the same transaction.
        store.siteStock.push({
          productId: row.id,
          locationId: 'site-1',
          stock: row.stock,
        });
        return Promise.resolve(row);
      }),
    },
    inventoryMovement: {
      create: jest.fn(({ data }: { data: Movement }) => {
        if (failMovement) throw new Error(failMovement);
        store.movements.push(data);
        return Promise.resolve(data);
      }),
    },
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const openingRow = async () =>
    buildXlsxBuffer([['Pan', 'PAN-1', 5000, '', 10, '', 0, '']]);

  beforeEach(() => {
    committed = { products: [], siteStock: [], movements: [] };
    failMovement = null;
    nextProductId = 0;
    invalidatedWith = null;
    invalidateCache = jest.fn(() => {
      invalidatedWith = {
        products: committed.products.length,
        movements: committed.movements.length,
      };
    });
    const root = clientFor(committed);
    const prisma = {
      ...root,
      $transaction: jest.fn(
        async (callback: (tx: unknown) => Promise<unknown>) => {
          const pending: Store = structuredClone(committed);
          const result = await callback(clientFor(pending));
          committed.products = pending.products;
          committed.siteStock = pending.siteStock;
          committed.movements = pending.movements;
          return result;
        },
      ),
    };
    productsService = new ProductsService(
      prisma as never,
      {} as never,
      {
        invalidateCache,
        assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
      } as never,
    );
    service = new ImportsService(
      prisma as never,
      productsService,
      createAlwaysAllowPlanLimitStub(),
    );
  });

  it('commits the product, the trigger-opened site row and the opening PURCHASE', async () => {
    await productsService.create(openingDto, USER_ID, ORG_ID);

    expect(committed.products).toHaveLength(1);
    expect(committed.siteStock).toEqual([
      {
        productId: committed.products[0].id,
        locationId: 'site-1',
        stock: 10,
      },
    ]);
    expect(committed.movements).toHaveLength(1);
    expect(committed.movements[0]).toMatchObject({
      productId: committed.products[0].id,
      type: 'PURCHASE',
      quantity: 10,
      previousStock: 0,
      newStock: 10,
      reason: 'Initial stock',
      userId: USER_ID,
      organizationId: ORG_ID,
      locationId: 'site-1',
    });
    expect(invalidateCache).toHaveBeenCalledWith('products', ORG_ID);
    // The plan count is evicted only after the commit: by then both the product
    // and the movement the failed write would have withheld are visible.
    expect(invalidatedWith).toEqual({ products: 1, movements: 1 });
  });

  it('rolls the product, its site stock and the movement back when the journal fails', async () => {
    failMovement = 'opening movement failed';

    await expect(
      productsService.create(openingDto, USER_ID, ORG_ID),
    ).rejects.toThrow('opening movement failed');

    expect(committed).toEqual({
      products: [],
      siteStock: [],
      movements: [],
    });
    expect(invalidateCache).not.toHaveBeenCalled();
  });

  it('imports the same explicit SKU in a fresh job after a failed opening', async () => {
    failMovement = 'opening movement failed';
    const buffer = await openingRow();
    const first = await service.startProductsImport(
      makeFile(buffer),
      USER_ID,
      ORG_ID,
    );
    await flush();

    const failedStatus = service.getImportStatus(first.jobId, USER_ID, ORG_ID);
    expect(failedStatus).toMatchObject({
      status: 'COMPLETED',
      importedCount: 0,
      errorCount: 1,
      errors: [{ code: 'IMPORT_ROW_FAILED', row: 2 }],
    });
    expect(committed).toEqual({
      products: [],
      siteStock: [],
      movements: [],
    });

    failMovement = null;
    const second = await service.startProductsImport(
      makeFile(buffer),
      USER_ID,
      ORG_ID,
    );
    await flush();

    const retriedStatus = service.getImportStatus(
      second.jobId,
      USER_ID,
      ORG_ID,
    );
    expect(retriedStatus).toMatchObject({
      status: 'COMPLETED',
      importedCount: 1,
      errorCount: 0,
      errors: [],
    });
    expect(committed.products).toHaveLength(1);
    expect(committed.products[0]).toMatchObject({ sku: 'PAN-1', stock: 10 });
    expect(committed.siteStock).toHaveLength(1);
    expect(committed.movements).toHaveLength(1);
  });
});
