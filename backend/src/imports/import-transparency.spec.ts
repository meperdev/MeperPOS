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

describe('Import transparency', () => {
  let service: MultiSheetImportService;
  let prisma: any;
  let planLimits: { getLimitStatus: jest.Mock; invalidateCache: jest.Mock };
  let productsService: { create: jest.Mock };
  let customersService: { create: jest.Mock };
  let suppliersService: { create: jest.Mock };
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
    productsService = { create: jest.fn().mockResolvedValue(undefined) };
    customersService = { create: jest.fn().mockResolvedValue(undefined) };
    suppliersService = { create: jest.fn().mockResolvedValue(undefined) };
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
    return service.getImportStatus(started.jobId, 'user-1');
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
        '«Nombre» supera el máximo de 200 caracteres',
      ],
      [
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Email'],
          rows: [['Ana', 'CC', '1', 'ana@']],
        },
        'email',
        '«Email» no es un correo válido',
      ],
      [
        {
          name: 'Proveedores',
          headers: ['Nombre', 'NIT', 'Email'],
          rows: [['Acme', '900', 'ventas']],
        },
        'email',
        '«Email» no es un correo válido',
      ],
      [
        {
          name: 'Usuarios',
          headers: ['Email', 'Contraseña', 'Nombre'],
          rows: [['a@correo.com', 'una-clave-larga-9', long(101)]],
        },
        'name',
        '«Nombre» supera el máximo de 100 caracteres',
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
        message: 'Solo el propietario puede crear administradores',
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
});
