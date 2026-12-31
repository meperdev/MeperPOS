import { ConflictException } from '@nestjs/common';
import { OrgRole, Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';

interface SheetFixture {
  name: string;
  headers: string[];
  rows: ExcelJS.CellValue[][];
}

const sheet = (
  name: string,
  headers: string[],
  ...rows: ExcelJS.CellValue[][]
): SheetFixture => ({ name, headers, rows });

async function buildFile(sheets: SheetFixture[]): Promise<Express.Multer.File> {
  const workbook = new ExcelJS.Workbook();
  for (const { name, headers, rows } of sheets) {
    const worksheet = workbook.addWorksheet(name);
    worksheet.addRow(headers);
    for (const row of rows) worksheet.addRow(row);
  }
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    originalname: 'import.xlsx',
  } as Express.Multer.File;
}

/** A stored product as the catalog reads it. */
const product = (sku: string, over: Record<string, unknown> = {}) => ({
  id: `id-${sku}`,
  sku,
  barcode: null,
  name: `Producto ${sku}`,
  description: null,
  costPrice: new Prisma.Decimal(500),
  salePrice: new Prisma.Decimal(1000),
  taxable: false,
  taxRate: new Prisma.Decimal(0),
  taxCode: null,
  minStock: 0,
  categoryId: 'cat-1',
  type: 'PRODUCT',
  tracksStock: true,
  active: true,
  stock: 1,
  reservedStock: 0,
  promotionType: null,
  promotionValue: null,
  imageUrl: null,
  ...over,
});

const PRODUCTS = [
  'Nombre',
  'SKU',
  'Codigo de Barras',
  'Precio Venta',
  'Precio Costo',
  'Stock',
  'Stock Minimo',
  'Impuesto',
  'Tipo de Producto',
  'Maneja Inventario',
  'Codigo de Impuesto',
];
/** A valid new product row with some cells replaced. */
const productRow = (over: Record<string, ExcelJS.CellValue>) => {
  const cells: Record<string, ExcelJS.CellValue> = {
    Nombre: 'Aceite',
    SKU: 'X-1',
    'Precio Venta': 1000,
    Stock: 1,
    ...over,
  };
  return PRODUCTS.map((header) => cells[header] ?? null);
};

const CUSTOMERS = [
  'Nombre',
  'Tipo de Documento',
  'Documento',
  'Segmento',
  'Email',
];
const SUPPLIERS = ['Nombre', 'Documento', 'Tipo de Cuenta'];
const USERS = ['Email', 'Contraseña', 'Nombre', 'Rol'];
const PASSWORD = 'Clave-Secreta-991';

