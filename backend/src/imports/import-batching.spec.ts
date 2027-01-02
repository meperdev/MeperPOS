import { ConflictException, ForbiddenException } from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { ProductsService } from '../products/products.service';
import { CustomersService } from '../customers/customers.service';
import { SuppliersService } from '../suppliers/suppliers.service';
import * as protectedDiagnostics from '../common/errors/protected-diagnostics';

interface SheetFixture {
  name: string;
  headers: string[];
  rows: ExcelJS.CellValue[][];
}

async function buildFile(sheets: SheetFixture[]): Promise<Express.Multer.File> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    worksheet.addRow(sheet.headers);
    for (const row of sheet.rows) worksheet.addRow(row);
  }
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    originalname: 'import.xlsx',
  } as Express.Multer.File;
}

/** `count` rows of the Productos sheet with SKUs P-1, P-2, ... */
const productSheet = (count: number): SheetFixture => ({
  name: 'Productos',
  headers: ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
  rows: Array.from({ length: count }, (_, i) => [
    `Producto ${i + 1}`,
    `P-${i + 1}`,
    100,
    i % 2,
  ]),
});

const customerSheet = (documents: string[]): SheetFixture => ({
  name: 'Clientes',
  headers: ['Nombre', 'Tipo de Documento', 'Documento'],
  rows: documents.map((document) => [`Cliente ${document}`, 'CC', document]),
});

const supplierSheet = (documents: string[]): SheetFixture => ({
  name: 'Proveedores',
  headers: ['Nombre', 'Documento'],
  rows: documents.map((document) => [`Proveedor ${document}`, document]),
});

const numbers = (count: number) =>
  Array.from({ length: count }, (_, i) => String(1000 + i));

const planLimits = () => ({
  getLimitStatus: jest
    .fn()
    .mockResolvedValue({ current: 0, limit: -1, exceeded: false }),
  assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
  invalidateCache: jest.fn(),
});

async function runImport(
  service: MultiSheetImportService,
  ...sheets: SheetFixture[]
) {
  const started = await service.startFullImport(
    await buildFile(sheets),
    'user-1',
    'org-1',
    OrgRole.ADMIN,
  );
  return finished(service, started.jobId);
}

