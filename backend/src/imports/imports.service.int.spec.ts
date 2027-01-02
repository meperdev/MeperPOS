import * as ExcelJS from 'exceljs';
import { NotFoundException } from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { MultiSheetImportService } from './multi-sheet-import.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

// Handlers are stubbed: isolation specs exercise job ownership, not imports.
const productsServiceStub = {
  create: jest.fn(),
  createBatch: jest.fn().mockResolvedValue(undefined),
};
const planLimitsStub = {
  invalidateCache: jest.fn(),
  getLimitStatus: jest
    .fn()
    .mockResolvedValue({ current: 0, limit: -1, exceeded: false }),
};

const NOT_FOUND_MESSAGE = 'No se encontró la importación solicitada';

const PRODUCTS_CSV = [
  'Nombre,SKU,Categoria,Precio Venta,Precio Costo,Stock,Stock Minimo',
  'Producto Org A,SKU-INT-A,General,5000,3500,10,1',
].join('\n');

async function buildMultiSheetFile(
  salePrice: number | null = 5000,
): Promise<Express.Multer.File> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Productos');
  sheet.addRow(['Nombre', 'Precio Venta', 'Stock']);
  sheet.addRow(['Producto Multi Org A', salePrice, 10]);
  const buffer = await workbook.xlsx.writeBuffer();
  return {
    originalname: 'full.xlsx',
    buffer: Buffer.from(buffer as ArrayBuffer),
  } as unknown as Express.Multer.File;
}

describe('ImportsService — Integration (Two-Org Isolation)', () => {
  let fixture: TwoOrgFixture;
  let service: ImportsService;
  let multiSheetService: MultiSheetImportService;
  let jobAId: string;
  let multiSheetJobAId: string;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('imports-int');
    service = new ImportsService(
      fixture.prisma as never,
      productsServiceStub as never,
      planLimitsStub as never,
    );
    multiSheetService = new MultiSheetImportService(
      fixture.prisma as never,
      planLimitsStub as never,
      productsServiceStub as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const started = await service.startProductsImport(
      {
        originalname: 'products.csv',
        buffer: Buffer.from(PRODUCTS_CSV, 'utf-8'),
      } as unknown as Express.Multer.File,
      fixture.userAId,
      fixture.orgAId,
    );
    jobAId = started.jobId;

    const multiSheetStarted = await multiSheetService.startFullImport(
      await buildMultiSheetFile(),
      fixture.userAId,
      fixture.orgAId,
      'ADMIN',
    );
    multiSheetJobAId = multiSheetStarted.jobId;
  });

  afterAll(() => fixture.teardown());

  it('nonexistent job returns 404', () => {
    expect(() =>
      service.getImportStatus('missing-job', fixture.userAId, fixture.orgAId),
    ).toThrow(NotFoundException);
  });

  it("another user's job status read returns 404 (same as nonexistent), not 403", () => {
    expect(() =>
      service.getImportStatus(jobAId, fixture.userBId, fixture.orgAId),
    ).toThrow(NotFoundException);
    expect(() =>
      service.getImportStatus(jobAId, fixture.userBId, fixture.orgAId),
    ).toThrow(NOT_FOUND_MESSAGE);
  });

  it("another user's retry is denied with 404 and leaves the job unchanged", async () => {
    const before = service.getImportStatus(
      jobAId,
      fixture.userAId,
      fixture.orgAId,
    );

    await expect(
      service.retryImportRow(jobAId, fixture.userBId, fixture.orgAId, {
        rowIndex: 1,
        correctedData: {},
      }),
    ).rejects.toThrow(NOT_FOUND_MESSAGE);

    const after = service.getImportStatus(
      jobAId,
      fixture.userAId,
      fixture.orgAId,
    );
    expect(after.importedCount).toBe(before.importedCount);
    expect(after.errorCount).toBe(before.errorCount);
    expect(after.status).toBe(before.status);
  });

  it("another user's multi-sheet job access returns 404 (not 403)", () => {
    expect(() =>
      multiSheetService.getImportStatus(
        multiSheetJobAId,
        fixture.userBId,
        fixture.orgAId,
      ),
    ).toThrow(NotFoundException);
  });

  it('confirming another organization preview is 404 and writes nothing', async () => {
    const preview = await multiSheetService.startPreview(
      await buildMultiSheetFile(),
      fixture.userAId,
      fixture.orgAId,
      'ADMIN',
    );

    await expect(
      multiSheetService.confirmImport(
        preview.jobId,
        fixture.userAId,
        fixture.orgBId,
        'ADMIN',
      ),
    ).rejects.toThrow(NotFoundException);
    expect(
      multiSheetService.getImportStatus(
        preview.jobId,
        fixture.userAId,
        fixture.orgAId,
      ).status,
    ).toBe('PREVIEW');
  });

  describe('one admin of two organizations who switched to the other one', () => {
    const FAILED_ROW = { rowIndex: 2, correctedData: { salePrice: 5000 } };
    let controller: ImportsController;

    const actingIn = (organizationId: string): RequestUser => ({
      userId: fixture.userAId,
      email: 'admin@example.com',
      organizationId,
      role: OrgRole.ADMIN,
      tokenVersion: 0,
      isSuperAdmin: false,
    });
    const status = (jobId: string, organizationId: string) =>
      controller.getImportStatus(jobId, { user: actingIn(organizationId) });

    // One product without a price: the row fails and waits for a retry.
    const startIn: Record<string, () => Promise<{ jobId: string }>> = {
      'product-only': () =>
        service.startProductsImport(
          {
            originalname: 'products.csv',
            buffer: Buffer.from('Nombre,Precio Venta,Stock\nPan,,10', 'utf-8'),
          } as unknown as Express.Multer.File,
          fixture.userAId,
          fixture.orgAId,
        ),
      'multi-sheet': async () =>
        multiSheetService.startFullImport(
          await buildMultiSheetFile(null),
          fixture.userAId,
          fixture.orgAId,
          'ADMIN',
        ),
    };

    beforeAll(() => {
      controller = new ImportsController(
        service,
        multiSheetService,
        {} as never,
      );
    });

    it.each(['product-only', 'multi-sheet'])(
      'cannot read or retry the %s job, and nothing is written',
      async (kind) => {
        const { jobId } = await startIn[kind]();
        while (status(jobId, fixture.orgAId).status !== 'COMPLETED') {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        const before = status(jobId, fixture.orgAId);
        expect(before.errorCount).toBe(1);
        productsServiceStub.create.mockClear();
        productsServiceStub.createBatch.mockClear();

        expect(() => status(jobId, fixture.orgBId)).toThrow(NOT_FOUND_MESSAGE);
        await expect(
          controller.retryImportRow(
            jobId,
            FAILED_ROW,
            actingIn(fixture.orgBId),
          ),
        ).rejects.toThrow(NOT_FOUND_MESSAGE);
        await expect(
          controller.retryImportRow(
            jobId,
            { ...FAILED_ROW, sheetId: 'productos' },
            actingIn(fixture.orgBId),
          ),
        ).rejects.toThrow(NOT_FOUND_MESSAGE);

        expect(productsServiceStub.create).not.toHaveBeenCalled();
        expect(productsServiceStub.createBatch).not.toHaveBeenCalled();
        expect(status(jobId, fixture.orgAId)).toEqual(before);

        // The same retry from the job's own organization still goes through.
        const retried = await controller.retryImportRow(
          jobId,
          FAILED_ROW,
          actingIn(fixture.orgAId),
        );
        expect(retried.importedCount).toBe(1);
        expect(productsServiceStub.create).toHaveBeenCalledTimes(1);
      },
    );
  });
});
