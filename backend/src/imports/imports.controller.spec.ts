import { NotFoundException } from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { ImportsController } from './imports.controller';
import type { RequestUser } from '../common/interfaces/request-user.interface';

describe('ImportsController', () => {
  const importsServiceMock = {
    getImportStatus: jest.fn(),
    retryImportRow: jest.fn(),
  };
  const multiSheetImportServiceMock = {
    startFullImport: jest.fn(),
    startPreview: jest.fn(),
    confirmImport: jest.fn(),
    getImportStatus: jest.fn(),
    retryImportRow: jest.fn(),
  };
  const templateServiceMock = {
    downloadTemplate: jest.fn(),
  };

  const cashierUser: RequestUser = {
    userId: 'cashier-1',
    email: 'cashier@example.com',
    organizationId: 'org-1',
    role: OrgRole.CASHIER,
    tokenVersion: 1,
    isSuperAdmin: false,
  };

  let controller: ImportsController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new ImportsController(
      importsServiceMock as never,
      multiSheetImportServiceMock as never,
      templateServiceMock as never,
    );
  });

  it.each([
    'downloadTemplate',
    'startProductsImport',
    'downloadFullTemplate',
    'startFullImport',
    'previewFullImport',
    'confirmImport',
    'getImportStatus',
    'retryImportRow',
    'retryImages',
  ] as const)('restricts %s to ADMIN', (route) => {
    expect(
      Reflect.getMetadata(ROLES_KEY, ImportsController.prototype[route]),
    ).toEqual([OrgRole.ADMIN]);
  });

  describe('full template endpoint', () => {
    it('streams the multi-sheet template via TemplateService', async () => {
      const res = { setHeader: jest.fn(), send: jest.fn() };
      await controller.downloadFullTemplate(res as never);
      expect(templateServiceMock.downloadTemplate).toHaveBeenCalledWith(res);
    });
  });

  describe('full import endpoint', () => {
    it('delegates to the multi-sheet orchestrator with the JWT org', async () => {
      const file = { originalname: 'a.xlsx' } as Express.Multer.File;
      await controller.startFullImport(file, cashierUser);
      expect(multiSheetImportServiceMock.startFullImport).toHaveBeenCalledWith(
        file,
        'cashier-1',
        'org-1',
        OrgRole.CASHIER,
      );
    });

    it('passes the request correlation identifier to the import service', async () => {
      const file = { originalname: 'a.xlsx' } as Express.Multer.File;
      await controller.startFullImport(file, cashierUser, {
        requestId: 'request-full-1',
      } as never);
      expect(multiSheetImportServiceMock.startFullImport).toHaveBeenCalledWith(
        file,
        'cashier-1',
        'org-1',
        OrgRole.CASHIER,
        'request-full-1',
      );
    });
  });

  describe('preview and confirm endpoints', () => {
    it('previews with the JWT user, organization and role', async () => {
      const file = { originalname: 'a.xlsx' } as Express.Multer.File;
      await controller.previewFullImport(file, cashierUser, {
        requestId: 'request-preview-1',
      } as never);
      expect(multiSheetImportServiceMock.startPreview).toHaveBeenCalledWith(
        file,
        'cashier-1',
        'org-1',
        OrgRole.CASHIER,
        'request-preview-1',
      );
    });

    it('confirms with the JWT user, organization and role', () => {
      controller.confirmImport('job-1', cashierUser);
      expect(multiSheetImportServiceMock.confirmImport).toHaveBeenCalledWith(
        'job-1',
        'cashier-1',
        'org-1',
        OrgRole.CASHIER,
      );
    });
  });

  describe('sheet-aware status dispatch', () => {
    it('falls back to the multi-sheet service when the product service does not own the job', () => {
      importsServiceMock.getImportStatus.mockImplementation(() => {
        throw new NotFoundException('No se encontró la importación solicitada');
      });
      multiSheetImportServiceMock.getImportStatus.mockReturnValue({
        jobId: 'full-job',
        sheets: [],
      });

      const result = controller.getImportStatus('full-job', {
        user: cashierUser,
      });

      expect(importsServiceMock.getImportStatus).toHaveBeenCalledWith(
        'full-job',
        'cashier-1',
        'org-1',
      );
      expect(multiSheetImportServiceMock.getImportStatus).toHaveBeenCalledWith(
        'full-job',
        'cashier-1',
        'org-1',
      );
      expect(result).toEqual({ jobId: 'full-job', sheets: [] });
    });

    it('returns the product job status when the product service owns it', () => {
      importsServiceMock.getImportStatus.mockReturnValue({
        jobId: 'product-job',
        sheets: [{ sheetId: 'productos' }],
      });

      const result = controller.getImportStatus('product-job', {
        user: cashierUser,
      });

      expect(
        multiSheetImportServiceMock.getImportStatus,
      ).not.toHaveBeenCalled();
      expect(result.jobId).toBe('product-job');
    });
  });

  it('passes the chosen treatment of existing products, with who chose it', () => {
    const products = { existing: 'update', stock: 'add' } as const;

    controller.confirmImport('job-1', cashierUser, { products });

    expect(multiSheetImportServiceMock.confirmImport).toHaveBeenCalledWith(
      'job-1',
      cashierUser.userId,
      cashierUser.organizationId,
      cashierUser.role,
      { products, actor: cashierUser },
    );
  });

  describe('sheet-aware retry dispatch', () => {
    it('routes a non-productos sheetId to the multi-sheet service', async () => {
      await controller.retryImportRow(
        'full-job',
        { rowIndex: 5, sheetId: 'clientes', correctedData: { name: 'X' } },
        cashierUser,
      );

      expect(multiSheetImportServiceMock.retryImportRow).toHaveBeenCalledWith(
        'full-job',
        'cashier-1',
        'org-1',
        { rowIndex: 5, sheetId: 'clientes', correctedData: { name: 'X' } },
        OrgRole.CASHIER,
      );
      expect(importsServiceMock.retryImportRow).not.toHaveBeenCalled();
    });

    it('retries a product row in the full job after an async lookup miss', async () => {
      const row = {
        rowIndex: 5,
        sheetId: 'productos' as const,
        correctedData: { name: 'Pan' },
      };
      const status = { jobId: 'full-job', importedCount: 1 };
      importsServiceMock.retryImportRow.mockRejectedValueOnce(
        new NotFoundException(),
      );
      importsServiceMock.getImportStatus.mockImplementationOnce(() => {
        throw new NotFoundException();
      });
      multiSheetImportServiceMock.retryImportRow.mockResolvedValueOnce(status);

      await expect(
        controller.retryImportRow('full-job', row, cashierUser),
      ).resolves.toBe(status);
      expect(importsServiceMock.retryImportRow).toHaveBeenCalledWith(
        'full-job',
        'cashier-1',
        'org-1',
        row,
      );
      expect(multiSheetImportServiceMock.retryImportRow).toHaveBeenCalledTimes(
        1,
      );
      expect(multiSheetImportServiceMock.retryImportRow).toHaveBeenCalledWith(
        'full-job',
        'cashier-1',
        'org-1',
        row,
        OrgRole.CASHIER,
      );
    });

    it('preserves the missing-row error of an existing product job', async () => {
      const error = new NotFoundException(
        'No se encontró un error pendiente para la fila indicada',
      );
      importsServiceMock.getImportStatus.mockReturnValueOnce({
        jobId: 'product-job',
      });
      importsServiceMock.retryImportRow.mockRejectedValueOnce(error);

      await expect(
        controller.retryImportRow(
          'product-job',
          { rowIndex: 5, correctedData: { name: 'Pan' } },
          cashierUser,
        ),
      ).rejects.toBe(error);
      expect(multiSheetImportServiceMock.retryImportRow).not.toHaveBeenCalled();
    });

    it('does not retry a product service failure through a second importer', async () => {
      const failure = new Error('Write failed');
      importsServiceMock.retryImportRow.mockRejectedValueOnce(failure);

      await expect(
        controller.retryImportRow(
          'product-job',
          { rowIndex: 5, correctedData: { name: 'Pan' } },
          cashierUser,
        ),
      ).rejects.toBe(failure);
      expect(multiSheetImportServiceMock.retryImportRow).not.toHaveBeenCalled();
    });

    it('routes an omitted sheetId (product-only) to the product service', async () => {
      importsServiceMock.retryImportRow.mockResolvedValue({
        jobId: 'product-job',
      });

      await controller.retryImportRow(
        'product-job',
        { rowIndex: 5, correctedData: { name: 'X' } },
        cashierUser,
      );

      expect(importsServiceMock.retryImportRow).toHaveBeenCalledWith(
        'product-job',
        'cashier-1',
        'org-1',
        { rowIndex: 5, correctedData: { name: 'X' } },
      );
      expect(multiSheetImportServiceMock.retryImportRow).not.toHaveBeenCalled();
    });
  });
});
