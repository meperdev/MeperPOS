import { OrgRole } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { MultiSheetImportService } from './multi-sheet-import.service';

const MINUTE = 60_000;

describe('Import job expiry while photos run', () => {
  afterEach(() => jest.useRealTimers());

  it('keeps a job with work running and counts its 30 minutes from the end', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const prisma = {
      product: { findMany: jest.fn().mockResolvedValue([]) },
      productStock: { findMany: jest.fn().mockResolvedValue([]) },
      category: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'c', name: 'General', active: true }),
      },
    };
    const service = new MultiSheetImportService(
      prisma as never,
      {
        getLimitStatus: jest.fn().mockResolvedValue({ current: 0, limit: -1 }),
        invalidateCache: jest.fn(),
      } as never,
      { createBatch: jest.fn().mockResolvedValue(['p1']) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        save: jest.fn(async () => {
          await held;
          return { productId: 'p1', status: 'saved' };
        }),
      } as never,
    );
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Productos');
    sheet.addRow(['Nombre', 'Precio Venta', 'Stock', 'Imagen']);
    sheet.addRow(['Arroz', 100, 1, 'https://fotos.example.com/a.jpg']);
    const file = {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      originalname: 'a.xlsx',
    } as Express.Multer.File;
    const flush = () => jest.advanceTimersByTimeAsync(100);
    const { jobId } = await service.startFullImport(
      file,
      'user',
      'org',
      OrgRole.ADMIN,
    );
    await flush();
    const read = () => service.getImportStatus(jobId, 'user', 'org');

    await jest.advanceTimersByTimeAsync(90 * MINUTE);
    expect(read()).toMatchObject({
      status: 'COMPLETED',
      images: { status: 'RUNNING' },
    });

    release();
    await flush();
    await jest.advanceTimersByTimeAsync(29 * MINUTE);
    expect(read().images).toMatchObject({ status: 'COMPLETED', saved: 1 });

    await jest.advanceTimersByTimeAsync(7 * MINUTE);
    expect(read).toThrow('No se encontró la importación solicitada');
    service.onModuleDestroy();
  });
});
