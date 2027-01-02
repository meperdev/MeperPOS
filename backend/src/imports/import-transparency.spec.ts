import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { TemplateService } from './template.service';
import { PUBLIC_IMPORT_MESSAGES } from '../common/errors/public-error.model';

interface SheetFixture {
  name: string;
  headers?: string[];
  rows?: ExcelJS.CellValue[][];
  /** Last touches on the worksheet, such as a cell number format. */
  edit?: (worksheet: ExcelJS.Worksheet) => void;
}

async function buildFile(sheets: SheetFixture[]): Promise<Express.Multer.File> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    if (sheet.headers) worksheet.addRow(sheet.headers);
    for (const row of sheet.rows ?? []) worksheet.addRow(row);
    sheet.edit?.(worksheet);
  }
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    originalname: 'import.xlsx',
  } as Express.Multer.File;
}

const products = (
  headers: string[],
  ...rows: ExcelJS.CellValue[][]
): SheetFixture => ({ name: 'Productos', headers, rows });

/** A batch of the fake services creates its rows, one `create` each. */
const batching = (create: jest.Mock) =>
  jest.fn(async (rows: unknown[], ...context: unknown[]) => {
    for (const row of rows) await create(row, ...context);
  });

describe('Import transparency', () => {
  let service: MultiSheetImportService;
  let prisma: any;
  let planLimits: { getLimitStatus: jest.Mock; invalidateCache: jest.Mock };
  let productsService: { create: jest.Mock; createBatch: jest.Mock };
  let customersService: { create: jest.Mock; createBatch: jest.Mock };
  let suppliersService: { create: jest.Mock; createBatch: jest.Mock };
  let usersService: { create: jest.Mock };
  let modules: { isEnabled: jest.Mock };

  /** A prisma model with its reads answering empty and its writes recorded. */
  const model = () => ({
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
    findUnique: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    createMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  });

  beforeEach(() => {
    prisma = {
      product: model(),
      productStock: model(),
      customer: model(),
      supplier: model(),
      organizationUser: model(),
      user: model(),
      category: model(),
      customerVehicle: model(),
      inventoryMovement: model(),
      $transaction: jest.fn(),
    };
    prisma.category.create.mockImplementation(({ data }: any) =>
      Promise.resolve({
        id: `cat-${data.name}`,
        active: true,
        taxable: false,
        defaultTaxRate: null,
        ...data,
      }),
    );
    planLimits = {
      getLimitStatus: jest
        .fn()
        .mockResolvedValue({ current: 0, limit: -1, exceeded: false }),
      invalidateCache: jest.fn(),
    };
    const productsCreate = jest.fn().mockResolvedValue(undefined);
    productsService = {
      create: productsCreate,
      createBatch: batching(productsCreate),
    };
    const customersCreate = jest.fn().mockResolvedValue(undefined);
    customersService = {
      create: customersCreate,
      createBatch: batching(customersCreate),
    };
    const suppliersCreate = jest.fn().mockResolvedValue(undefined);
    suppliersService = {
      create: suppliersCreate,
      createBatch: batching(suppliersCreate),
    };
    usersService = { create: jest.fn().mockResolvedValue(undefined) };
    modules = { isEnabled: jest.fn().mockResolvedValue(true) };
    service = new MultiSheetImportService(
      prisma,
      planLimits as never,
      productsService as never,
      customersService as never,
      suppliersService as never,
      usersService as never,
      modules as never,
      {} as never,
    );
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  async function run(...sheets: SheetFixture[]) {
    const started = await service.startFullImport(
      await buildFile(sheets),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
    );
    await flush();
    return service.getImportStatus(started.jobId, 'user-1', 'org-1');
  }

  const inputs = (create: jest.Mock) =>
    create.mock.calls.map(([input]) => input);

  describe('S1 product fields', () => {
    const headers = [
      'Nombre',
      'Precio Venta',
      'Stock',
      'Tipo de Producto',
      'Maneja Inventario',
      'IVA (%)',
      'Código de impuesto',
    ];

    it('sends type, stock tracking and tax code, with stock 0 when not tracked', async () => {
      const status = await run(
        products(
          headers,
          ['Domicilio', 3000, null, 'Servicio', null, null, null],
          ['Bolsa', 100, null, 'producto', 'No', null, null],
          ['Cerveza', 5000, 4, null, null, 19, 'inc'],
          ['Empanada', 2000, 0, 'PRODUCT', 'x', null, null],
          ['Turno', 2000, 0, 'service', 'Sí', null, null],
        ),
      );

      expect(status.errors).toEqual([]);
      expect(inputs(productsService.create)).toEqual([
        expect.objectContaining({
          type: 'SERVICE',
          tracksStock: false,
          stock: 0,
        }),
        expect.objectContaining({
          type: 'PRODUCT',
          tracksStock: false,
          stock: 0,
        }),
        expect.objectContaining({
          type: 'PRODUCT',
          tracksStock: true,
          stock: 4,
          taxable: true,
          taxRate: 19,
          taxCode: 'INC',
        }),
        expect.objectContaining({ type: 'PRODUCT', tracksStock: true }),
        expect.objectContaining({ type: 'SERVICE', tracksStock: false }),
      ]);
      expect(inputs(productsService.create)[0]).toHaveProperty(
        'taxCode',
        undefined,
      );
    });

    it.each([
      [
        ['Domicilio', 3000, 5, 'Servicio', null, null, null],
        'INVALID_STOCK',
        'stock',
      ],
      [['Bolsa', 100, 5, null, 'No', null, null], 'INVALID_STOCK', 'stock'],
      [['Pan', 100, null, null, null, null, null], 'INVALID_STOCK', 'stock'],
      [['Pan', 100, 1, 'Combo', null, null, null], 'INVALID_FIELD', 'type'],
      [
        ['Pan', 100, 1, null, 'quizás', null, null],
        'INVALID_FIELD',
        'tracksStock',
      ],
      [['Pan', 100, 1, null, null, 19, 'GMF'], 'INVALID_FIELD', 'taxCode'],
      [['Pan', 100, 1, null, null, 0, 'IVA'], 'INVALID_FIELD', 'taxCode'],
    ] as Array<[ExcelJS.CellValue[], string, string]>)(
      'refuses the row %j instead of dropping a value',
      async (row, code, field) => {
        const status = await run(products(headers, row));

        expect(status.errors).toEqual([
          expect.objectContaining({ row: 2, code, field }),
        ]);
        expect(productsService.create).not.toHaveBeenCalled();
      },
    );

    it('keeps the type and stock tracking of a row on retry', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('boom'));
      productsService.create.mockRejectedValueOnce(new Error('boom'));
      const failed = await run(
        products(headers, [
          'Domicilio',
          3000,
          null,
          'Servicio',
          null,
          null,
          null,
        ]),
      );

      await service.retryImportRow(
        failed.jobId,
        'user-1',
        'org-1',
        { rowIndex: 2, sheetId: 'productos', correctedData: {} },
        OrgRole.ADMIN,
      );

      expect(inputs(productsService.create)[1]).toEqual(
        expect.objectContaining({
          type: 'SERVICE',
          tracksStock: false,
          stock: 0,
        }),
      );
    });
  });

  describe('S1 customer and supplier fields', () => {
    it('sends the address, reference and plate of a customer', async () => {
      await run({
        name: 'Clientes',
        headers: [
          'Nombre',
          'Tipo de Documento',
          'Documento',
          'Dirección',
          'Referencia',
          'Placa de la Moto',
        ],
        rows: [['Ana', 'CC', '1', 'Calle 1', 'Frente al parque', 'ABC12D']],
      });

      expect(inputs(customersService.create)).toEqual([
        expect.objectContaining({
          address: 'Calle 1',
          referencia: 'Frente al parque',
          placaMoto: 'ABC12D',
        }),
      ]);
    });

    it('sends the address, contact, bank and account of a supplier', async () => {
      await run({
        name: 'Proveedores',
        headers: [
          'Nombre',
          'NIT',
          'Dirección',
          'Persona de contacto',
          'Banco / Entidad',
          'Número de cuenta o Llave',
          'Tipo de Cuenta',
        ],
        rows: [
          ['Acme', '900', 'Calle 2', 'Juan', 'Bancolombia', '123', 'ahorros'],
        ],
      });

      expect(inputs(suppliersService.create)).toEqual([
        {
          name: 'Acme',
          documentNumber: '900',
          address: 'Calle 2',
          contactName: 'Juan',
          bank: 'Bancolombia',
          accountNumber: '123',
          accountType: 'SAVINGS',
        },
      ]);
    });

    it('keeps the fields of a failed row on retry and takes the corrected ones', async () => {
      const failed = await run({
        name: 'Clientes',
        headers: [
          'Nombre',
          'Tipo de Documento',
          'Documento',
          'Email',
          'Dirección',
          'Segmento',
          'Placa',
        ],
        rows: [['Ana', 'CC', '1', 'mal', 'Calle 1', 'VIP', 'ABC12D']],
      });

      await service.retryImportRow(
        failed.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'clientes',
          correctedData: { email: 'ana@correo.com' },
        },
        OrgRole.ADMIN,
      );

      expect(inputs(customersService.create)).toEqual([
        expect.objectContaining({
          email: 'ana@correo.com',
          address: 'Calle 1',
          segment: 'VIP',
          placaMoto: 'ABC12D',
        }),
      ]);
    });
  });

  describe('S2 values in Spanish', () => {
    it.each([
      ['VIP', 'VIP'],
      ['frecuente', 'FREQUENT'],
      ['Ocasional', 'OCCASIONAL'],
      ['INACTIVO', 'INACTIVE'],
      ['FREQUENT', 'FREQUENT'],
    ])('reads the segment %s', async (written, segment) => {
      await run({
        name: 'Clientes',
        headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Segmento'],
        rows: [['Ana', 'CC', '1', written]],
      });

      expect(inputs(customersService.create)).toEqual([
        expect.objectContaining({ segment }),
      ]);
    });

    it.each([
      ['Ahorros', 'SAVINGS'],
      ['CORRIENTE', 'CHECKING'],
      ['checking', 'CHECKING'],
    ])('reads the account type %s', async (written, accountType) => {
      await run({
        name: 'Proveedores',
        headers: ['Nombre', 'NIT', 'Tipo de Cuenta'],
        rows: [['Acme', '900', written]],
      });

      expect(inputs(suppliersService.create)).toEqual([
        expect.objectContaining({ accountType }),
      ]);
    });

    it.each([
      ['Cajero', 'CASHIER'],
      ['inventario', 'INVENTORY_USER'],
      ['Bodega', 'INVENTORY_USER'],
      ['Administrador', 'ADMIN'],
      ['Admin', 'ADMIN'],
      ['inventory_user', 'INVENTORY_USER'],
    ])('reads the role %s', async (written, role) => {
      // Only the primary owner gets as far as creating an ADMIN.
      prisma.organizationUser.findFirst.mockResolvedValue({
        isPrimaryOwner: true,
      });
      await run({
        name: 'Usuarios',
        headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
        rows: [['a@correo.com', 'una-clave-larga-9', 'Ana', written]],
      });

      expect(inputs(usersService.create)).toEqual([
        expect.objectContaining({ role }),
      ]);
    });
  });

  describe('S3 the create DTO of each entity', () => {
    const long = (length: number) => 'a'.repeat(length);

    it.each([
      [
        products(['Nombre', 'Precio Venta', 'Stock'], [long(201), 10, 1]),
        'name',
        'Tiene demasiados caracteres. Escribe máximo 200.',
      ],
      [
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Email'],
          rows: [['Ana', 'CC', '1', 'ana@']],
        },
        'email',
        'No es un correo válido. Escríbelo como nombre@dominio.com.',
      ],
      [
        {
          name: 'Proveedores',
          headers: ['Nombre', 'NIT', 'Email'],
          rows: [['Acme', '900', 'ventas']],
        },
        'email',
        'No es un correo válido. Escríbelo como nombre@dominio.com.',
      ],
      [
        {
          name: 'Usuarios',
          headers: ['Email', 'Contraseña', 'Nombre'],
          rows: [['a@correo.com', 'una-clave-larga-9', long(101)]],
        },
        'name',
        'Tiene demasiados caracteres. Escribe máximo 100.',
      ],
    ])('reports a violation of %j', async (sheet, field, message) => {
      const status = await run(sheet);

      expect(status.errors).toEqual([
        expect.objectContaining({ code: 'INVALID_FIELD', field, message }),
      ]);
      for (const { create } of [
        productsService,
        customersService,
        suppliersService,
        usersService,
      ]) {
        expect(create).not.toHaveBeenCalled();
      }
    });

    it('does not let a refused row hold its codes', async () => {
      const status = await run(
        products(
          ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
          [long(201), 'A-1', 10, 1],
          ['Pan', 'A-1', 10, 1],
        ),
      );

      expect(status.errors).toHaveLength(1);
      expect(inputs(productsService.create)).toEqual([
        expect.objectContaining({ name: 'Pan', sku: 'A-1' }),
      ]);
    });
  });

  describe('S4 percentage cells', () => {
    const format =
      (address: string, numFmt: string) => (sheet: ExcelJS.Worksheet) => {
        sheet.getCell(address).numFmt = numFmt;
      };
    const headers = ['Nombre', 'Precio Venta', 'Stock', 'Impuesto'];

    it.each([
      [0.19, '0%', 19],
      [0.07, '0.00%', 7],
      [{ formula: '19/100', result: 0.19 }, '0%', 19],
      [19, '0 "%"', 19],
      ['19%', 'General', 19],
    ] as Array<[ExcelJS.CellValue, string, number]>)(
      'reads the tax cell %j formatted as %s',
      async (value, numFmt, taxRate) => {
        await run({
          ...products(headers, ['Pan', 100, 1, value]),
          edit: format('D2', numFmt),
        });

        expect(inputs(productsService.create)).toEqual([
          expect.objectContaining({ taxable: true, taxRate }),
        ]);
      },
    );

    it('leaves the other columns as they are', async () => {
      await run({
        ...products(headers, ['Pan', 100, 1, null]),
        edit: format('B2', '0%'),
      });

      expect(inputs(productsService.create)).toEqual([
        expect.objectContaining({ salePrice: 100 }),
      ]);
    });
  });

  describe('S5 blank worksheets', () => {
    it('ignores blank sheets, recognised or not', async () => {
      const status = await run(
        products(['Nombre', 'Precio Venta', 'Stock'], ['Pan', 100, 1]),
        { name: 'Hoja2' },
        { name: 'Clientes' },
      );

      expect(status.status).toBe('COMPLETED');
      expect(status.sheets.map((sheet) => sheet.sheetId)).toEqual([
        'productos',
      ]);
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });

    it('refuses a file whose sheets are all blank as before', async () => {
      await expect(
        run({ name: 'Productos' }, { name: 'Hoja2' }),
      ).rejects.toEqual(
        new UnprocessableEntityException(PUBLIC_IMPORT_MESSAGES.PARSE_FAILED),
      );
    });
  });

  it('S9 says that only the owner creates administrators', async () => {
    usersService.create.mockRejectedValue(
      new ForbiddenException(
        'Only the primary owner of the organization or a SUPER_ADMIN can create ADMIN users',
      ),
    );

    const status = await run({
      name: 'Usuarios',
      headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
      rows: [['a@correo.com', 'una-clave-larga-9', 'Ana', 'Admin']],
    });

    expect(status.errors).toEqual([
      expect.objectContaining({
        code: 'FORBIDDEN_ROLE',
        field: 'role',
        message:
          'Solo el propietario puede crear administradores. Escribe Cajero o Inventario.',
      }),
    ]);
  });

  it('S1 recognises every column of its own template', async () => {
    const workbook = new TemplateService().buildWorkbook();
    const headers = (name: string) =>
      (workbook.getWorksheet(name)!.getRow(1).values as string[]).slice(1);

    await run({
      name: 'Clientes',
      headers: headers('Clientes'),
      rows: [
        ['Ana', 'CC', '1', 'a@correo.com', '300', 'Ocasional', 'C', 'R', 'P'],
      ],
    });

    expect(inputs(customersService.create)).toEqual([
      {
        name: 'Ana',
        documentType: 'CC',
        documentNumber: '1',
        email: 'a@correo.com',
        phone: '300',
        segment: 'OCCASIONAL',
        address: 'C',
        referencia: 'R',
        placaMoto: 'P',
      },
    ]);
  });

  const PASSWORD = 'una-clave-larga-9';

  async function preview(...sheets: SheetFixture[]) {
    return service.startPreview(
      await buildFile(sheets),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
    );
  }

  async function confirm(jobId: string) {
    await service.confirmImport(jobId, 'user-1', 'org-1', OrgRole.ADMIN);
    await flush();
    return service.getImportStatus(jobId, 'user-1', 'org-1');
  }

  const expectNothingWritten = () => {
    for (const { create } of [
      productsService,
      customersService,
      suppliersService,
      usersService,
    ]) {
      expect(create).not.toHaveBeenCalled();
    }
    for (const delegate of Object.values<any>(prisma)) {
      for (const method of [
        'create',
        'createMany',
        'update',
        'updateMany',
        'upsert',
        'delete',
      ]) {
        if (delegate[method]) expect(delegate[method]).not.toHaveBeenCalled();
      }
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  };

  const everySheet: SheetFixture[] = [
    products(
      ['Nombre', 'Precio Venta', 'Stock', 'Categoria', 'Marca'],
      ['Pan', 100, 1, 'panes dulces', 'X'],
    ),
    {
      name: 'Clientes',
      headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Placa'],
      rows: [['Ana', 'CC', '1', 'ABC12D']],
    },
    {
      name: 'Proveedores',
      headers: ['Nombre', 'NIT'],
      rows: [['Acme', '900']],
    },
    {
      name: 'Usuarios',
      headers: ['Email', 'Contraseña', 'Nombre'],
      rows: [['a@correo.com', PASSWORD, 'Ana']],
    },
  ];

  describe('S6 preview and confirm', () => {
    it('shows what would happen and writes nothing', async () => {
      const result = await preview(...everySheet);
      await flush();

      expectNothingWritten();
      expect(result).toMatchObject({
        jobId: expect.any(String),
        fileName: 'import.xlsx',
        totalRows: 4,
        willCreate: 4,
        errorCount: 0,
        ignoredSheets: [],
      });
      expect(result.sheets.map((sheet) => sheet.sheetId)).toEqual([
        'productos',
        'clientes',
        'proveedores',
        'usuarios',
      ]);
      expect(result.sheets[0]).toMatchObject({
        totalRows: 1,
        willCreate: 1,
        errorCount: 0,
        rejected: false,
        missingRequiredFields: [],
        errors: [],
        columns: [
          { header: 'Nombre', field: 'name' },
          { header: 'Precio Venta', field: 'salePrice' },
          { header: 'Stock', field: 'stock' },
          { header: 'Categoria', field: 'category' },
          { header: 'Marca', field: null },
        ],
      });
      expect(result.sheets[0].sample).toEqual([
        {
          row: 2,
          values: {
            name: 'Pan',
            sku: 'IMP-001',
            category: 'Panes Dulces',
            salePrice: '100',
            costPrice: '100',
            stock: '1',
            minStock: '0',
            taxRate: '0',
            type: 'PRODUCT',
            tracksStock: 'Sí',
          },
        },
      ]);
      expect(result.sheets[3].sample).toEqual([
        {
          row: 2,
          values: { email: 'a@correo.com', name: 'Ana', role: 'CASHIER' },
        },
      ]);
      const status = service.getImportStatus(result.jobId, 'user-1', 'org-1');
      expect(status.status).toBe('PREVIEW');
      expect(status.processedRows).toBe(0);
      expect(JSON.stringify([result, status])).not.toContain(PASSWORD);
    });

    it('imports only once confirmed', async () => {
      const result = await preview(...everySheet);

      const confirmed = await service.confirmImport(
        result.jobId,
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      expect(confirmed).toEqual({
        jobId: result.jobId,
        totalRows: 4,
        sheets: ['productos', 'clientes', 'proveedores', 'usuarios'].map(
          (sheetId) => ({
            sheetId,
            status: expect.any(String),
            totalRows: 1,
          }),
        ),
      });
      await flush();

      const status = service.getImportStatus(result.jobId, 'user-1', 'org-1');
      expect(status).toMatchObject({ status: 'COMPLETED', importedCount: 4 });
    });

    it('confirms once, for the same user and organization', async () => {
      const { jobId } = await preview(...everySheet);
      const attempt = (user: string, organization: string | undefined) => () =>
        service.confirmImport(jobId, user, organization, OrgRole.ADMIN);

      await expect(attempt('user-2', 'org-1')()).rejects.toThrow(
        NotFoundException,
      );
      await expect(attempt('user-1', 'org-2')()).rejects.toThrow(
        NotFoundException,
      );
      await expect(attempt('user-1', undefined)()).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        service.confirmImport('nope', 'user-1', 'org-1', OrgRole.ADMIN),
      ).rejects.toThrow(NotFoundException);
      await flush();
      expectNothingWritten();

      await attempt('user-1', 'org-1')();
      await expect(attempt('user-1', 'org-1')()).rejects.toThrow(
        ConflictException,
      );
      await flush();
      await expect(attempt('user-1', 'org-1')()).rejects.toThrow(
        ConflictException,
      );
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });

    it('expires an unconfirmed preview and restarts the clock on confirm', async () => {
      jest.useFakeTimers({ advanceTimers: true });
      try {
        const timed = new MultiSheetImportService(
          prisma,
          planLimits as never,
          productsService as never,
          customersService as never,
          suppliersService as never,
          usersService as never,
          modules as never,
          {} as never,
        );
        const file = await buildFile(everySheet);
        const start = () =>
          timed.startPreview(file, 'user-1', 'org-1', OrgRole.ADMIN);
        const confirmAs = (jobId: string) =>
          timed.confirmImport(jobId, 'user-1', 'org-1', OrgRole.ADMIN);
        const minutes = (count: number) =>
          jest.setSystemTime(Date.now() + count * 60_000);

        const stale = await start();
        minutes(31);
        await expect(confirmAs(stale.jobId)).rejects.toThrow(NotFoundException);

        const fresh = await start();
        minutes(29);
        await confirmAs(fresh.jobId);
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        expect(
          timed.getImportStatus(fresh.jobId, 'user-1', 'org-1').status,
        ).toBe('COMPLETED');
        timed.onModuleDestroy();
      } finally {
        jest.useRealTimers();
      }
    });

    it('discards only the same user previous unconfirmed preview', async () => {
      const confirmed = await preview(...everySheet);
      await confirm(confirmed.jobId);
      const first = await preview(...everySheet);
      const other = await service.startPreview(
        await buildFile(everySheet),
        'user-2',
        'org-1',
        OrgRole.ADMIN,
      );
      const second = await preview(...everySheet);

      expect(() =>
        service.getImportStatus(first.jobId, 'user-1', 'org-1'),
      ).toThrow(NotFoundException);
      for (const [jobId, userId] of [
        [confirmed.jobId, 'user-1'],
        [second.jobId, 'user-1'],
        [other.jobId, 'user-2'],
      ]) {
        expect(service.getImportStatus(jobId, userId, 'org-1').jobId).toBe(
          jobId,
        );
      }
    });

    it('has nothing to retry before the confirm', async () => {
      const { jobId } = await preview(
        products(['Nombre', 'Precio Venta', 'Stock'], ['', 100, 1]),
      );

      await expect(
        service.retryImportRow(
          jobId,
          'user-1',
          'org-1',
          { rowIndex: 2, sheetId: 'productos', correctedData: {} },
          OrgRole.ADMIN,
        ),
      ).rejects.toThrow(NotFoundException);
      expectNothingWritten();
    });

    it('counts in the preview what the confirm then does', async () => {
      prisma.product.findMany.mockResolvedValue([
        { id: 'db', sku: 'DB-SKU', barcode: 'DB-BAR', name: 'En la base' },
      ]);
      // A matched row reads the sites the person could move stock at.
      prisma.organization = {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ plan: 'BASIC' }),
      };
      prisma.location = { findMany: jest.fn().mockResolvedValue([]) };
      productsService.create.mockImplementation((input: any) =>
        input.barcode === 'DB-BAR'
          ? Promise.reject(new ConflictException('Barcode already exists'))
          : Promise.resolve(undefined),
      );
      const sheet = products(
        [
          'Nombre',
          'SKU',
          'Codigo de Barras',
          'Precio Venta',
          'Stock',
          'Tipo de Producto',
        ],
        ['Valid', 'A', '1', 100, 1],
        ['Twice in the file', 'A', '2', 100, 1],
        ['SKU in database', 'DB-SKU', '3', 100, 1],
        ['Barcode in database', 'B', 'DB-BAR', 100, 1],
        ['Takes the freed SKU', 'B', '4', 100, 1],
        ['', 'C', '5', 100, 1],
        ['a'.repeat(201), 'D', '6', 100, 1],
        ['Service', 'E', null, 100, null, 'Servicio'],
        ['No stock', 'F', null, 100, null],
      );

      const before = await preview(sheet);
      const after = await confirm(before.jobId);

      expect(before).toMatchObject({
        willCreate: 3,
        errorCount: 5,
        existingCount: 1,
      });
      expect(after).toMatchObject({
        importedCount: 3,
        errorCount: 5,
        skippedCount: 1,
      });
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
      expect(before.sheets[0].sample.map(({ row }) => row)).toEqual([2, 6, 9]);
    });

    it('finds emails of other organizations and ADMIN rows only the owner may create', async () => {
      prisma.user.findMany.mockResolvedValue([{ email: 'taken@correo.com' }]);
      prisma.organizationUser.findFirst.mockResolvedValue({
        isPrimaryOwner: false,
      });
      usersService.create.mockImplementation((input: any) => {
        if (input.role === 'ADMIN') {
          return Promise.reject(new ForbiddenException('Only the owner'));
        }
        return input.email === 'taken@correo.com'
          ? Promise.reject(new ConflictException('User already exists'))
          : Promise.resolve(undefined);
      });

      const before = await preview({
        name: 'Usuarios',
        headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
        rows: [
          ['taken@correo.com', PASSWORD, 'Uno', null],
          ['boss@correo.com', PASSWORD, 'Dos', 'Admin'],
          ['new@correo.com', PASSWORD, 'Tres', null],
        ],
      });
      const after = await confirm(before.jobId);

      const expected = [
        expect.objectContaining({ row: 2, code: 'DUPLICATE_EMAIL' }),
        expect.objectContaining({ row: 3, code: 'FORBIDDEN_ROLE' }),
      ];
      expect(before.sheets[0].errors).toEqual(expected);
      expect(after.errors).toEqual(expected);
      expect(before.willCreate).toBe(1);
      expect(after.importedCount).toBe(1);
      // Once for the preview and once for the run, which refuses them too.
      expect(prisma.user.findMany).toHaveBeenCalledTimes(2);
    });

    it('lets the primary owner preview an ADMIN row', async () => {
      prisma.organizationUser.findFirst.mockResolvedValue({
        isPrimaryOwner: true,
      });

      const result = await preview({
        name: 'Usuarios',
        headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
        rows: [['boss@correo.com', PASSWORD, 'Dos', 'Admin']],
      });

      expect(result).toMatchObject({ willCreate: 1, errorCount: 0 });
    });

    it('returns the first 100 errors and 5 sample rows, with a fixed number of reads', async () => {
      const result = await preview(
        products(
          ['Nombre', 'Precio Venta', 'Stock', 'Codigo de Barras'],
          ...Array.from({ length: 130 }, () => ['', 100, 1]),
          ...Array.from({ length: 7 }, (_, index) => ['Pan', 100, 1, index]),
        ),
      );

      expect(result).toMatchObject({ errorCount: 130, willCreate: 7 });
      expect(result.sheets[0].errors).toHaveLength(100);
      expect(result.sheets[0].sample).toHaveLength(5);
      expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
      // The catalogue's names and the ones the rows ask for.
      expect(prisma.category.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.category.findFirst).not.toHaveBeenCalled();
    });
  });

  it('never shows what a damaged password cell holds', async () => {
    const result = await preview({
      name: 'Usuarios',
      headers: ['Email', 'Contraseña', 'Nombre'],
      rows: [['a@correo.com', '#REF!', 'Ana']],
    });

    expect(result.sheets[0].errors).toEqual([
      expect.objectContaining({ code: 'INVALID_CELL', field: 'password' }),
    ]);
    expect(JSON.stringify(result)).not.toContain('#REF!');
  });

  describe('S7 notices', () => {
    const category = (name: string, extra: object = {}) => ({
      id: `cat-${name}`,
      name,
      active: true,
      taxable: false,
      defaultTaxRate: null,
      defaultTaxCode: null,
      ...extra,
    });

    beforeEach(() => {
      const existing = [
        category('Licores', { taxable: true, defaultTaxRate: 19 }),
        category('Vieja', { active: false }),
      ];
      prisma.category.findMany.mockResolvedValue(existing);
      prisma.category.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(
          existing.find(
            ({ name }) =>
              name.toLowerCase() === where.name.equals.toLowerCase(),
          ) ?? null,
        ),
      );
      prisma.category.update.mockImplementation(({ where }: any) =>
        Promise.resolve({
          ...existing.find(({ id }) => id === where.id),
          active: true,
        }),
      );
    });

    const sheet = products(
      [
        'Nombre',
        'SKU',
        'Precio Venta',
        'Stock',
        'Categoria',
        'Precio Costo',
        'IVA',
        'PVP',
        'Marca',
        'Nombre',
      ],
      ['Ron', 'R-1', 100, 1, 'licores', 50, null, 90, 'x', 'otro'],
      ['Vino', null, 100, 1, 'Licores', null, 0],
      ['Radio', 'R-3', 100, 1, 'vieja', 50, 5],
      ['Gorra', 'R-4', 100, 1, 'ropa nueva', 50],
      ['Cae', null, 100, 1, 'ropa nueva', null],
    );

    const columns = [
      {
        code: 'UNKNOWN_COLUMNS',
        message:
          'Se ignora una columna que el importador no reconoce: «Marca».',
        count: 1,
        rows: [],
        items: ['Marca'],
      },
      {
        code: 'DUPLICATE_COLUMNS',
        message:
          'Hay columnas repetidas para un mismo dato: se usa «Precio Venta» y se ignora «PVP»; se usa «Nombre» y se ignora «Nombre».',
        count: 2,
        rows: [],
        items: ['PVP', 'Nombre'],
      },
    ];
    const categories = [
      {
        code: 'CATEGORY_CREATED',
        message: 'Categoría nueva que se crea: Ropa Nueva.',
        count: 1,
        rows: expect.any(Array),
        items: ['Ropa Nueva'],
      },
      {
        code: 'CATEGORY_REACTIVATED',
        message: 'Categoría inactiva que vuelve a quedar activa: Vieja.',
        count: 1,
        rows: [4],
        items: ['Vieja'],
      },
    ];
    const inherited = {
      code: 'TAX_INHERITED',
      message:
        '2 productos sin impuesto en el archivo quedan con el impuesto de su categoría (19 %).',
      count: 2,
      rows: [2, 3],
      items: ['Licores'],
    };

    it('says what is ignored and what is assumed, before and after', async () => {
      productsService.create.mockImplementation((input: any) =>
        input.name === 'Cae'
          ? Promise.reject(new Error('boom'))
          : Promise.resolve(undefined),
      );

      const before = await preview(
        sheet,
        {
          name: 'Ventas',
          headers: ['Total'],
        },
        { name: 'Instrucciones', headers: ['Ayuda'] },
        { name: 'Hoja2' },
      );
      const after = await confirm(before.jobId);

      expect(before.ignoredSheets).toEqual(['Ventas']);
      expect(after.ignoredSheets).toEqual(['Ventas']);
      // The first of two identical headers is the one read.
      expect(before.sheets[0].sample[0].values.name).toBe('Ron');
      expect(inputs(productsService.create)[0]).toMatchObject({ name: 'Ron' });
      expect(before.sheets[0].columns.slice(-3)).toEqual([
        { header: 'PVP', field: null },
        { header: 'Marca', field: null },
        { header: 'Nombre', field: null },
      ]);

      const assumed = (rows: number[], skuRows: number[]) => [
        {
          code: 'COST_INFERRED',
          message: `${rows.length === 1 ? '1 producto' : `${rows.length} productos`} sin precio de costo: se toma el precio de venta como costo.`,
          count: rows.length,
          rows,
          items: [],
        },
        {
          code: 'SKU_GENERATED',
          message: `${skuRows.length === 1 ? '1 producto' : `${skuRows.length} productos`} sin SKU: se ${skuRows.length === 1 ? 'le' : 'les'} genera uno automático.`,
          count: skuRows.length,
          rows: skuRows,
          items: [],
        },
      ];
      expect(before.sheets[0].notices).toEqual([
        ...columns,
        ...categories,
        inherited,
        ...assumed([3, 6], [3, 6]),
      ]);
      // Row 6 was not created: only what really happened is reported.
      expect(after.sheets[0].notices).toEqual([
        ...columns,
        ...categories,
        inherited,
        ...assumed([3], [3]),
      ]);
      // Rows 2 to 5 carry an assumed value or a changed category.
      expect(after.sheets[0].warnings).toBe(4);
      expect(after.warningCount).toBe(4);
      expect(after.warnings).toEqual([]);
    });

    it('keeps an assumed value assumed when the row is retried', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('boom'));
      productsService.create.mockRejectedValueOnce(new Error('boom'));
      const failed = await run(
        products(
          ['Nombre', 'SKU', 'Precio Venta', 'Precio Costo', 'Stock'],
          ['Pan', null, 100, null, 1],
        ),
      );
      expect(failed.warningCount).toBe(0);

      const status = await service.retryImportRow(
        failed.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'productos',
          correctedData: { salePrice: '200' },
        },
        OrgRole.ADMIN,
      );

      expect(inputs(productsService.create)[1]).toMatchObject({
        sku: 'IMP-001',
        costPrice: 200,
      });
      expect(status.warningCount).toBe(1);
      // The category was created by the attempt that failed, and is reported.
      expect(status.sheets[0].notices.map(({ code }) => code)).toEqual([
        'CATEGORY_CREATED',
        'COST_INFERRED',
        'SKU_GENERATED',
      ]);
    });
  });

  describe('S8 rejected sheets', () => {
    it('names the missing columns', async () => {
      const result = await preview({
        name: 'Productos',
        headers: ['SKU'],
        rows: [['A']],
      });

      expect(result).toMatchObject({ willCreate: 0, errorCount: 0 });
      expect(result.sheets[0]).toMatchObject({
        rejected: true,
        willCreate: 0,
        missingRequiredFields: ['name', 'salePrice', 'stock'],
        rejectionMessage:
          'Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega las columnas «Nombre», «Precio Venta», «Stock».',
        sample: [],
        errors: [],
      });
    });

    it('says the plan limit, the same way the run decides it', async () => {
      planLimits.getLimitStatus.mockResolvedValue({ current: 99, limit: 100 });

      const result = await preview(
        products(
          ['Nombre', 'Precio Venta', 'Stock'],
          ['Pan', 100, 1],
          ['Leche', 100, 1],
        ),
      );
      const status = await confirm(result.jobId);

      expect(result.sheets[0]).toMatchObject({
        rejected: true,
        willCreate: 0,
        rejectionMessage:
          'Supera el límite del plan: la cuenta tiene 99 de 100 y esta hoja crearía 2 más.',
      });
      expect(status.sheets[0]).toMatchObject({
        status: 'REJECTED',
        planLimitRejected: true,
      });
      expect(productsService.create).not.toHaveBeenCalled();
    });

    it('says the role the users sheet needs', async () => {
      const result = await service.startPreview(
        await buildFile(everySheet),
        'user-1',
        'org-1',
        OrgRole.CASHIER,
      );

      expect(result.willCreate).toBe(3);
      expect(result.sheets[3]).toMatchObject({
        rejected: true,
        rejectionMessage:
          'Solo un administrador puede importar la hoja Usuarios',
      });
    });
  });

  describe('S12 the plate follows the vehicles module', () => {
    const customers: SheetFixture = {
      name: 'Clientes',
      headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Placa'],
      rows: [
        ['Ana', 'CC', '1', 'ABC12D'],
        // Too long for the column: it must not matter when it is ignored.
        ['Bo', 'CC', '2', 'P'.repeat(41)],
        ['Cam', 'CC', '3', null],
      ],
    };
    const disabled = {
      code: 'DISABLED_COLUMNS',
      message:
        'El módulo de vehículos está desactivado: se ignora la columna «Placa».',
      count: 1,
      rows: [],
      items: ['Placa'],
    };

    it('ignores the plate in the preview and in the run when the module is off', async () => {
      modules.isEnabled.mockResolvedValue(false);

      const before = await preview(customers);

      expect(modules.isEnabled.mock.calls).toEqual([['org-1', 'vehicles']]);
      expect(before).toMatchObject({ willCreate: 3, errorCount: 0 });
      expect(before.sheets[0].notices).toEqual([disabled]);
      expect(before.sheets[0].columns.at(-1)).toEqual({
        header: 'Placa',
        field: null,
      });
      expect(JSON.stringify(before.sheets[0].sample)).not.toContain('ABC12D');

      const after = await confirm(before.jobId);

      // Once for the preview, once for the run, whatever the rows.
      expect(modules.isEnabled).toHaveBeenCalledTimes(2);
      expect(after.errors).toEqual([]);
      expect(inputs(customersService.create)).toHaveLength(3);
      for (const input of inputs(customersService.create)) {
        expect(input).not.toHaveProperty('placaMoto');
      }
      expect(after.sheets[0].notices).toEqual([disabled]);
      expect(after.warningCount).toBe(0);
    });

    it('saves the plate when the module is on', async () => {
      const before = await preview(customers);
      const after = await confirm(before.jobId);

      expect(before).toMatchObject({ willCreate: 2, errorCount: 1 });
      expect(before.sheets[0].notices).toEqual([]);
      expect(before.sheets[0].sample[0].values.placaMoto).toBe('ABC12D');
      expect(inputs(customersService.create)[0]).toMatchObject({
        placaMoto: 'ABC12D',
      });
      expect(after.sheets[0].notices).toEqual([]);
    });

    it('lists every plate column as disabled, not as repeated', async () => {
      modules.isEnabled.mockResolvedValue(false);

      const before = await preview({
        name: 'Clientes',
        headers: ['Nombre', 'Tipo de Documento', 'Placa', 'Matricula'],
        rows: [['Ana', 'CC', 'ABC12D', 'XYZ98A']],
      });

      // The sheet is rejected for its missing column and still says it.
      expect(before.sheets[0].rejected).toBe(true);
      expect(before.sheets[0].notices).toEqual([
        {
          ...disabled,
          message:
            'El módulo de vehículos está desactivado: se ignoran las columnas «Placa», «Matricula».',
          count: 2,
          items: ['Placa', 'Matricula'],
        },
      ]);
      const after = await confirm(before.jobId);
      expect(after.sheets[0].notices).toEqual(before.sheets[0].notices);
    });

    it('cannot write a plate on retry either', async () => {
      // On at import time, off by the time of the retry.
      const failed = await run({
        name: 'Clientes',
        headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Email', 'Placa'],
        rows: [['Ana', 'CC', '1', 'mal', 'ABC12D']],
      });
      modules.isEnabled.mockResolvedValue(false);
      modules.isEnabled.mockClear();

      const status = await service.retryImportRow(
        failed.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'clientes',
          correctedData: { email: 'ana@correo.com', placaMoto: 'XYZ98A' },
        },
        OrgRole.ADMIN,
      );

      expect(modules.isEnabled).toHaveBeenCalledTimes(1);
      expect(status.sheets[0].imported).toBe(1);
      expect(inputs(customersService.create)[0]).not.toHaveProperty(
        'placaMoto',
      );
    });

    it('does not offer to edit a plate that is ignored', async () => {
      modules.isEnabled.mockResolvedValue(false);
      const failed = await run({
        name: 'Clientes',
        headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Placa'],
        rows: [[null, 'CC', '1', 'ABC12D']],
      });

      expect(failed.errors[0].editableFields).toContain('name');
      expect(failed.errors[0].editableFields).not.toContain('placaMoto');
    });
  });

  describe('S12 a retried row keeps saying what was assumed', () => {
    it.each([
      ['the tax', [1, null, 'x'], { taxRate: '19' }],
      ['the minimum stock', [1, 'x', null], { minStock: '2' }],
      ['the stock', ['x', null, null], { stock: '3' }],
    ] as Array<[string, ExcelJS.CellValue[], Record<string, unknown>]>)(
      'after a failure on %s',
      async (_, cells, correctedData) => {
        const failed = await run(
          products(
            [
              'Nombre',
              'SKU',
              'Precio Venta',
              'Precio Costo',
              'Stock',
              'Stock Minimo',
              'IVA',
            ],
            ['Pan', null, 100, null, ...cells],
          ),
        );
        expect(failed.errorCount).toBe(1);

        const status = await service.retryImportRow(
          failed.jobId,
          'user-1',
          'org-1',
          { rowIndex: 2, sheetId: 'productos', correctedData },
          OrgRole.ADMIN,
        );

        expect(inputs(productsService.create)).toEqual([
          expect.objectContaining({ sku: 'IMP-001', costPrice: 100 }),
        ]);
        expect(status.sheets[0].notices.map(({ code }) => code)).toEqual([
          'CATEGORY_CREATED',
          'COST_INFERRED',
          'SKU_GENERATED',
        ]);
        expect(status.warningCount).toBe(1);
      },
    );
  });

  describe('S12 a header row that is really data', () => {
    it('shows an unrecognised users column by its position only', async () => {
      const before = await preview({
        name: 'Usuarios',
        headers: ['ana@correo.com', 'MiClaveSecreta1', 'Ana'],
        rows: [['bo@correo.com', 'OtraClave98765', 'Bo']],
        edit: (worksheet) => {
          worksheet.getCell('E1').value = 'SecretaDeMas1';
        },
      });
      const after = await confirm(before.jobId);

      const positions = ['columna 1', 'columna 2', 'columna 3', 'columna 5'];
      expect(before.sheets[0].columns).toEqual(
        positions.map((header) => ({ header, field: null })),
      );
      expect(before.sheets[0].notices).toEqual([
        expect.objectContaining({ code: 'UNKNOWN_COLUMNS', items: positions }),
      ]);
      expect(after.sheets[0].notices).toEqual(before.sheets[0].notices);
      for (const payload of [before, after]) {
        const text = JSON.stringify(payload);
        for (const secret of [
          'ana@correo.com',
          'MiClaveSecreta1',
          'SecretaDeMas1',
        ]) {
          expect(text).not.toContain(secret);
        }
      }
    });

    it('keeps the names of recognised columns and of other sheets', async () => {
      const result = await preview(
        {
          name: 'Usuarios',
          headers: ['Correo', 'Clave', 'Nombre', 'Notas', 'Email'],
          rows: [['a@correo.com', PASSWORD, 'Ana', 'x', 'b@correo.com']],
        },
        products(['Nombre', 'Precio Venta', 'Stock', 'Marca'], ['Pan', 1, 1]),
      );

      expect(result.sheets[1].columns.map(({ header }) => header)).toEqual([
        'Correo',
        'Clave',
        'Nombre',
        'columna 4',
        'Email',
      ]);
      expect(result.sheets[1].willCreate).toBe(1);
      expect(result.sheets[0].columns.at(-1)).toEqual({
        header: 'Marca',
        field: null,
      });
    });
  });
});