async function finished(service: MultiSheetImportService, jobId: string) {
  for (;;) {
    const status = service.getImportStatus(jobId, 'user-1', 'org-1');
    if (status.status === 'COMPLETED' || status.status === 'FAILED') {
      return status;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('Import batches: database calls', () => {
  /** Every call that reaches the database, by `model.method`. */
  let calls: Record<string, number>;

  function countingPrisma() {
    calls = {};
    const call = (name: string, answer: (args: any) => unknown) =>
      jest.fn((args: any) => {
        calls[name] = (calls[name] ?? 0) + 1;
        return Promise.resolve(answer(args));
      });
    const none = () => [];
    const returned = ({ data }: any) =>
      data.map((row: any, index: number) => ({ ...row, id: `id-${index}` }));
    const prisma: any = {
      product: {
        findMany: call('product.findMany', none),
        createManyAndReturn: call('product.createManyAndReturn', returned),
      },
      productStock: { findMany: call('productStock.findMany', none) },
      category: {
        findFirst: call('category.findFirst', () => ({
          id: 'cat-1',
          name: 'General',
          active: true,
        })),
        findMany: call('category.findMany', () => [{ id: 'cat-1' }]),
      },
      location: { findFirst: call('location.findFirst', () => ({ id: 's' })) },
      inventoryMovement: {
        createMany: call('inventoryMovement.createMany', none),
      },
      customer: {
        findMany: call('customer.findMany', none),
        createManyAndReturn: call('customer.createManyAndReturn', returned),
      },
      supplier: {
        findMany: call('supplier.findMany', none),
        createMany: call('supplier.createMany', none),
      },
    };
    prisma.$transaction = jest.fn((work: (tx: unknown) => unknown) => {
      calls.$transaction = (calls.$transaction ?? 0) + 1;
      return work(prisma);
    });
    return prisma;
  }

  function importer() {
    const prisma = countingPrisma();
    const limits = planLimits();
    return new MultiSheetImportService(
      prisma,
      limits as never,
      new ProductsService(prisma, {} as never, limits as never),
      new CustomersService(prisma, limits as never),
      new SuppliersService(prisma),
      {} as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  }

  it('writes 1.000 products in 5 batches, never row by row', async () => {
    const status = await runImport(importer(), productSheet(1000));

    expect(status).toMatchObject({
      status: 'COMPLETED',
      processedRows: 1000,
      importedCount: 1000,
      errorCount: 0,
    });
    expect(calls).toEqual({
      // Existing SKUs and the job's one category.
      'product.findMany': 1,
      'productStock.findMany': 1,
      'category.findFirst': 1,
      // Per batch.
      'category.findMany': 6,
      $transaction: 5,
      'product.createManyAndReturn': 5,
      'location.findFirst': 5,
      'inventoryMovement.createMany': 5,
    });
  });

  it('writes customers and suppliers without plates in batches of 200', async () => {
    const status = await runImport(
      importer(),
      customerSheet(numbers(450)),
      supplierSheet(numbers(450)),
    );

    expect(status).toMatchObject({ importedCount: 900, errorCount: 0 });
    expect(calls).toEqual({
      'customer.findMany': 1,
      'customer.createManyAndReturn': 3,
      'supplier.findMany': 1,
      'supplier.createMany': 3,
      $transaction: 3,
    });
  });
});

describe('Import batches: the same result as row by row', () => {
  let service: MultiSheetImportService;
  let prisma: any;
  let limits: ReturnType<typeof planLimits>;
  /** What the fake services hold: a batch saves all of its rows or none. */
  let saved: string[];
  /** Why the database refuses a key, if it does. */
  let refuse: (key: string) => Error | undefined;
  let products: { create: jest.Mock; createBatch: jest.Mock };
  let customers: { create: jest.Mock; createBatch: jest.Mock };
  let users: { create: jest.Mock };

  function store(key: (dto: any) => string) {
    const save = (dtos: any[]) => {
      const keys = dtos.map(key);
      for (const value of keys) {
        const error =
          refuse(value) ??
          (saved.includes(value)
            ? new ConflictException('SKU already exists')
            : undefined);
        if (error) throw error;
      }
      saved.push(...keys);
    };
    return {
      create: jest.fn(async (dto: unknown) => save([dto])),
      createBatch: jest.fn(async (dtos: unknown[]) => save(dtos)),
    };
  }

  beforeEach(() => {
    saved = [];
    refuse = () => undefined;
    prisma = {
      productStock: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      organizationUser: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ isPrimaryOwner: false }),
      },
      category: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(({ data }: any) =>
          Promise.resolve({ id: data.name, active: true, ...data }),
        ),
      },
    };
    limits = planLimits();
    products = store((dto) => dto.sku);
    customers = store((dto) => dto.documentNumber);
    users = { create: jest.fn().mockResolvedValue(undefined) };
    service = new MultiSheetImportService(
      prisma,
      limits as never,
      products as never,
      customers as never,
      {} as never,
      users as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  const batchSizes = () =>
    products.createBatch.mock.calls.map(([dtos]) => dtos.length);

  it('saves the other 199 rows once when one clashes after validation', async () => {
    refuse = (sku) =>
      sku === 'P-57' ? new ConflictException('SKU already exists') : undefined;
    const diagnostic = jest.spyOn(
      protectedDiagnostics,
      'recordProtectedDiagnostic',
    );

    const status = await runImport(service, productSheet(400));

    expect(saved).toHaveLength(399);
    expect(new Set(saved).size).toBe(399);
    expect(status).toMatchObject({
      processedRows: 400,
      importedCount: 399,
      errorCount: 1,
      errors: [
        {
          row: 58,
          code: 'DUPLICATE_SKU',
          message: 'Otro producto ya tiene este SKU. Escribe uno distinto.',
          field: 'sku',
        },
      ],
    });
    expect(batchSizes()).toEqual([200, 200]);
    // Only the failed batch is written row by row.
    expect(products.create).toHaveBeenCalledTimes(200);
    expect(diagnostic.mock.calls.map(([context]) => context)).toEqual([
      expect.objectContaining({ boundary: 'multi-sheet-import-batch' }),
      expect.objectContaining({ boundary: 'multi-sheet-import-row', row: 58 }),
    ]);
  });

  it('gives the codes of a row that failed to save to the next row with them', async () => {
    let failures = 2;
    refuse = (sku) =>
      sku === 'A' && failures-- > 0 ? new Error('db down') : undefined;

    const status = await runImport(service, {
      name: 'Productos',
      headers: ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
      rows: [
        ['Uno', 'A', 100, 1],
        ['Dos', 'A', 100, 1],
        ['Tres', 'B', 100, 1],
      ],
    });

    expect(saved.sort()).toEqual(['A', 'B']);
    expect(status).toMatchObject({
      importedCount: 2,
      errorCount: 1,
      errors: [{ row: 2, code: 'IMPORT_ROW_FAILED' }],
    });
    expect(status.recentEvents.map(({ type, row }) => [type, row])).toEqual([
      ['INFO', 1],
      ['ERROR', 2],
      ['SUCCESS', 3],
      ['SUCCESS', 4],
      ['INFO', 1],
      ['INFO', 1],
    ]);
  });

  it('keeps the document of a customer that failed to save as taken', async () => {
    refuse = (document) =>
      document === '1' ? new Error('db down') : undefined;

    const status = await runImport(service, customerSheet(['1', '1', '2']));

    expect(saved).toEqual(['2']);
    expect(status.errors.map(({ row, code }) => [row, code])).toEqual([
      [2, 'IMPORT_ROW_FAILED'],
      [3, 'DUPLICATE_DOCUMENT'],
    ]);
    expect(status.importedCount).toBe(1);
  });

  it('creates the rows that fit when the quota is crossed inside a batch', async () => {
    const full = () =>
      new ForbiddenException({ message: 'Plan limit exceeded for products' });
    products.createBatch.mockRejectedValue(full());
    refuse = () => (saved.length >= 2 ? full() : undefined);

    const status = await runImport(service, productSheet(4));

    expect(saved).toEqual(['P-1', 'P-2']);
    expect(status.importedCount).toBe(2);
    expect(status.errors.map(({ row, code }) => [row, code])).toEqual([
      [4, 'PLAN_LIMIT_EXCEEDED'],
      [5, 'PLAN_LIMIT_EXCEEDED'],
    ]);
  });

  const headers = [
    'Nombre',
    'SKU',
    'Codigo de Barras',
    'Precio Venta',
    'Stock',
    'Categoria',
  ];

  function barcodeInDatabase() {
    prisma.product.findMany.mockResolvedValue([
      { id: 'db', sku: 'DB', barcode: 'TAKEN', name: 'En la base' },
    ]);
  }

  const refusedSheet: SheetFixture = {
    name: 'Productos',
    headers,
    rows: [
      ['Conocido', 'A', 'TAKEN', 100, 1, 'Solo rechazada'],
      ['Toma el SKU', 'A', '1', 100, 1, 'Licores'],
      ['', 'B', '2', 100, 1, 'Licores'],
      ...Array.from({ length: 250 }, (_, i): ExcelJS.CellValue[] => [
        `Producto ${i}`,
        null,
        null,
        100,
        1,
        'Licores',
      ]),
      ['Repetido', 'A', '3', 100, 1, 'Licores'],
    ],
  };

  it('never sends a barcode already in the database to the service, nor creates its category', async () => {
    barcodeInDatabase();

    const status = await runImport(service, refusedSheet);

    const sent = products.createBatch.mock.calls.flatMap(([dtos]) => dtos);
    expect(sent.map((dto: any) => dto.barcode)).not.toContain('TAKEN');
    expect(products.create).not.toHaveBeenCalled();
    expect(batchSizes()).toEqual([200, 51]);
    expect(prisma.category.create.mock.calls).toEqual([
      [{ data: { name: 'Licores', organizationId: 'org-1' } }],
    ]);
    expect(status.errors.map(({ row, code }) => [row, code])).toEqual([
      [2, 'MATCH_CONFLICT'],
      [4, 'EMPTY_NAME'],
      [255, 'DUPLICATE_SKU'],
    ]);
    // One read of the products, however many batches.
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
  });

  it('previews what the run then does', async () => {
    barcodeInDatabase();

    const before = await service.startPreview(
      await buildFile([refusedSheet]),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
    );
    await service.confirmImport(before.jobId, 'user-1', 'org-1', OrgRole.ADMIN);
    const after = await finished(service, before.jobId);

    expect(before.willCreate).toBe(after.importedCount);
    expect(before.errorCount).toBe(after.errorCount);
    expect(before.sheets[0].errors).toEqual(
      after.errors.map(({ row, code, message, field, subject, value }) => ({
        row,
        code,
        message,
        ...(field ? { field } : {}),
        ...(subject ? { subject } : {}),
        ...(value === undefined ? {} : { value }),
      })),
    );
    expect(before.sheets[0].notices).toEqual(after.sheets[0].notices);
    expect(after.sheets[0].notices).toContainEqual(
      expect.objectContaining({
        code: 'CATEGORY_CREATED',
        items: ['Licores'],
      }),
    );
  });

  it('refuses a taken email and an ADMIN by a non-owner before writing', async () => {
    prisma.user.findMany.mockResolvedValue([{ email: 'taken@correo.com' }]);
    const password = 'una-clave-larga-9';

    const status = await runImport(service, {
      name: 'Usuarios',
      headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
      rows: [
        ['taken@correo.com', password, 'Uno', null],
        ['boss@correo.com', password, 'Dos', 'Admin'],
        ['new@correo.com', password, 'Tres', null],
      ],
    });

    expect(users.create.mock.calls.map(([dto]) => dto.email)).toEqual([
      'new@correo.com',
    ]);
    expect(status.errors).toEqual([
      expect.objectContaining({
        row: 2,
        code: 'DUPLICATE_EMAIL',
        message: 'Ya existe un usuario con ese correo',
        field: 'email',
      }),
      expect.objectContaining({
        row: 3,
        code: 'FORBIDDEN_ROLE',
        message:
          'Solo el propietario puede crear administradores. Escribe Cajero o Inventario.',
        field: 'role',
      }),
    ]);
    expect(status.importedCount).toBe(1);
  });
});

describe('Import status and memory', () => {
  let service: MultiSheetImportService;
  let prisma: any;
  let products: { create: jest.Mock; createBatch: jest.Mock };

  beforeEach(() => {
    prisma = {
      productStock: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { findMany: jest.fn().mockResolvedValue([]) },
      category: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'cat-1', name: 'General', active: true }),
      },
    };
    products = {
      create: jest.fn().mockResolvedValue(undefined),
      createBatch: jest.fn().mockResolvedValue(undefined),
    };
    service = new MultiSheetImportService(
      prisma,
      planLimits() as never,
      products as never,
      { createBatch: jest.fn() } as never,
      {} as never,
      {} as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  });

  /** 400 products, the first of them without a name. */
  const sheet = () => {
    const fixture = productSheet(400);
    fixture.rows[0] = ['', 'BAD', 100, 1];
    return fixture;
  };

  it('carries the counters while a job runs and every row error once when it ends', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    products.createBatch
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(held);

    const started = await service.startFullImport(
      await buildFile([sheet()]),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
    );
    while (products.createBatch.mock.calls.length < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const running = service.getImportStatus(started.jobId, 'user-1', 'org-1');

    expect(running).toMatchObject({
      status: 'PROCESSING',
      processedRows: 201,
      importedCount: 200,
      errorCount: 1,
      sheets: [{ processedRows: 201, imported: 200, errors: 1 }],
      errors: [],
    });
    expect(running.sheets[0]).not.toHaveProperty('rowErrors');

    release();
    const ended = await finished(service, started.jobId);

    expect(ended.errors).toEqual([
      expect.objectContaining({ row: 2, sheetId: 'productos' }),
    ]);
    expect(ended.sheets[0]).not.toHaveProperty('rowErrors');
  });

  it('carries the row errors of a job that failed', async () => {
    prisma.customer.findMany.mockRejectedValue(new Error('db down'));

    const status = await runImport(service, sheet(), customerSheet(['1']));

    expect(status.status).toBe('FAILED');
    expect(status.errors).toEqual([expect.objectContaining({ row: 2 })]);
  });

  it.each(['COMPLETED', 'FAILED'])(
    'forgets the parsed file of a %s job and still retries its rows',
    async (ending) => {
      if (ending === 'FAILED') {
        prisma.customer.findMany.mockRejectedValue(new Error('db down'));
      }
      const status = await runImport(service, sheet(), customerSheet(['1']));
      expect(status.status).toBe(ending);
      // Memory is not observable from outside: the job itself is asked.
      expect((service as any).jobs.get(status.jobId).parsedSheets).toEqual([]);

      const retried = await service.retryImportRow(
        status.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'productos',
          correctedData: { name: 'Corregido' },
        },
        OrgRole.ADMIN,
      );

      expect(products.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Corregido', sku: 'BAD' }),
        'user-1',
        'org-1',
      );
      expect(retried.errors).toEqual([
        expect.objectContaining({ retried: true, retriedSuccess: true }),
      ]);
    },
  );
});
