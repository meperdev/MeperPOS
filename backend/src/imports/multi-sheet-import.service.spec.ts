import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';
import { TemplateService } from './template.service';
import * as protectedDiagnostics from '../common/errors/protected-diagnostics';

type PlanLimitResult = {
  current: number;
  limit: number;
  exceeded: boolean;
};

interface SheetFixture {
  name: string;
  headers: string[];
  rows: ExcelJS.CellValue[][];
}

/** The row errors the status lists for one sheet. */
const errorsOf = <T extends { sheetId: string }>(
  { errors }: { errors: T[] },
  sheetId: string,
) => errors.filter((error) => error.sheetId === sheetId);

async function buildWorkbookBuffer(sheets: SheetFixture[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name);
    worksheet.addRow(sheet.headers);
    for (const row of sheet.rows) {
      worksheet.addRow(row);
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function makeFile(buffer: Buffer, name = 'import.xlsx'): Express.Multer.File {
  return {
    buffer,
    originalname: name,
    mimetype:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  } as Express.Multer.File;
}

/** A batch of the fake services creates its rows, one `create` each. */
const batching = (create: jest.Mock) =>
  jest.fn(async (rows: unknown[], ...context: unknown[]) => {
    for (const row of rows) await create(row, ...context);
  });

describe('MultiSheetImportService', () => {
  let service: MultiSheetImportService;
  let prisma: any;
  let planLimits: {
    getLimitStatus: jest.Mock;
    count: jest.Mock;
    invalidateCache: jest.Mock;
    checkLimit: jest.Mock;
  };
  let productsService: { create: jest.Mock; createBatch: jest.Mock };
  let customersService: { create: jest.Mock; createBatch: jest.Mock };
  let suppliersService: { create: jest.Mock; createBatch: jest.Mock };
  let usersService: { create: jest.Mock };

  beforeEach(() => {
    prisma = {
      product: { findMany: jest.fn().mockResolvedValue([]) },
      productStock: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { findMany: jest.fn().mockResolvedValue([]) },
      supplier: { findMany: jest.fn().mockResolvedValue([]) },
      organizationUser: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ isPrimaryOwner: true }),
      },
      // The users dry run asks which emails are registered anywhere.
      user: { findMany: jest.fn().mockResolvedValue([]) },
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
    planLimits = {
      getLimitStatus: jest
        .fn()
        .mockResolvedValue({ current: 0, limit: -1, exceeded: false }),
      count: jest.fn().mockResolvedValue(0),
      invalidateCache: jest.fn(),
      checkLimit: jest
        .fn()
        .mockResolvedValue({ allowed: true, current: 0, limit: -1 }),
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

    service = new MultiSheetImportService(
      prisma,
      planLimits as never,
      productsService as never,
      customersService as never,
      suppliersService as never,
      usersService as never,
      { isEnabled: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
    );
  });

  async function flush() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  describe('sheet resolution order', () => {
    it('processes sheets in Productos -> Clientes -> Proveedores -> Usuarios order regardless of file order', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['Cliente Uno', 'CC', '111']],
        },
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      expect(productsService.create).toHaveBeenCalledTimes(1);
      expect(customersService.create).toHaveBeenCalledTimes(1);
      const productCall =
        productsService.create.mock.invocationCallOrder[0] ?? 0;
      const customerCall =
        customersService.create.mock.invocationCallOrder[0] ?? 0;
      expect(productCall).toBeLessThan(customerCall);

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.status).toBe('COMPLETED');
      expect(status.sheets.map((sheet) => sheet.sheetId)).toEqual([
        'productos',
        'clientes',
      ]);
      expect(status.importedCount).toBe(2);
    });

    it('skips unknown and missing sheets leniently while recognized sheets still import', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Inventario',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Ignorado', 100, 1]],
        },
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Real', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.status).toBe('COMPLETED');
      expect(status.sheets.map((sheet) => sheet.sheetId)).toEqual([
        'productos',
      ]);
      expect(status.sheets[0].imported).toBe(1);
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('per-sheet column detection', () => {
    it('rejects a sheet missing a required column and keeps processing siblings', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Documento'],
          rows: [['Cliente Uno', '111']],
        },
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.status).toBe('COMPLETED');
      const clientes = status.sheets.find((s) => s.sheetId === 'clientes');
      expect(clientes?.status).toBe('REJECTED');
      expect(clientes?.missingRequiredFields).toContain('documentType');
      expect(customersService.create).not.toHaveBeenCalled();
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('plan-limit enforcement', () => {
    it('rejects an Usuarios sheet at the plan limit while other sheets still import', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'users'
            ? ({ current: 3, limit: 3, exceeded: true } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Usuarios',
          headers: ['Correo', 'Contraseña', 'Nombre'],
          rows: [['new@example.com', 'correct-horse-battery-staple', 'Nuevo']],
        },
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const usuarios = status.sheets.find((s) => s.sheetId === 'usuarios');
      expect(usuarios?.status).toBe('REJECTED');
      expect(usuarios?.planLimitRejected).toBe(true);
      expect(usersService.create).not.toHaveBeenCalled();
      expect(productsService.create).toHaveBeenCalledTimes(1);
      // The gate evicts the cached users count once to read a fresh one
      // before deciding; the post-processing invalidation is not reached.
      expect(
        planLimits.invalidateCache.mock.calls.filter(
          (call) => call[0] === 'users' && call[1] === 'org-1',
        ),
      ).toHaveLength(1);
    });

    it('rejects a Productos sheet that would exceed the product quota and writes nothing for that sheet', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'products'
            ? ({ current: 99, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [
            ['Producto Uno', 5000, 10],
            ['Producto Dos', 6000, 10],
          ],
        },
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['Cliente Uno', 'CC', '111']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const productos = status.sheets.find((s) => s.sheetId === 'productos');
      expect(productos?.status).toBe('REJECTED');
      expect(productos?.planLimitRejected).toBe(true);
      expect(productos?.imported).toBe(0);
      expect(productsService.create).not.toHaveBeenCalled();
      // Sibling sheets are unaffected, exactly as for usuarios/clientes.
      expect(customersService.create).toHaveBeenCalledTimes(1);
    });

    it('imports a Productos sheet whose duplicate and invalid rows push the raw count over the limit but whose real creates fit', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'products'
            ? ({ current: 99, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
          rows: [
            ['Producto Uno', 'P-1', 5000, 10],
            ['Duplicado', 'P-1', 6000, 10],
            ['Invalido', 'P-2', 'precio-invalido', 10],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const productos = status.sheets.find((s) => s.sheetId === 'productos');
      expect(productos?.status).toBe('COMPLETED');
      expect(productos?.planLimitRejected).not.toBe(true);
      expect(productos?.imported).toBe(1);
      expect(productos?.errors).toBe(2);
      expect(errorsOf(status, 'productos').map((error) => error.code)).toEqual([
        'DUPLICATE_SKU',
        'INVALID_PRICE',
      ]);
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });

    it('does not count a DB-barcode duplicate row in the Productos gate (B1)', async () => {
      prisma.product.findMany.mockResolvedValue([
        { sku: 'EXISTING-1', barcode: 'BC-EXIST' },
      ]);
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'products'
            ? ({ current: 99, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );
      productsService.create.mockImplementation((data: { barcode?: string }) =>
        data.barcode === 'BC-EXIST'
          ? Promise.reject(new ConflictException('Barcode already exists'))
          : Promise.resolve(undefined),
      );
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: [
            'Nombre',
            'SKU',
            'Codigo de Barras',
            'Precio Venta',
            'Stock',
          ],
          rows: [
            ['Dup Barcode Row', 'NEW-1', 'BC-EXIST', 5000, 10],
            ['Real Row', 'NEW-2', '', 5000, 10],
          ],
        },
      ]);
      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();
      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const productos = status.sheets.find((s) => s.sheetId === 'productos');
      expect(productos?.status).toBe('COMPLETED');
      expect(productos?.planLimitRejected).not.toBe(true);
      expect(productos?.imported).toBe(1);
      expect(errorsOf(status, 'productos').map((e) => e.code)).toEqual([
        'MATCH_CONFLICT',
      ]);
    });

    it('imports an Usuarios sheet whose in-file duplicate rows would not create but whose real creates fit', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'users'
            ? ({ current: 99, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Usuarios',
          headers: ['Correo', 'Contraseña', 'Nombre'],
          rows: [
            ['new@example.com', 'correct-horse-battery-staple', 'Nuevo'],
            ['new@example.com', 'correct-horse-battery-staple', 'Duplicado'],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const usuarios = status.sheets.find((s) => s.sheetId === 'usuarios');
      expect(usuarios?.status).toBe('COMPLETED');
      expect(usuarios?.planLimitRejected).not.toBe(true);
      expect(usuarios?.imported).toBe(1);
      expect(usuarios?.errors).toBe(1);
      expect(errorsOf(status, 'usuarios').map((e) => e.code)).toEqual([
        'DUPLICATE_EMAIL',
      ]);
      expect(usersService.create).toHaveBeenCalledTimes(1);
    });

    it('imports a Clientes sheet whose duplicate and invalid rows would not create but whose real creates fit', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'customers'
            ? ({ current: 99, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [
            ['Cliente Uno', 'CC', '111'],
            ['Duplicado', 'CC', '111'],
            ['', 'CC', '222'],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const clientes = status.sheets.find((s) => s.sheetId === 'clientes');
      expect(clientes?.status).toBe('COMPLETED');
      expect(clientes?.planLimitRejected).not.toBe(true);
      expect(clientes?.imported).toBe(1);
      expect(clientes?.errors).toBe(2);
      expect(customersService.create).toHaveBeenCalledTimes(1);
    });

    it('rejects a Productos sheet when a stale low cached count hides a full quota', async () => {
      let cachedCurrent = 0;
      planLimits.invalidateCache.mockImplementation(() => {
        cachedCurrent = 100;
      });
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'products'
            ? ({
                current: cachedCurrent,
                limit: 100,
                exceeded: cachedCurrent >= 100,
              } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [
            ['Producto Uno', 5000, 10],
            ['Producto Dos', 6000, 10],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const productos = status.sheets.find((s) => s.sheetId === 'productos');
      expect(productos?.status).toBe('REJECTED');
      expect(productos?.planLimitRejected).toBe(true);
      expect(productos?.planLimitMessage).toBe(
        'Supera el límite del plan (100/100)',
      );
      expect(productos?.imported).toBe(0);
      expect(productsService.create).not.toHaveBeenCalled();
    });

    it('reports PLAN_LIMIT_EXCEEDED on the row when a retry arrives at a full quota and creates nothing', async () => {
      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'customers'
            ? ({ current: 0, limit: 100, exceeded: false } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['', 'CC', '111']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();

      let status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.errorCount).toBe(1);

      planLimits.getLimitStatus.mockImplementation((type: string) =>
        Promise.resolve(
          type === 'customers'
            ? ({ current: 100, limit: 100, exceeded: true } as PlanLimitResult)
            : ({ current: 0, limit: -1, exceeded: false } as PlanLimitResult),
        ),
      );
      status = await service.retryImportRow(
        started.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'clientes',
          correctedData: { name: 'Cliente Corregido' },
        },
        OrgRole.ADMIN,
      );

      expect(customersService.create).not.toHaveBeenCalled();
      expect(status.status).toBe('COMPLETED');
      expect(status.importedCount).toBe(0);
      expect(status.errorCount).toBe(1);
      const clientes = status.sheets.find((s) => s.sheetId === 'clientes');
      expect(clientes?.status).toBe('COMPLETED');
      expect(clientes?.errors).toBe(1);
      expect(errorsOf(status, 'clientes')[0]).toMatchObject({
        row: 2,
        code: 'PLAN_LIMIT_EXCEEDED',
        message: 'Supera el límite del plan',
        retried: true,
        retriedSuccess: false,
      });
    });

    it('maps a plan-limit throw from create to a PLAN_LIMIT_EXCEEDED row error without rejecting the sheet', async () => {
      productsService.create.mockRejectedValue(
        new ForbiddenException({
          message: 'Plan limit exceeded for products',
          limit: 100,
          current: 100,
          exceeded: true,
          type: 'products',
        }),
      );
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const productos = status.sheets.find((s) => s.sheetId === 'productos');
      expect(status.status).toBe('COMPLETED');
      expect(productos?.status).toBe('COMPLETED');
      expect(productos?.planLimitRejected).not.toBe(true);
      expect(productos?.imported).toBe(0);
      expect(productos?.errors).toBe(1);
      expect(errorsOf(status, 'productos')[0]).toMatchObject({
        row: 2,
        code: 'PLAN_LIMIT_EXCEEDED',
        message: 'Supera el límite del plan',
      });
      expect(status.errors[0]).toMatchObject({
        code: 'PLAN_LIMIT_EXCEEDED',
        message: 'Supera el límite del plan',
      });
    });

    it('maps a plan-limit throw from create on retry to a PLAN_LIMIT_EXCEEDED row error', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['', 'CC', '111']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();

      customersService.create.mockRejectedValue(
        new ForbiddenException({
          message: 'Plan limit exceeded for customers',
          limit: 100,
          current: 100,
          exceeded: true,
          type: 'customers',
        }),
      );
      const status = await service.retryImportRow(
        started.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'clientes',
          correctedData: { name: 'Cliente Corregido' },
        },
        OrgRole.ADMIN,
      );

      expect(customersService.create).toHaveBeenCalledTimes(1);
      expect(status.status).toBe('COMPLETED');
      expect(status.importedCount).toBe(0);
      expect(status.errorCount).toBe(1);
      const clientes = status.sheets.find((s) => s.sheetId === 'clientes');
      expect(clientes?.status).toBe('COMPLETED');
      expect(errorsOf(status, 'clientes')[0]).toMatchObject({
        row: 2,
        code: 'PLAN_LIMIT_EXCEEDED',
        message: 'Supera el límite del plan',
        retried: true,
        retriedSuccess: false,
      });
    });

    it('invalidates the products plan cache after a processed productos sheet', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.sheets[0]?.status).toBe('COMPLETED');
      expect(planLimits.invalidateCache).toHaveBeenCalledWith(
        'products',
        'org-1',
      );
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });

    it('invalidates the users plan cache after a processed usuarios sheet', async () => {
      planLimits.getLimitStatus.mockResolvedValue({
        current: 1,
        limit: 3,
        exceeded: false,
      } as PlanLimitResult);

      const buffer = await buildWorkbookBuffer([
        {
          name: 'Usuarios',
          headers: ['Correo', 'Contraseña', 'Nombre'],
          rows: [['new@example.com', 'correct-horse-battery-staple', 'Nuevo']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      const usuarios = status.sheets.find((s) => s.sheetId === 'usuarios');
      expect(usuarios?.status).toBe('COMPLETED');
      expect(planLimits.invalidateCache).toHaveBeenCalledWith('users', 'org-1');
      expect(usersService.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('partial success', () => {
    it('reports a bad row without aborting the job and imports sibling rows', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [
            ['Bien', 5000, 10],
            ['Mal', 'precio-invalido', 10],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.status).toBe('COMPLETED');
      expect(status.importedCount).toBe(1);
      expect(status.errorCount).toBe(1);
      const sheet = status.sheets.find((s) => s.sheetId === 'productos');
      expect(sheet?.imported).toBe(1);
      expect(sheet?.errors).toBe(1);
      expect(errorsOf(status, 'productos')).toHaveLength(1);
      expect(errorsOf(status, 'productos')[0].code).toBe('INVALID_PRICE');
    });
  });

  describe('empty file', () => {
    it('throws 422 for a workbook with no data rows across sheets', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [],
        },
      ]);

      await expect(
        service.startFullImport(makeFile(buffer), 'user-1', 'org-1', undefined),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });

  describe('job status per-sheet breakdown', () => {
    it('returns global counters plus a per-sheet breakdown with counters', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [
            ['Cliente Uno', 'CC', '111'],
            ['Cliente Dos', 'CC', '222'],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.jobId).toBe(started.jobId);
      expect(status.status).toBe('COMPLETED');
      expect(status.totalRows).toBe(2);
      expect(status.processedRows).toBe(2);
      expect(status.importedCount).toBe(2);
      expect(status.sheets).toHaveLength(1);
      expect(status.sheets[0]).toMatchObject({
        sheetId: 'clientes',
        status: 'COMPLETED',
        totalRows: 2,
        processedRows: 2,
        imported: 2,
        skipped: 0,
        errors: 0,
        warnings: 0,
      });
    });
  });

  describe('codes read from the file', () => {
    async function importProducts(
      rows: Array<Array<string | number>>,
      formats: Record<string, string> = {},
    ) {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Productos');
      worksheet.addRow([
        'Nombre',
        'SKU',
        'Precio Venta',
        'Stock',
        'Codigo de Barras',
      ]);
      rows.forEach((row) => worksheet.addRow(row));
      for (const [address, numFmt] of Object.entries(formats)) {
        worksheet.getCell(address).numFmt = numFmt;
      }

      const started = await service.startFullImport(
        makeFile(Buffer.from(await workbook.xlsx.writeBuffer())),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();
      return started.jobId;
    }

    it('reads other columns as before, whatever their number format', async () => {
      await importProducts([[123, 'A', 5000, 10, '']], { A2: '000000' });

      expect(
        productsService.create.mock.calls.map(([dto]) => dto.name),
      ).toEqual(['123']);
    });

    it('keeps the zeros a zero-only number format shows and leaves other numbers unchanged', async () => {
      await importProducts(
        [
          ['Pan', 123, 5000, 10, 7701],
          ['Leche', 'L-1', 5000, 10, 7702011021005],
        ],
        { B2: '000000', E2: '0000000000000' },
      );

      expect(
        productsService.create.mock.calls.map(([dto]) => [
          dto.sku,
          dto.barcode,
          dto.salePrice,
        ]),
      ).toEqual([
        ['000123', '0000000007701', 5000],
        ['L-1', '7702011021005', 5000],
      ]);
    });

    it.each(['7.70E+12', '7,70E+12'])(
      'reports the barcode %s and stores nothing, also on an uncorrected retry',
      async (barcode) => {
        const jobId = await importProducts([
          ['Pan', 'PAN-1', 5000, 10, barcode],
        ]);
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

        const retried = await service.retryImportRow(
          jobId,
          'user-1',
          'org-1',
          {
            rowIndex: 2,
            sheetId: 'productos',
            correctedData: { name: 'Pan integral' },
          },
          OrgRole.ADMIN,
        );

        expect(retried).toMatchObject({
          importedCount: 0,
          errorCount: 1,
          errors: [rejected],
        });
        expect(productsService.create).not.toHaveBeenCalled();
      },
    );
  });

  describe('cells read from the file', () => {
    async function importSheets(sheets: SheetFixture[]) {
      const started = await service.startFullImport(
        makeFile(await buildWorkbookBuffer(sheets)),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();
      return started.jobId;
    }

    const retry = (
      jobId: string,
      sheetId: 'productos' | 'clientes' | 'proveedores' | 'usuarios',
      correctedData: Record<string, unknown>,
    ) =>
      service.retryImportRow(
        jobId,
        'user-1',
        'org-1',
        { rowIndex: 2, sheetId, correctedData },
        OrgRole.ADMIN,
      );

    const excelError = (code: string) => ({ error: code }) as ExcelJS.CellValue;
    const formula = (result: unknown) =>
      ({ formula: 'A1', result }) as ExcelJS.CellValue;

    const productHeaders = [
      'Nombre',
      'SKU',
      'Precio Venta',
      'Precio Costo',
      'Stock',
      'Descripcion',
    ];

    it('keeps the exact value of numeric cells, also on a retry', async () => {
      const jobId = await importSheets([
        {
          name: 'Productos',
          headers: productHeaders,
          rows: [
            ['Uno', 'A', 2.375, formula(1.125), 10, ''],
            ['', 'B', 2.375, formula(1.125), 10, ''],
          ],
        },
      ]);

      await service.retryImportRow(
        jobId,
        'user-1',
        'org-1',
        { rowIndex: 3, sheetId: 'productos', correctedData: { name: 'Dos' } },
        OrgRole.ADMIN,
      );

      expect(
        productsService.create.mock.calls.map(([dto]) => [
          dto.name,
          dto.salePrice,
          dto.costPrice,
        ]),
      ).toEqual([
        ['Uno', 2.375, 1.125],
        ['Dos', 2.375, 1.125],
      ]);
    });

    it('reads a formula as its result, including 0, false and empty text', async () => {
      await importSheets([
        {
          name: 'Productos',
          headers: productHeaders,
          rows: [
            [
              formula(0),
              formula(''),
              5000,
              formula(0),
              formula(0),
              formula(false),
            ],
          ],
        },
      ]);

      expect(productsService.create.mock.calls.map(([dto]) => dto)).toEqual([
        expect.objectContaining({
          name: '0',
          sku: 'IMP-001',
          costPrice: 0,
          stock: 0,
          description: 'false',
        }),
      ]);
    });

    it('reads the text of a hyperlink made of rich text', async () => {
      await importSheets([
        {
          name: 'Productos',
          headers: productHeaders,
          rows: [
            [
              {
                text: { richText: [{ text: 'Pan ' }, { text: 'integral' }] },
                hyperlink: 'https://example.com',
              } as unknown as ExcelJS.CellValue,
              'A',
              5000,
              '',
              10,
              '',
            ],
          ],
        },
      ]);

      expect(
        productsService.create.mock.calls.map(([dto]) => dto.name),
      ).toEqual(['Pan integral']);
    });

    it.each([
      '#N/A',
      '#REF!',
      '#VALUE!',
      '#DIV/0!',
      '#NAME?',
      '#NUM!',
      '#NULL!',
    ])('reports a %s cell instead of using a default', async (code) => {
      const jobId = await importSheets([
        {
          name: 'Productos',
          headers: productHeaders,
          rows: [['Pan', 'A', 5000, excelError(code), 10, '']],
        },
      ]);

      expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject({
        importedCount: 0,
        errorCount: 1,
        errors: [
          {
            row: 2,
            code: 'INVALID_CELL',
            field: 'costPrice',
            message:
              'La celda tiene un error de Excel. Escribe el dato que va ahí.',
            value: code,
          },
        ],
      });
      expect(productsService.create).not.toHaveBeenCalled();
      expect(prisma.category.create).not.toHaveBeenCalled();
    });

    it.each([
      {
        sheetId: 'productos' as const,
        sheet: {
          name: 'Productos',
          headers: ['Nombre', 'SKU', 'Precio Venta', 'Stock'],
          rows: [['Pan', formula({ error: '#N/A' }), 5000, 10]],
        },
        field: 'sku',
        value: 'PAN-1',
        service: () => productsService,
        created: { name: 'Pan', sku: 'PAN-1' },
      },
      {
        sheetId: 'clientes' as const,
        sheet: {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento', 'Segmento'],
          rows: [[excelError('#N/A'), 'CC', '111', 'VIP']],
        },
        field: 'name',
        value: 'Ana',
        service: () => customersService,
        created: { name: 'Ana', documentNumber: '111', segment: 'VIP' },
      },
      {
        sheetId: 'proveedores' as const,
        sheet: {
          name: 'Proveedores',
          headers: ['Nombre', 'Documento', 'Telefono', 'Tipo de Cuenta'],
          rows: [['Acme', '900', formula({ error: '#REF!' }), 'SAVINGS']],
        },
        field: 'phone',
        value: '300',
        service: () => suppliersService,
        created: { phone: '300', accountType: 'SAVINGS' },
      },
      {
        sheetId: 'usuarios' as const,
        sheet: {
          name: 'Usuarios',
          headers: ['Correo', 'Contraseña', 'Nombre', 'Rol'],
          rows: [
            [
              'new@example.com',
              'correct-horse-battery-staple',
              excelError('#VALUE!'),
              'INVENTORY_USER',
            ],
          ],
        },
        field: 'name',
        value: 'Nuevo',
        service: () => usersService,
        created: { name: 'Nuevo', role: 'INVENTORY_USER' },
      },
    ])(
      'reports an Excel error in the $sheetId sheet and imports the row once corrected',
      async ({ sheetId, sheet, field, value, service: target, created }) => {
        const jobId = await importSheets([sheet]);

        expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject(
          {
            importedCount: 0,
            errorCount: 1,
            errors: [{ row: 2, sheetId, code: 'INVALID_CELL', field }],
          },
        );
        expect(target().create).not.toHaveBeenCalled();

        const status = await retry(jobId, sheetId, { [field]: value });

        expect(status).toMatchObject({ importedCount: 1, errorCount: 0 });
        expect(target().create.mock.calls[0][0]).toMatchObject(created);
      },
    );
  });

  describe('sheet-aware retry', () => {
    it('retries a failed clientes row against the customer handler and reconciles counters', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['', 'CC', '111']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      let status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.errorCount).toBe(1);
      expect(status.importedCount).toBe(0);

      await service.retryImportRow(
        started.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'clientes',
          correctedData: { name: 'Cliente Corregido' },
        },
        OrgRole.ADMIN,
      );

      status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.errorCount).toBe(0);
      expect(status.importedCount).toBe(1);
      expect(customersService.create).toHaveBeenCalledTimes(1);
      expect(errorsOf(status, 'clientes')[0].retriedSuccess).toBe(true);
    });

    it('delegates retry to the correct sheet handler by sheetId', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['', 'CC', '111']],
        },
        {
          name: 'Proveedores',
          headers: ['Nombre', 'Documento'],
          rows: [['', '9001-1']],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      expect(customersService.create).not.toHaveBeenCalled();
      expect(suppliersService.create).not.toHaveBeenCalled();

      await service.retryImportRow(
        started.jobId,
        'user-1',
        'org-1',
        {
          rowIndex: 2,
          sheetId: 'proveedores',
          correctedData: { name: 'Proveedor Corregido' },
        },
        OrgRole.ADMIN,
      );

      expect(suppliersService.create).toHaveBeenCalledTimes(1);
      expect(customersService.create).not.toHaveBeenCalled();
    });
  });

  describe('keys of a product row that was not created', () => {
    const headers = [
      'Nombre',
      'SKU',
      'Codigo de Barras',
      'Precio Venta',
      'Stock',
    ];
    const bread = ['Pan', 'PAN-1', '7700000000001', 5000, 10];

    async function importProducts(rows: SheetFixture['rows']) {
      const started = await service.startFullImport(
        makeFile(
          await buildWorkbookBuffer([{ name: 'Productos', headers, rows }]),
        ),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();
      return started.jobId;
    }

    const retry = (
      jobId: string,
      rowIndex: number,
      correctedData: Record<string, unknown> = {},
    ) =>
      service.retryImportRow(
        jobId,
        'user-1',
        'org-1',
        { rowIndex, sheetId: 'productos', correctedData },
        OrgRole.ADMIN,
      );

    const imported = { importedCount: 1, errorCount: 0 };
    const failed = (code: string) => ({
      importedCount: 0,
      errorCount: 1,
      errors: [{ row: 2, code, retried: true, retriedSuccess: false }],
    });

    it('imports the row on retry after it failed to save', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('db down'));
      productsService.create.mockRejectedValueOnce(new Error('db down'));
      const jobId = await importProducts([bread]);

      expect(await retry(jobId, 2)).toMatchObject(imported);
    });

    it('imports the row on retry after a retry failed to save', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('db down'));
      productsService.create
        .mockRejectedValueOnce(new Error('db down'))
        .mockRejectedValueOnce(new Error('db down'));
      const jobId = await importProducts([bread]);

      expect(await retry(jobId, 2)).toMatchObject(failed('IMPORT_ROW_FAILED'));
      expect(await retry(jobId, 2)).toMatchObject(imported);
    });

    it('imports the row on retry after the plan limit refused a retry', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('db down'));
      productsService.create.mockRejectedValueOnce(new Error('db down'));
      const jobId = await importProducts([bread]);
      planLimits.getLimitStatus.mockResolvedValueOnce({
        current: 10,
        limit: 10,
        exceeded: true,
      });

      expect(await retry(jobId, 2)).toMatchObject(
        failed('PLAN_LIMIT_EXCEEDED'),
      );
      expect(productsService.create).toHaveBeenCalledTimes(1);
      expect(await retry(jobId, 2)).toMatchObject(imported);
    });

    it('lets a later row use the codes of a row that failed to save', async () => {
      productsService.createBatch.mockRejectedValueOnce(new Error('db down'));
      productsService.create.mockRejectedValueOnce(new Error('db down'));
      const jobId = await importProducts([bread, bread]);

      expect(service.getImportStatus(jobId, 'user-1', 'org-1')).toMatchObject({
        importedCount: 1,
        errors: [{ row: 2, code: 'IMPORT_ROW_FAILED' }],
      });
      // Row 3 was created with them, so row 2 is now the duplicate.
      expect(await retry(jobId, 2)).toMatchObject({
        importedCount: 1,
        errors: [{ row: 2, code: 'DUPLICATE_SKU' }],
      });
    });

    it('keeps the codes of a created row as duplicates', async () => {
      const jobId = await importProducts([
        bread,
        ['', 'LEC-1', '7700000000002', 4000, 5],
      ]);

      expect(
        await retry(jobId, 3, { name: 'Leche', sku: 'PAN-1' }),
      ).toMatchObject({ errors: [{ code: 'DUPLICATE_SKU' }] });
      expect(
        await retry(jobId, 3, { sku: 'LEC-1', barcode: '7700000000001' }),
      ).toMatchObject({ errors: [{ code: 'DUPLICATE_BARCODE' }] });
      expect(productsService.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('the template samples', () => {
    it('creates nothing from the untouched template', async () => {
      const buffer = await new TemplateService()
        .buildWorkbook()
        .xlsx.writeBuffer();

      await expect(
        service.startFullImport(
          makeFile(Buffer.from(buffer)),
          'user-1',
          'org-1',
          OrgRole.ADMIN,
        ),
      ).rejects.toThrow('El archivo no contiene filas para importar');
      for (const target of [
        productsService,
        customersService,
        suppliersService,
        usersService,
      ]) {
        expect(target.create).not.toHaveBeenCalled();
      }
    });

    it('refuses the password published in older templates', async () => {
      const started = await service.startFullImport(
        makeFile(
          await buildWorkbookBuffer([
            {
              name: 'Usuarios',
              headers: ['Email', 'Contraseña', 'Nombre', 'Rol'],
              rows: [
                [
                  'ejemplo@correo.com',
                  'ContrasenaSegura123',
                  'Ejemplo',
                  'CASHIER',
                ],
              ],
            },
          ]),
        ),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );
      await flush();

      expect(
        service.getImportStatus(started.jobId, 'user-1', 'org-1'),
      ).toMatchObject({
        importedCount: 0,
        errorCount: 1,
        errors: [
          {
            row: 2,
            code: 'INVALID_PASSWORD',
            field: 'password',
            message:
              'Es la de ejemplo de la plantilla y es pública. Escribe otra.',
          },
        ],
      });
      expect(usersService.create).not.toHaveBeenCalled();
    });
  });

  describe('handler dispatch', () => {
    it('routes each entity sheet to its matching create service', async () => {
      const buffer = await buildWorkbookBuffer([
        {
          name: 'Productos',
          headers: ['Nombre', 'Precio Venta', 'Stock'],
          rows: [['Producto Uno', 5000, 10]],
        },
        {
          name: 'Clientes',
          headers: ['Nombre', 'Tipo de Documento', 'Documento'],
          rows: [['Cliente Uno', 'CC', '111']],
        },
        {
          name: 'Proveedores',
          headers: ['Nombre', 'Documento'],
          rows: [['Proveedor Uno', '9001-1']],
        },
        {
          name: 'Usuarios',
          headers: ['Correo', 'Contraseña', 'Nombre'],
          rows: [
            ['user@example.com', 'correct-horse-battery-staple', 'Usuario'],
          ],
        },
      ]);

      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
      );

      await flush();

      expect(productsService.create).toHaveBeenCalledTimes(1);
      expect(customersService.create).toHaveBeenCalledTimes(1);
      expect(suppliersService.create).toHaveBeenCalledTimes(1);
      expect(usersService.create).toHaveBeenCalledTimes(1);
      expect(planLimits.invalidateCache).toHaveBeenCalledWith(
        'customers',
        'org-1',
      );
      expect(planLimits.invalidateCache).toHaveBeenCalledWith('users', 'org-1');

      const status = service.getImportStatus(started.jobId, 'user-1', 'org-1');
      expect(status.sheets).toHaveLength(4);
      expect(status.sheets.every((sheet) => sheet.imported === 1)).toBe(true);
    });
  });

  it('sanitizes unexpected row, event, and job diagnostics in multi-sheet status', async () => {
    const marker = 'sensitive-multi-sheet-db-marker';
    productsService.createBatch.mockRejectedValueOnce(new Error(marker));
    productsService.create.mockRejectedValueOnce(new Error(marker));
    const recordDiagnostic = jest.spyOn(
      protectedDiagnostics,
      'recordProtectedDiagnostic',
    );
    const buffer = await buildWorkbookBuffer([
      {
        name: 'Productos',
        headers: ['Nombre', 'Precio Venta', 'Stock'],
        rows: [['Producto Uno', 5000, 10]],
      },
    ]);

    const started = await service.startFullImport(
      makeFile(buffer),
      'user-1',
      'org-1',
      OrgRole.ADMIN,
      'request-multi-1',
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
    expect(status.errors[0]).not.toHaveProperty('mappedData');
    expect(status).not.toHaveProperty('fileName');
    expect(
      status.recentEvents.every((event) => !event.message.includes(marker)),
    ).toBe(true);
    expect(recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: started.jobId, row: 2 }),
      expect.any(Error),
    );
  });

  it('turns multi-sheet parser failures into a safe import exception', async () => {
    const marker = 'sensitive-workbook-parser-marker';
    const recordDiagnostic = jest.spyOn(
      protectedDiagnostics,
      'recordProtectedDiagnostic',
    );
    (service as any).parseWorkbook = jest
      .fn()
      .mockRejectedValue(new Error(marker));

    await expect(
      service.startFullImport(
        makeFile(Buffer.from('invalid')),
        'user-1',
        'org-1',
        OrgRole.ADMIN,
        'request-multi-2',
      ),
    ).rejects.toMatchObject({
      message: 'The import file could not be processed',
    });
    expect(recordDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        boundary: 'multi-sheet-import-parser',
        requestId: 'request-multi-2',
      }),
      expect.any(Error),
    );
  });

  describe('usuarios sheet role gate (privilege-escalation fix)', () => {
    const productosFixture: SheetFixture = {
      name: 'Productos',
      headers: ['Nombre', 'Precio Venta', 'Stock'],
      rows: [['Producto Uno', 5000, 10]],
    };
    const usuariosFixture: SheetFixture = {
      name: 'Usuarios',
      headers: ['Correo', 'Contraseña', 'Nombre', 'Rol'],
      rows: [
        [
          'attacker@example.com',
          'correct-horse-battery-staple',
          'Attacker',
          // The highest assignable role; the row validator refuses any
          // value outside the current OrgRole before the sheet gate.
          'ADMIN',
        ],
      ],
    };

    async function importAs(role: OrgRole | 'SUPER_ADMIN' | undefined) {
      const buffer = await buildWorkbookBuffer([
        productosFixture,
        usuariosFixture,
      ]);
      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        role,
      );
      await flush();
      return service.getImportStatus(started.jobId, 'user-1', 'org-1');
    }

    interface StatusSheet {
      sheetId: string;
      status?: string;
      imported?: number;
      roleRejected?: boolean;
      roleRejectedMessage?: string;
    }

    function sheetOf(
      status: { sheets: StatusSheet[] },
      sheetId: string,
    ): StatusSheet | undefined {
      return status.sheets.find((sheet) => sheet.sheetId === sheetId);
    }

    it.each([OrgRole.CASHIER, OrgRole.INVENTORY_USER])(
      'rejects the usuarios sheet for a %s caller instead of creating the user',
      async (role) => {
        const status = await importAs(role);

        expect(usersService.create).not.toHaveBeenCalled();

        const usuarios = sheetOf(status, 'usuarios');
        expect(usuarios).toMatchObject({
          status: 'REJECTED',
          roleRejected: true,
          roleRejectedMessage:
            'Solo un administrador puede importar la hoja Usuarios',
          imported: 0,
        });

        // The gate is surgical: sibling sheets keep importing.
        const productos = sheetOf(status, 'productos');
        expect(productos).toMatchObject({ imported: 1 });
        expect(productos?.status).not.toBe('REJECTED');
        expect(productsService.create).toHaveBeenCalledTimes(1);
      },
    );

    it('fails closed when the caller role is missing', async () => {
      const status = await importAs(undefined);

      expect(usersService.create).not.toHaveBeenCalled();
      expect(sheetOf(status, 'usuarios')).toMatchObject({
        status: 'REJECTED',
        roleRejected: true,
      });
    });

    it.each([OrgRole.ADMIN, 'SUPER_ADMIN' as const])(
      'still imports the usuarios sheet for a %s caller',
      async (role) => {
        const status = await importAs(role);

        expect(usersService.create).toHaveBeenCalledTimes(1);
        const usuarios = sheetOf(status, 'usuarios');
        expect(usuarios).toMatchObject({ imported: 1 });
        expect(usuarios?.status).not.toBe('REJECTED');
      },
    );

    it('forbids a CASHIER from reaching user creation through the retry endpoint', async () => {
      const buffer = await buildWorkbookBuffer([
        productosFixture,
        usuariosFixture,
      ]);
      const started = await service.startFullImport(
        makeFile(buffer),
        'user-1',
        'org-1',
        OrgRole.CASHIER,
      );
      await flush();

      await expect(
        service.retryImportRow(
          started.jobId,
          'user-1',
          'org-1',
          {
            rowIndex: 2,
            sheetId: 'usuarios',
            correctedData: { email: 'attacker@example.com' },
          },
          OrgRole.CASHIER,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(usersService.create).not.toHaveBeenCalled();
    });
  });
});