describe('Import evidence', () => {
  let service: MultiSheetImportService;
  let prisma: any;

  beforeEach(() => {
    const reads = () => ({
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    });
    prisma = {
      product: reads(),
      productStock: reads(),
      customer: reads(),
      supplier: reads(),
      organizationUser: reads(),
      user: reads(),
      category: {
        ...reads(),
        create: jest.fn(({ data }) =>
          Promise.resolve({ id: 'cat-9', active: true, ...data }),
        ),
      },
      organization: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ plan: 'PRO' }),
      },
      location: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 's1', name: 'Principal', isDefault: true, active: true },
          ]),
      },
    };
    prisma.organizationUser.findFirst.mockResolvedValue({
      isPrimaryOwner: true,
    });
    const creator = () => ({
      create: jest.fn().mockResolvedValue({ id: 'new' }),
      createBatch: jest.fn((rows: unknown[]) =>
        Promise.resolve(rows.map((_, index) => `new-${index}`)),
      ),
    });
    service = new MultiSheetImportService(
      prisma,
      {
        getLimitStatus: jest.fn().mockResolvedValue({ current: 0, limit: -1 }),
        invalidateCache: jest.fn(),
      } as never,
      creator() as never,
      creator() as never,
      creator() as never,
      creator() as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  async function preview(...sheets: SheetFixture[]) {
    return service.startPreview(
      await buildFile(sheets),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
    );
  }

  const errorsOf = async (...sheets: SheetFixture[]) =>
    (await preview(...sheets)).sheets.flatMap((item) => item.errors);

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

  describe('what each row error says', () => {
    it.each([
      [
        { 'Precio Venta': '25 mil' },
        'salePrice',
        '25 mil',
        'No es un número claro. Escríbelo completo, por ejemplo 25000.',
      ],
      [
        { 'Precio Venta': null },
        'salePrice',
        '',
        'Falta el precio. Escribe un número mayor que 0, por ejemplo 25000.',
      ],
      [
        { 'Precio Venta': 0 },
        'salePrice',
        '0',
        'Debe ser mayor que 0. Escribe el precio, por ejemplo 25000.',
      ],
      [
        { 'Precio Costo': 'caro' },
        'costPrice',
        'caro',
        'No es un número claro. Escríbelo completo, por ejemplo 18000.',
      ],
      [
        { 'Precio Costo': -1 },
        'costPrice',
        '-1',
        'No puede ser negativo. Escribe 0 o más.',
      ],
      [
        { Stock: null },
        'stock',
        '',
        'Falta la cantidad. Escribe un número entero, por ejemplo 10, o 0 si no hay.',
      ],
      [
        { Stock: 2.5 },
        'stock',
        '2.5',
        'No es un número entero. Escribe las unidades sin decimales, por ejemplo 10.',
      ],
      [{ Stock: -3 }, 'stock', '-3', 'No puede ser negativo. Escribe 0 o más.'],
      [
        { 'Stock Minimo': 'pocos' },
        'minStock',
        'pocos',
        'No es un número entero. Escribe las unidades sin decimales, por ejemplo 5.',
      ],
      [
        { Impuesto: 150 },
        'taxRate',
        '150',
        'Escribe un porcentaje entre 0 y 100, por ejemplo 19.',
      ],
      [
        { 'Tipo de Producto': 'Combo' },
        'type',
        'Combo',
        'No es un tipo de producto. Escribe Producto o Servicio.',
      ],
      [
        { 'Maneja Inventario': 'quizás' },
        'tracksStock',
        'quizás',
        'No se entiende. Escribe Sí o No.',
      ],
      [
        { 'Codigo de Impuesto': 'XYZ', Impuesto: 19 },
        'taxCode',
        'XYZ',
        'No es un código de impuesto. Escribe IVA, INC o ICA.',
      ],
      [
        { 'Codigo de Impuesto': 'IVA', Impuesto: 0 },
        'taxCode',
        'IVA',
        'Un código de impuesto necesita un impuesto mayor que 0. Escribe el impuesto o borra el código.',
      ],
      [
        { 'Codigo de Barras': '7.70E+12' },
        'barcode',
        '7.70E+12',
        'Está en notación científica y perdió dígitos. Escribe el código completo en una celda con formato de texto.',
      ],
      [
        { 'Precio Venta': '#N/A' },
        'salePrice',
        '#N/A',
        'La celda tiene un error de Excel. Escribe el dato que va ahí.',
      ],
      [
        { 'Maneja Inventario': 'No', Stock: 4 },
        'stock',
        '4',
        'Un servicio o un producto sin inventario no lleva stock. Deja la celda vacía o escribe 0.',
      ],
    ])('productos %j', async (cells, field, value, message) => {
      const [error] = await errorsOf(
        sheet('Productos', PRODUCTS, productRow(cells)),
      );

      expect(error).toMatchObject({
        row: 2,
        field,
        value,
        message,
        subject: 'Aceite (X-1)',
      });
    });

    it('names a product without name by its code, and cuts long text', async () => {
      const long = 'a'.repeat(201);
      const [unnamed, tooLong] = await errorsOf(
        sheet(
          'Productos',
          PRODUCTS,
          productRow({ Nombre: null }),
          productRow({ Nombre: long, SKU: 'X-2' }),
        ),
      );

      expect(unnamed).toMatchObject({
        subject: 'X-1',
        value: '',
        message: 'Falta el nombre. Escribe cómo se llama el producto.',
      });
      expect(tooLong).toMatchObject({
        value: long.slice(0, 120),
        message: 'Tiene demasiados caracteres. Escribe máximo 200.',
        subject: `${long.slice(0, 120)} (X-2)`,
      });
    });

    it('reads as empty a column the file does not have', async () => {
      prisma.product.findMany.mockResolvedValue([product('A-1')]);
      const [error] = await errorsOf(
        sheet('Productos', ['SKU', 'Precio Venta'], ['A-1', 1200], ['Z', 5]),
      );

      expect(error).toMatchObject({
        row: 3,
        field: 'name',
        subject: 'Z',
        value: '',
      });
    });

    it('clientes', async () => {
      const errors = await errorsOf(
        sheet(
          'Clientes',
          CUSTOMERS,
          [null, 'CC', '1'],
          ['Ana', 'CC', null],
          ['Luz', null, '3'],
          ['Eva', 'CC', '4', 'Premium'],
          ['Sol', 'CC', '5', null, 'sol-arroba'],
        ),
      );

      expect(
        errors.map(({ field, value, message, subject }) => [
          field,
          value,
          subject,
          message,
        ]),
      ).toEqual([
        ['name', '', '1', 'Falta el nombre. Escribe cómo se llama el cliente.'],
        [
          'documentNumber',
          '',
          'Ana',
          'Falta el número de documento. Escríbelo, por ejemplo 1032456789.',
        ],
        [
          'documentType',
          '',
          'Luz (3)',
          'Falta el tipo de documento. Escríbelo, por ejemplo CC, NIT, CE o TI.',
        ],
        [
          'segment',
          'Premium',
          'Eva (4)',
          'No es un segmento. Escribe VIP, Frecuente, Ocasional o Inactivo, o deja la celda vacía.',
        ],
        [
          'email',
          'sol-arroba',
          'Sol (5)',
          'No es un correo válido. Escríbelo como nombre@dominio.com.',
        ],
      ]);
    });

    it('proveedores', async () => {
      const errors = await errorsOf(
        sheet(
          'Proveedores',
          SUPPLIERS,
          [null, '1'],
          ['Ferre', null],
          ['Moto', '3', 'Nequi'],
        ),
      );

      expect(
        errors.map(({ field, value, message, subject }) => [
          field,
          value,
          subject,
          message,
        ]),
      ).toEqual([
        [
          'name',
          '',
          '1',
          'Falta el nombre. Escribe cómo se llama el proveedor.',
        ],
        [
          'documentNumber',
          '',
          'Ferre',
          'Falta el número de documento. Escríbelo, por ejemplo 900123456-7.',
        ],
        [
          'accountType',
          'Nequi',
          'Moto (3)',
          'No es un tipo de cuenta. Escribe Ahorros o Corriente, o deja la celda vacía.',
        ],
      ]);
    });

    it('usuarios', async () => {
      const errors = await errorsOf(
        sheet(
          'Usuarios',
          USERS,
          [null, PASSWORD, 'Ana'],
          ['ana-arroba', PASSWORD, 'Ana'],
          ['b@x.co', null, 'Beto'],
          ['c@x.co', 'corta', 'Caro'],
          ['d@x.co', PASSWORD, null],
          ['e@x.co', PASSWORD, 'Eli', 'Jefe'],
        ),
      );

      expect(
        errors.map(({ field, value, message, subject }) => [
          field,
          value,
          subject,
          message,
        ]),
      ).toEqual([
        [
          'email',
          '',
          undefined,
          'Falta el correo. Escribe uno como nombre@dominio.com.',
        ],
        [
          'email',
          undefined,
          undefined,
          'No es un correo válido. Escríbelo como nombre@dominio.com.',
        ],
        [
          'password',
          undefined,
          'b@x.co',
          'Falta la contraseña. Escribe una de al menos 10 caracteres.',
        ],
        [
          'password',
          undefined,
          'c@x.co',
          'Es muy corta. Escribe una de al menos 10 caracteres.',
        ],
        [
          'name',
          '',
          'd@x.co',
          'Falta el nombre. Escribe cómo se llama la persona.',
        ],
        [
          'role',
          undefined,
          'e@x.co',
          'No es un rol. Escribe Administrador, Cajero o Inventario, o deja la celda vacía.',
        ],
      ]);
    });

    it('gives the blocked rows of existing products the same evidence', async () => {
      prisma.product.findMany.mockResolvedValue([product('A-1')]);
      const result = await preview(
        sheet('Productos', ['SKU', 'Precio Venta'], ['A-1', '25 mil']),
      );

      expect(result.sheets[0].existing!.blocked).toEqual([
        {
          row: 2,
          code: 'INVALID_PRICE',
          field: 'salePrice',
          message:
            'No es un número claro. Escríbelo completo, por ejemplo 25000.',
          subject: 'Producto A-1 (A-1)',
          value: '25 mil',
          choices: ['keep', 'add', 'replace'],
        },
      ]);
    });
  });

  describe('duplicates name what they clash with', () => {
    const headers = [
      'Nombre',
      'SKU',
      'Codigo de Barras',
      'Precio Venta',
      'Stock',
    ];

    it('two new products of the file', async () => {
      const errors = await errorsOf(
        sheet(
          'Productos',
          headers,
          ['Aceite 20W50 referencia 1', 'ACE-001', '770', 100, 1],
          ['Otro', 'ACE-001', null, 100, 1],
          ['Tercero', 'T-3', '770', 100, 1],
        ),
      );

      expect(errors.map(({ message }) => message)).toEqual([
        'El SKU «ACE-001» ya está en la fila 2 (Aceite 20W50 referencia 1).',
        'El código de barras «770» ya está en la fila 2 (Aceite 20W50 referencia 1).',
      ]);
    });

    it('two rows of one stored product', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('A-1', { barcode: '555' }),
      ]);
      const errors = await errorsOf(
        sheet(
          'Productos',
          headers,
          [null, 'A-1', null, 100, 1],
          [null, 'A-1', null, 100, 1],
          [null, null, '555', 100, 1],
        ),
      );

      expect(errors.map(({ message }) => message)).toEqual([
        'El SKU «A-1» ya está en la fila 2 (Producto A-1).',
        'Este producto ya está en la fila 2 (Producto A-1).',
      ]);
    });

    it('a document of the file and a stored one, clientes and proveedores', async () => {
      prisma.customer.findMany.mockResolvedValue([
        { documentNumber: '900', name: 'Ana guardada' },
      ]);
      prisma.supplier.findMany.mockResolvedValue([
        { documentNumber: '800', name: 'Ferre guardada' },
      ]);
      const errors = await errorsOf(
        sheet(
          'Clientes',
          CUSTOMERS,
          ['Luz', 'CC', '1'],
          ['Eva', 'CC', '1'],
          ['Sol', 'CC', '900'],
        ),
        sheet(
          'Proveedores',
          SUPPLIERS,
          ['Moto', '2'],
          ['Repuestos', '2'],
          ['Otro', '800'],
        ),
      );

      expect(errors.map(({ message }) => message)).toEqual([
        'El documento «1» ya está en la fila 2 (Luz).',
        'El documento «900» ya es del cliente registrado «Ana guardada».',
        'El documento «2» ya está en la fila 2 (Moto).',
        'El documento «800» ya es del proveedor registrado «Ferre guardada».',
      ]);
    });

    it('an email of the file, one of the business and one from elsewhere', async () => {
      prisma.organizationUser.findMany.mockResolvedValue([
        { user: { email: 'mia@x.co', name: 'Mía' } },
      ]);
      prisma.user.findMany.mockResolvedValue([{ email: 'otro@x.co' }]);
      const errors = await errorsOf(
        sheet(
          'Usuarios',
          USERS,
          ['a@x.co', PASSWORD, 'Ana'],
          ['a@x.co', PASSWORD, 'Beto'],
          ['mia@x.co', PASSWORD, 'Caro'],
          ['otro@x.co', PASSWORD, 'Dani'],
        ),
      );

      expect(errors.map(({ message }) => message)).toEqual([
        'El email «a@x.co» ya está en la fila 2.',
        'El email «mia@x.co» ya es del usuario registrado «Mía».',
        'Ya existe un usuario con ese correo',
      ]);
      expect(errors[2].subject).toBe('otro@x.co');
    });
  });

  describe('the status and its retries', () => {
    const headers = ['Nombre', 'SKU', 'Precio Venta', 'Stock', 'Descripcion'];

    it('carries the written cells for the edit form and follows a retry', async () => {
      const first = await run(
        sheet('Productos', headers, ['Aceite', 'X-1', '25 mil', 4]),
      );
      expect(first.errors[0]).toMatchObject({
        subject: 'Aceite (X-1)',
        value: '25 mil',
        rowData: {
          name: 'Aceite',
          sku: 'X-1',
          salePrice: '25 mil',
          stock: '4',
        },
      });
      expect(first.errors[0].rowData).not.toHaveProperty('description');

      const retried = await service.retryImportRow(
        first.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'productos',
          correctedData: { salePrice: 'gratis' },
        },
        OrgRole.ADMIN,
      );
      expect(retried.errors[0]).toMatchObject({
        value: 'gratis',
        rowData: { salePrice: 'gratis', stock: '4' },
      });
    });

    it('writes a number so that sending it back reads the same', async () => {
      const status = await run(
        sheet('Productos', headers, ['Aceite', 'X-1', 100, 1.125]),
      );

      // «1.125» would be read as one thousand one hundred and twenty five.
      expect(status.errors[0]).toMatchObject({
        value: '1.1250',
        rowData: { stock: '1.1250' },
      });
    });
  });

  describe('a password never travels', () => {
    const secrets = [PASSWORD, 'corta-9', 'ContrasenaSegura123'];
    const clean = (payload: unknown) => {
      const text = JSON.stringify(payload);
      for (const secret of secrets) expect(text).not.toContain(secret);
    };

    it('in the preview, the status, or a retry', async () => {
      const file = sheet(
        'Usuarios',
        [...USERS, 'PIN', 'Clave'],
        ['a@x.co', 'corta-9', 'Ana', 'Cajero', PASSWORD, PASSWORD],
        ['b@x.co', 'ContrasenaSegura123', 'Beto'],
        ['c@x.co', PASSWORD, 'Caro', 'Jefe', PASSWORD, PASSWORD],
        // Typed in another column, the password cell left empty.
        ['d@x.co', null, 'Dani', PASSWORD],
        [PASSWORD, null, 'Eli'],
        ['f@x.co', PASSWORD, null, PASSWORD],
      );
      clean(await preview(file));

      const status = await run(file);
      expect(status.errors).toHaveLength(6);
      clean(status);
      for (const error of status.errors) {
        expect(error.rowData).not.toHaveProperty('password');
      }

      const retried = await service.retryImportRow(
        status.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 5,
          sheetId: 'usuarios',
          correctedData: { password: PASSWORD },
        },
        OrgRole.ADMIN,
      );
      clean(retried);
    });

    it('typed where another value goes, whatever the retries send', async () => {
      const file = sheet(
        'Usuarios',
        USERS,
        ['a@x.co', null, 'Ana', PASSWORD],
        ['b@x.co', 'Beto', PASSWORD, 'Jefe'],
        [`${PASSWORD}@`, null, 'Eli'],
        ['c@x.co', 'corta-9', PASSWORD],
        // A valid row, whose name is what will be saved, and its duplicate.
        ['e@x.co', 'otra-clave-larga', PASSWORD],
        ['e@x.co', 'otra-clave-larga', 'Eva'],
      );
      clean((await preview(file)).sheets[0].errors);
      const status = await run(file);
      expect(status.errors).toHaveLength(5);
      clean(status.errors);

      // Another password in its cell must not bring back the misplaced one.
      for (const rowIndex of [2, 3, 4, 5]) {
        clean(
          await service.retryImportRow(
            status.jobId,
            'user-1',
            'org-1',
            {
              rowIndex,
              sheetId: 'usuarios',
              correctedData: { password: 'corta' },
            },
            OrgRole.ADMIN,
          ),
        );
      }
    });

    it('in a sheet without a header row', async () => {
      const file = sheet(
        'Usuarios',
        ['a@x.co', PASSWORD],
        ['b@x.co', PASSWORD],
      );
      clean(await preview(file));
      clean(await run(file));
    });
  });

  describe('changes counted by column', () => {
    it('leaves out, per stock choice, the rows that choice refuses', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('A-1'),
        { ...product('SRV'), type: 'SERVICE', tracksStock: false },
      ]);
      const result = await preview(
        sheet(
          'Productos',
          ['SKU', 'Precio Venta', 'Stock'],
          ['A-1', 1500, 5],
          ['SRV', 1500, 3],
          ['NUEVO', 1500, 1],
        ),
      );

      const { existing, errors } = result.sheets[0];
      expect(existing!.changesByField).toEqual({
        keep: { salePrice: 2 },
        add: { salePrice: 1 },
        replace: { salePrice: 1 },
      });
      // The file has no name column: the cell reads as empty.
      expect(errors).toEqual([
        expect.objectContaining({ row: 4, field: 'name', value: '' }),
      ]);
    });

    it('counts every matched row, not only the listed ones', async () => {
      const skus = Array.from({ length: 30 }, (_, index) => `A-${index}`);
      prisma.product.findMany.mockResolvedValue(
        skus.map((sku) => product(sku)),
      );
      prisma.category.findMany.mockResolvedValue([
        { id: 'cat-1', name: 'General', active: true },
      ]);
      const result = await preview(
        sheet(
          'Productos',
          ['SKU', 'Precio Venta', 'Precio Costo', 'Categoria', 'Stock'],
          ...skus.map((sku, index) => [
            sku,
            index < 27 ? 1500 : 1000,
            500,
            index === 29 ? 'Repuestos' : null,
            5,
          ]),
        ),
      );

      const existing = result.sheets[0].existing!;
      expect(existing.changes.length).toBeLessThan(30);
      expect(existing.changesByField.keep).toEqual({
        salePrice: 27,
        category: 1,
      });
      expect(existing.withChanges).toBe(28);
    });
  });

  describe('a price list that matches nothing', () => {
    const message =
      'Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega la columna «Nombre».';

    it('says so, in the preview and in the result', async () => {
      prisma.product.findMany.mockResolvedValue([product('A-1')]);
      const file = sheet(
        'Productos',
        ['SKU', 'Precio Venta', 'Stock'],
        ['Z-1', 1, 1],
        ['Z-2', 1, 1],
      );

      const [previewed] = (await preview(file)).sheets;
      expect(previewed).toMatchObject({
        rejected: true,
        rejectionMessage: message,
      });
      const status = await run(file);
      expect(status.sheets[0]).toMatchObject({
        status: 'REJECTED',
        missingRequiredFields: ['name'],
        rejectionMessage: message,
      });
    });

    it.each([
      ['no code column', ['Precio Venta', 'Stock'], [1, 1]],
      ['an empty code column', ['SKU', 'Precio Venta', 'Stock'], [null, 1, 1]],
    ])('keeps naming the missing column with %s', async (_, headers, cells) => {
      prisma.product.findMany.mockResolvedValue([product('A-1')]);
      const [previewed] = (await preview(sheet('Productos', headers, cells)))
        .sheets;

      expect(previewed.rejectionMessage).toBe(
        'Falta la columna obligatoria: «Nombre».',
      );
    });
  });

  it('words a conflict found only at creation', () => {
    const mapped = (
      service as unknown as {
        mapCreationError: (...args: unknown[]) => { message: string };
      }
    ).mapCreationError(new ConflictException('sku taken'), 2, {});

    expect(mapped.message).toBe(
      'Otro producto ya tiene este SKU. Escribe uno distinto.',
    );
  });
});
