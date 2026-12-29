import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as ExcelJS from 'exceljs';
import { OrgRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import type { LimitType } from '../plan-limits/plan-limits.constants';
import { ProductsService } from '../products/products.service';
import { CustomersService } from '../customers/customers.service';
import { SuppliersService } from '../suppliers/suppliers.service';
import { UsersService } from '../users/users.service';
import { BusinessModulesService } from '../business-modules/business-modules.service';
import {
  describeColumns,
  DISPLAY_HEADERS,
  mapRawRow,
  normalizeHeader,
  type SheetColumnDetectionResult,
} from './helpers/column-detector';
import { isBlankWorksheet, readWorksheet } from './helpers/worksheet-reader';
import { normalizeLookupKey, normalizeText } from './helpers/row-validator';
import { SheetNotices } from './engine/import-notices';
import type { ImportPreviewDto, ImportPreviewSheetDto } from './dto/import.dto';
import { SheetRegistry } from './engine/sheet-registry';
import {
  ProductHandler,
  parseProductRow,
} from './engine/handlers/product.handler';
import { CustomerHandler } from './engine/handlers/customer.handler';
import { SupplierHandler } from './engine/handlers/supplier.handler';
import { UserHandler } from './engine/handlers/user.handler';
import { PUBLIC_IMPORT_MESSAGES } from '../common/errors/public-error.model';
import { recordProtectedDiagnostic } from '../common/errors/protected-diagnostics';
import type {
  ImportRowError,
  ImportSheetHandler,
  ParsedFileRow,
  RowError,
  RowOutcome,
  SheetId,
  SheetRowContext,
  SheetStatus,
  ValidationResult,
} from './engine/import-sheet-handler.interface';
import { hasEffectiveRole } from '../common/guards/role-hierarchy';

type MultiSheetJobStatus =
  | 'PREVIEW'
  | 'PARSING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';
type ImportEventType = 'SUCCESS' | 'ERROR' | 'WARNING' | 'INFO';

/** Retry input for the sheet-aware retry endpoint (PR4 wires the DTO). */
export interface SheetAwareRetryDto {
  rowIndex: number;
  sheetId: SheetId;
  correctedData: Record<string, unknown>;
}

interface ImportWarning {
  rowIndex: number;
  warningCode: string;
  message: string;
}

interface ImportEvent {
  type: ImportEventType;
  message: string;
  rowIndex: number;
  timestamp: Date;
}

/** Who an import runs for. */
interface ImportOwner {
  userId: string;
  organizationId: string;
  callerRole: OrgRole | 'SUPER_ADMIN' | undefined;
}

/** What a sheet would do, without writing anything. */
interface DryRun {
  creatable: Array<{ rowIndex: number; data: Record<string, unknown> }>;
  errors: Array<RowError & { rowIndex: number }>;
}

/** What the create services would refuse, told from one read of the database. */
type FindRefusal = (data: Record<string, unknown>) => Error | undefined;

/** A row and what the checks before writing said of it. */
interface CheckedRow {
  row: ParsedFileRow;
  result: ValidationResult;
}

interface ParsedWorkbookSheet {
  name: string;
  sheetId?: SheetId;
  headers: string[];
  rows: ParsedFileRow[];
}

interface SheetJobState {
  sheetId: SheetId;
  status: SheetStatus;
  totalRows: number;
  processedRows: number;
  imported: number;
  skipped: number;
  errors: number;
  notices: SheetNotices;
  missingRequiredFields?: string[];
  planLimitRejected?: boolean;
  planLimitMessage?: string;
  roleRejected?: boolean;
  roleRejectedMessage?: string;
  mapping: Record<string, string>;
  rowErrors: ImportRowError[];
}

interface MultiSheetJob {
  id: string;
  userId: string;
  organizationId: string;
  callerRole: OrgRole | 'SUPER_ADMIN' | undefined;
  status: MultiSheetJobStatus;
  fileName: string;
  totalRows: number;
  processedRows: number;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
  ignoredSheets: string[];
  sheets: SheetJobState[];
  rowErrors: ImportRowError[];
  warnings: ImportWarning[];
  recentEvents: ImportEvent[];
  startedAt: Date;
  completedAt?: Date;
  error?: string;
  handlers: SheetRegistry;
  parsedSheets: ParsedWorkbookSheet[];
  correlationId: string;
}

const SHEET_ORDER: SheetId[] = [
  'productos',
  'clientes',
  'proveedores',
  'usuarios',
];

/** Sheets with a plan quota (S-01). `proveedores` has none. */
const SHEET_LIMIT_TYPES: Partial<Record<SheetId, LimitType>> = {
  productos: 'products',
  clientes: 'customers',
  usuarios: 'users',
};

const MAX_FILE_ROWS = 5000;
/** Rows written in one transaction. */
const BATCH_SIZE = 200;
const JOB_TTL_MS = 30 * 60 * 1000;
const MAX_RECENT_EVENTS = 10;
const MAX_PREVIEW_ERRORS = 100;
const PREVIEW_SAMPLE_ROWS = 5;
/** What a clientes sheet leaves out when the vehicles module is off. */
const VEHICLE_FIELDS: ReadonlySet<string> = new Set(['placaMoto']);
const JOB_NOT_FOUND_MESSAGE = 'No se encontró la importación solicitada';
const ROLE_REJECTED_MESSAGE = 'Solo un administrador puede importar la hoja Usuarios';

/**
 * A users sheet without a header row puts an email and a password where the
 * column names go, so an unrecognised header is only known by its position.
 */
function nameUserColumn(header: string, column: number): string {
  return describeColumns('usuarios', [header])[0].field
    ? header
    : `columna ${column}`;
}

@Injectable()
export class MultiSheetImportService implements OnModuleDestroy {
  private readonly jobs = new Map<string, MultiSheetJob>();
  private readonly cleanupInterval: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly planLimits: PlanLimitService,
    private readonly productsService: ProductsService,
    private readonly customersService: CustomersService,
    private readonly suppliersService: SuppliersService,
    private readonly usersService: UsersService,
    private readonly modules: BusinessModulesService,
  ) {
    this.cleanupInterval = setInterval(
      () => this.cleanupExpiredJobs(),
      5 * 60 * 1000,
    );
    this.cleanupInterval.unref?.();
  }

  onModuleDestroy() {
    clearInterval(this.cleanupInterval);
  }

  /** Preview and confirm in one step. */
  async startFullImport(
    file: Express.Multer.File,
    userId: string,
    organizationId: string | undefined,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    correlationId: string = randomUUID(),
  ) {
    const job = await this.createParsedJob(
      file,
      userId,
      organizationId,
      callerRole,
      correlationId,
    );
    this.jobs.set(job.id, job);
    return this.confirmImport(job.id, userId, organizationId, callerRole);
  }

  /**
   * Says what importing the file would do and writes nothing. The job waits
   * for {@link confirmImport}; a user keeps only their latest preview.
   */
  async startPreview(
    file: Express.Multer.File,
    userId: string,
    organizationId: string | undefined,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    correlationId: string = randomUUID(),
  ): Promise<ImportPreviewDto> {
    const job = await this.createParsedJob(
      file,
      userId,
      organizationId,
      callerRole,
      correlationId,
    );

    const sheets: ImportPreviewSheetDto[] = [];
    for (const { sheetId } of job.sheets) {
      sheets.push(await this.previewSheet(job, sheetId));
    }

    for (const [jobId, other] of this.jobs) {
      if (other.userId === userId && other.status === 'PREVIEW') {
        this.jobs.delete(jobId);
      }
    }
    this.jobs.set(job.id, job);

    return {
      jobId: job.id,
      fileName: job.fileName,
      totalRows: job.totalRows,
      willCreate: sheets.reduce((sum, sheet) => sum + sheet.willCreate, 0),
      errorCount: sheets.reduce((sum, sheet) => sum + sheet.errorCount, 0),
      ignoredSheets: job.ignoredSheets,
      sheets,
    };
  }

  /** Starts a previewed import; everything is validated again as it runs. */
  confirmImport(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
  ) {
    const job = this.getJobOrThrow(jobId, userId);
    if (job.organizationId !== organizationId || this.isExpired(job)) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    if (job.status !== 'PREVIEW') {
      throw new ConflictException('La importación ya fue confirmada');
    }

    // Before any await: a second confirm finds the job already taken.
    job.status = 'PARSING';
    job.startedAt = new Date();
    job.callerRole = callerRole;
    this.addEvent(job, 'INFO', 'Archivo recibido. Iniciando procesamiento', 1);

    void this.processJob(job.id);

    return {
      jobId: job.id,
      totalRows: job.totalRows,
      sheets: job.sheets.map((sheet) => ({
        sheetId: sheet.sheetId,
        status: sheet.status,
        totalRows: sheet.totalRows,
      })),
    };
  }

  /**
   * Parses the uploaded workbook, resolves its sheets in the fixed order
   * (Productos -> Clientes -> Proveedores -> Usuarios) and rejects any file
   * with no recognisable data. The returned job is not registered yet.
   *
   * The caller's role travels on the job: the usuarios sheet is rejected
   * unless the caller may create users (ADMIN or SUPER_ADMIN).
   */
  private async createParsedJob(
    file: Express.Multer.File,
    userId: string,
    organizationId: string | undefined,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    correlationId: string,
  ): Promise<MultiSheetJob> {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }

    this.validateIncomingFile(file);

    let parsedSheets: ParsedWorkbookSheet[];
    try {
      parsedSheets = await this.parseWorkbook(file.buffer);
    } catch (error) {
      recordProtectedDiagnostic(
        { boundary: 'multi-sheet-import-parser', requestId: correlationId },
        error,
      );
      throw new UnprocessableEntityException(
        PUBLIC_IMPORT_MESSAGES.PARSE_FAILED,
      );
    }
    const recognized = parsedSheets.filter(
      (sheet): sheet is ParsedWorkbookSheet & { sheetId: SheetId } =>
        !!sheet.sheetId,
    );

    if (recognized.length === 0) {
      throw new UnprocessableEntityException(
        'El archivo no contiene hojas reconocidas para importar',
      );
    }

    const totalRows = recognized.reduce(
      (sum, sheet) => sum + sheet.rows.length,
      0,
    );
    if (totalRows === 0) {
      throw new UnprocessableEntityException(
        'El archivo no contiene filas para importar',
      );
    }

    const overLimit = recognized.find(
      (sheet) => sheet.rows.length > MAX_FILE_ROWS,
    );
    if (overLimit) {
      throw new BadRequestException(
        `La hoja ${overLimit.name} supera el máximo permitido de ${MAX_FILE_ROWS} filas`,
      );
    }

    return this.createJob(
      file,
      userId,
      organizationId,
      callerRole,
      parsedSheets,
      correlationId,
    );
  }

  getImportStatus(jobId: string, userId: string) {
    const job = this.getJobOrThrow(jobId, userId);
    return this.buildStatusResponse(job);
  }

  /** Sheet-aware retry: validates and creates a corrected row with the handler for its sheet. */
  async retryImportRow(
    jobId: string,
    userId: string,
    dto: SheetAwareRetryDto,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
  ) {
    // User creation is ADMIN-gated on every other surface; a
    // lower-privileged caller must not reach it through a retry either
    // (e.g. after a demotion between the import and the retry).
    if (dto.sheetId === 'usuarios' && !this.canImportUsersSheet(callerRole)) {
      throw new ForbiddenException('Solo un administrador puede importar la hoja Usuarios');
    }

    const job = this.getJobOrThrow(jobId, userId);
    const sheet = job.sheets.find((item) => item.sheetId === dto.sheetId);
    if (!sheet) {
      throw new NotFoundException('No se encontró la hoja indicada');
    }

    const unresolved = sheet.rowErrors.find(
      (error) =>
        error.rowIndex === dto.rowIndex &&
        !(error.retried === true && error.retriedSuccess === true),
    );
    if (!unresolved) {
      throw new NotFoundException(
        'No se encontró un error pendiente para la fila indicada',
      );
    }

    const handler = job.handlers.get(dto.sheetId);
    if (!handler) {
      throw new NotFoundException(
        'No se encontró el manejador para la hoja indicada',
      );
    }

    const corrected = this.sanitizeCorrectedData(
      dto.correctedData,
      handler.editableFields,
    );
    const merged: Record<string, unknown> = {
      ...unresolved.mappedData,
      ...corrected,
    };
    // What the importer assumed stays assumed unless the retry writes it.
    if (merged.costInferred && !('costPrice' in corrected)) {
      delete merged.costPrice;
    }
    if (merged.skuGenerated && !('sku' in corrected)) {
      delete merged.sku;
    }
    const rawData: ParsedFileRow['rawData'] = {};
    for (const [field, header] of Object.entries(sheet.mapping)) {
      const value = merged[field];
      if (value !== undefined && value !== null) {
        rawData[header] = typeof value === 'number' ? value : String(value);
      }
    }

    const row: ParsedFileRow = { rowIndex: dto.rowIndex, rawData };
    const existingKeys = await this.loadExistingKeys(
      dto.sheetId,
      job.organizationId,
    );
    const ctx = this.sheetContext(
      job,
      sheet,
      existingKeys,
      await this.loadDisabledFields(dto.sheetId, job.organizationId),
    );

    const result = handler.validateRow(row, ctx);
    if (!result.ok) {
      this.applyRetryFailure(unresolved, result.error);
      this.addEvent(job, 'ERROR', result.error.message, dto.rowIndex);
      return this.buildStatusResponse(job);
    }

    // S-01: a retried row cannot exceed its sheet's quota either. The
    // handler's service re-checks inside its transaction as backstop.
    const retryLimitType = SHEET_LIMIT_TYPES[dto.sheetId];
    if (retryLimitType) {
      const retryLimit = await this.planLimits.getLimitStatus(
        retryLimitType,
        job.organizationId,
      );
      if (
        retryLimit.limit !== -1 &&
        retryLimit.current + 1 > retryLimit.limit
      ) {
        handler.releaseRow?.(result.data);
        this.applyRetryFailure(unresolved, {
          errorCode: 'PLAN_LIMIT_EXCEEDED',
          message: 'Supera el límite del plan',
          mappedData: result.data,
        });
        this.addEvent(job, 'ERROR', 'Supera el límite del plan', dto.rowIndex);
        return this.buildStatusResponse(job);
      }
    }

    try {
      const outcome = await handler.createRow(result.data, ctx);
      sheet.notices.addRow(dto.rowIndex, result.data, outcome?.category);
      job.importedCount += 1;
      sheet.imported += 1;
      job.errorCount = Math.max(0, job.errorCount - 1);
      sheet.errors = Math.max(0, sheet.errors - 1);
      unresolved.retried = true;
      unresolved.retriedSuccess = true;
      unresolved.message = 'Fila corregida e importada correctamente';
      this.addEvent(
        job,
        'SUCCESS',
        'Fila reintentada e importada',
        dto.rowIndex,
      );
      return this.buildStatusResponse(job);
    } catch (error) {
      recordProtectedDiagnostic(
        {
          boundary: 'multi-sheet-import-retry',
          jobId: job.id,
          row: dto.rowIndex,
        },
        error,
      );
      handler.releaseRow?.(result.data);
      const mapped = this.mapCreationError(error, dto.rowIndex, result.data);
      this.applyRetryFailure(unresolved, mapped);
      this.addEvent(job, 'ERROR', mapped.message, dto.rowIndex);
      return this.buildStatusResponse(job);
    }
  }

  private createJob(
    file: Express.Multer.File,
    userId: string,
    organizationId: string,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    parsedSheets: ParsedWorkbookSheet[],
    correlationId: string,
  ): MultiSheetJob {
    const sheets: SheetJobState[] = SHEET_ORDER.filter((sheetId) =>
      parsedSheets.some((sheet) => sheet.sheetId === sheetId),
    ).map((sheetId) => {
      const parsed = parsedSheets.find((sheet) => sheet.sheetId === sheetId)!;
      return {
        sheetId,
        status: 'PENDING',
        totalRows: parsed.rows.length,
        processedRows: 0,
        imported: 0,
        skipped: 0,
        errors: 0,
        notices: new SheetNotices(sheetId, parsed.headers),
        mapping: {},
        rowErrors: [],
      };
    });

    const job: MultiSheetJob = {
      id: randomUUID(),
      userId,
      organizationId,
      callerRole,
      status: 'PREVIEW',
      fileName: file.originalname,
      totalRows: sheets.reduce((sum, sheet) => sum + sheet.totalRows, 0),
      processedRows: 0,
      importedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      ignoredSheets: parsedSheets
        .filter(
          (sheet) =>
            !sheet.sheetId && normalizeHeader(sheet.name) !== 'instrucciones',
        )
        .map((sheet) => sheet.name),
      sheets,
      rowErrors: [],
      warnings: [],
      recentEvents: [],
      startedAt: new Date(),
      handlers: this.buildRegistry(),
      parsedSheets,
      correlationId,
    };

    return job;
  }

  private async processJob(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return;
    }

    try {
      job.status = 'PROCESSING';

      for (const sheetId of SHEET_ORDER) {
        const parsed = job.parsedSheets.find(
          (item) => item.sheetId === sheetId,
        );
        if (!parsed) {
          continue;
        }
        await this.processSheet(job, sheetId, parsed);
      }

      job.status = 'COMPLETED';
      job.completedAt = new Date();
      this.addEvent(job, 'INFO', 'Importacion finalizada', 1);
    } catch (error) {
      recordProtectedDiagnostic(
        { boundary: 'multi-sheet-import-job', jobId: job.id },
        error,
      );
      job.status = 'FAILED';
      job.completedAt = new Date();
      job.error = PUBLIC_IMPORT_MESSAGES.JOB_FAILED;
      this.addEvent(job, 'ERROR', PUBLIC_IMPORT_MESSAGES.JOB_FAILED, 1);
    } finally {
      // The parsed file can hold passwords; a retry works from its row error.
      job.parsedSheets = [];
    }
  }

  /**
   * Roles allowed to import the usuarios sheet. Mirrors POST /api/users
   * (@Roles(OrgRole.ADMIN), the top organization role, and SUPER_ADMIN
   * bypassing) so the import cannot become a user-creation bypass for
   * CASHIER/INVENTORY_USER callers. An unknown/missing role fails closed.
   */
  private canImportUsersSheet(
    role: OrgRole | 'SUPER_ADMIN' | undefined,
  ): boolean {
    if (role === undefined) return false;
    return role === 'SUPER_ADMIN' || hasEffectiveRole(role, OrgRole.ADMIN);
  }

  private async processSheet(
    job: MultiSheetJob,
    sheetId: SheetId,
    parsed: ParsedWorkbookSheet,
  ) {
    const sheet = job.sheets.find((item) => item.sheetId === sheetId);
    const handler = job.handlers.get(sheetId);
    if (!sheet || !handler) {
      return;
    }

    const disabledFields = await this.loadDisabledFields(
      sheetId,
      job.organizationId,
    );
    // Nothing has been added to the notices yet: only the columns change.
    sheet.notices = new SheetNotices(sheetId, parsed.headers, disabledFields);
    const detection = handler.detectColumns(parsed.headers);
    // Sheet-level gate, before any data work: a rejected sheet writes nothing
    // and its siblings keep processing.
    const rejection = this.findSheetRejection(
      job.callerRole,
      sheetId,
      detection,
    );
    if (rejection) {
      sheet.status = 'REJECTED';
      if (rejection.reason === 'role') {
        sheet.roleRejected = true;
        sheet.roleRejectedMessage = rejection.message;
        this.addEvent(
          job,
          'WARNING',
          'Hoja usuarios rechazada por permisos (requiere rol ADMIN)',
          1,
        );
      } else {
        sheet.missingRequiredFields = detection.missingRequiredFields;
        this.addEvent(
          job,
          'WARNING',
          `Hoja ${sheetId} rechazada por columnas faltantes`,
          1,
        );
      }
      return;
    }
    sheet.mapping = detection.mapping;

    const existingKeys = await this.loadExistingKeys(
      sheetId,
      job.organizationId,
    );
    // Read once, and shared by the plan gate and the rows.
    let refusals: Promise<FindRefusal> | undefined;
    const loadRefusals = () =>
      (refusals ??= this.loadCreationRefusals(job, sheetId, parsed.rows));

    const overLimit = await this.findPlanOverflow(
      sheetId,
      job.organizationId,
      async () =>
        (
          await this.dryRunSheet(
            job,
            sheetId,
            parsed.rows,
            existingKeys,
            await loadRefusals(),
            disabledFields,
          )
        ).creatable.length,
    );
    if (overLimit) {
      sheet.status = 'REJECTED';
      sheet.planLimitRejected = true;
      sheet.planLimitMessage = `Supera el límite del plan (${overLimit.current}/${overLimit.limit})`;
      this.addEvent(
        job,
        'WARNING',
        `Hoja ${sheetId} rechazada por límite de plan`,
        1,
      );
      return;
    }

    sheet.status = 'PROCESSING';
    const ctx = this.sheetContext(job, sheet, existingKeys, disabledFields);

    const findRefusal = await loadRefusals();
    await this.writeRows(job, sheet, handler, parsed.rows, ctx, findRefusal);

    sheet.status = 'COMPLETED';
    this.addEvent(job, 'INFO', `Hoja ${sheetId} procesada`, 1);

    const limitType = SHEET_LIMIT_TYPES[sheetId];
    if (limitType) {
      this.planLimits.invalidateCache(limitType, job.organizationId);
    }
  }

  /** Why a sheet cannot be imported at all, from its headers and the caller. */
  private findSheetRejection(
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    sheetId: SheetId,
    detection: SheetColumnDetectionResult,
  ): { reason: 'role' | 'columns'; message: string } | undefined {
    // A caller who cannot create users through POST /api/users cannot create
    // them through the import either.
    if (sheetId === 'usuarios' && !this.canImportUsersSheet(callerRole)) {
      return { reason: 'role', message: ROLE_REJECTED_MESSAGE };
    }

    const missing = detection.missingRequiredFields.map(
      (field) => `«${DISPLAY_HEADERS[field] ?? field}»`,
    );
    if (missing.length === 0) {
      return undefined;
    }
    return {
      reason: 'columns',
      message:
        missing.length === 1
          ? `Falta la columna obligatoria: ${missing[0]}.`
          : `Faltan las columnas obligatorias: ${missing.join(', ')}.`,
    };
  }

  /**
   * S-01: productos, clientes and usuarios sheets are rejected whole when
   * current + creatable rows would exceed the plan quota.
   *
   * The count is read fresh: the cached one is evicted first so a stale high
   * value cannot falsely reject a sheet that fits, and a stale low value
   * cannot let the gate pass into partial per-row quota errors instead of
   * rejecting the whole sheet. The plan check inside each create service is
   * the backstop for what changes in between.
   */
  private async findPlanOverflow(
    sheetId: SheetId,
    organizationId: string,
    countCreatable: () => Promise<number>,
  ) {
    const limitType = SHEET_LIMIT_TYPES[sheetId];
    if (!limitType) {
      return undefined;
    }

    this.planLimits.invalidateCache(limitType, organizationId);
    const { current, limit } = await this.planLimits.getLimitStatus(
      limitType,
      organizationId,
    );
    if (limit === -1) {
      return undefined;
    }

    const creating = await countCreatable();
    return current + creating > limit
      ? { current, limit, creating }
      : undefined;
  }

  /**
   * Runs the sheet's own validation and dedup over every row, plus the checks
   * only the database can answer, without writing. The preview and the plan
   * gate share it. It uses a throwaway handler and a copy of the existing keys,
   * so what the real run relies on stays untouched.
   */
  private async dryRunSheet(
    owner: ImportOwner,
    sheetId: SheetId,
    rows: ParsedFileRow[],
    existingKeys: Set<string>,
    findRefusal: FindRefusal,
    disabledFields?: ReadonlySet<string>,
  ): Promise<DryRun> {
    const handler = this.buildRegistry().get(sheetId)!;
    const ctx = this.rowContext(owner, new Set(existingKeys), disabledFields);
    const run: DryRun = { creatable: [], errors: [] };

    for (const row of rows) {
      const { rowIndex } = row;
      const result = this.checkRow(handler, row, ctx, findRefusal);
      if (result.ok) {
        run.creatable.push({ rowIndex, data: result.data });
      } else {
        run.errors.push({ rowIndex, ...result.error });
      }
    }

    return run;
  }

  /**
   * Every check of a row that writes nothing. A refused row is not created, so
   * it frees its codes.
   */
  private checkRow(
    handler: ImportSheetHandler,
    row: ParsedFileRow,
    ctx: SheetRowContext,
    findRefusal: FindRefusal,
  ): ValidationResult {
    const result = handler.validateRow(row, ctx);
    if (!result.ok) return result;

    const refusal = findRefusal(result.data);
    if (!refusal) return result;

    handler.releaseRow?.(result.data);
    return {
      ok: false,
      error: this.mapCreationError(refusal, row.rowIndex, result.data),
    };
  }

  /**
   * What the create services would refuse for reasons the file cannot show,
   * read once per sheet: barcodes already in the organization (the handler
   * only seeds SKUs), emails registered in any organization, and ADMIN users
   * asked for by someone who is not the primary owner.
   */
  private async loadCreationRefusals(
    owner: ImportOwner,
    sheetId: SheetId,
    rows: ParsedFileRow[],
  ): Promise<FindRefusal> {
    if (sheetId === 'productos') {
      const barcodes = new Set<string>();
      for (const row of rows) {
        const parsed = parseProductRow(
          mapRawRow(sheetId, row.rawData),
          row.rowIndex,
        );
        if (parsed.kind === 'ok' && parsed.data.barcode) {
          barcodes.add(parsed.data.barcode);
        }
      }
      if (barcodes.size === 0) return () => undefined;

      const products = await this.prisma.product.findMany({
        where: {
          organizationId: owner.organizationId,
          barcode: { in: [...barcodes] },
        },
        select: { barcode: true },
      });
      const taken = new Set(products.map((product) => product.barcode));
      return (data) =>
        taken.has(data.barcode as string)
          ? new ConflictException('Barcode already exists')
          : undefined;
    }

    if (sheetId === 'usuarios') {
      const mapped = rows.map((row) => mapRawRow(sheetId, row.rawData));
      // Not scoped by organization: a user's email is unique platform-wide.
      const users = await this.prisma.user.findMany({
        where: {
          email: { in: mapped.map((row) => normalizeText(row.email)) },
        },
        select: { email: true },
      });
      const taken = new Set(users.map((user) => user.email));
      // UsersService decides at creation; this only foretells its answer.
      const mayCreateAdmins =
        owner.callerRole === 'SUPER_ADMIN' ||
        (
          await this.prisma.organizationUser.findFirst({
            where: {
              userId: owner.userId,
              organizationId: owner.organizationId,
            },
            select: { isPrimaryOwner: true },
          })
        )?.isPrimaryOwner === true;

      return (data) => {
        if (data.role === OrgRole.ADMIN && !mayCreateAdmins) {
          return new ForbiddenException();
        }
        return taken.has(data.email as string)
          ? new ConflictException('User already exists')
          : undefined;
      };
    }

    return () => undefined;
  }

  private async previewSheet(
    job: MultiSheetJob,
    sheetId: SheetId,
  ): Promise<ImportPreviewSheetDto> {
    const parsed = job.parsedSheets.find((item) => item.sheetId === sheetId)!;
    const handler = job.handlers.get(sheetId)!;
    const detection = handler.detectColumns(parsed.headers);
    const disabledFields = await this.loadDisabledFields(
      sheetId,
      job.organizationId,
    );
    // Its own collector: the job's one is filled by what really happens.
    const notices = new SheetNotices(sheetId, parsed.headers, disabledFields);
    const sheet = {
      sheetId,
      totalRows: parsed.rows.length,
      missingRequiredFields: detection.missingRequiredFields,
      columns: describeColumns(sheetId, parsed.headers).map(
        ({ header, field }) => ({
          header,
          field: field && disabledFields?.has(field) ? null : field,
        }),
      ),
    };
    const rejected = (rejectionMessage: string) => ({
      ...sheet,
      willCreate: 0,
      errorCount: 0,
      rejected: true,
      rejectionMessage,
      notices: notices.toNotices(),
      errors: [],
      sample: [],
    });

    const rejection = this.findSheetRejection(
      job.callerRole,
      sheetId,
      detection,
    );
    if (rejection) {
      return rejected(rejection.message);
    }

    const existingKeys = await this.loadExistingKeys(
      sheetId,
      job.organizationId,
    );
    const run = await this.dryRunSheet(
      job,
      sheetId,
      parsed.rows,
      existingKeys,
      await this.loadCreationRefusals(job, sheetId, parsed.rows),
      disabledFields,
    );
    const overLimit = await this.findPlanOverflow(
      sheetId,
      job.organizationId,
      () => Promise.resolve(run.creatable.length),
    );
    if (overLimit) {
      return rejected(
        `Supera el límite del plan: la cuenta tiene ${overLimit.current} de ${overLimit.limit} y esta hoja crearía ${overLimit.creating} más.`,
      );
    }

    const ctx: SheetRowContext = {
      ...this.rowContext(job, existingKeys),
      onCategoryChange: (change, name) => notices.addCategory(change, name),
    };
    const planned = await handler.planCreation?.(
      run.creatable.map(({ data }) => data),
      ctx,
    );
    run.creatable.forEach(({ rowIndex, data }, index) =>
      notices.addRow(rowIndex, data, planned?.[index]?.category),
    );

    return {
      ...sheet,
      willCreate: run.creatable.length,
      errorCount: run.errors.length,
      rejected: false,
      notices: notices.toNotices(),
      errors: run.errors
        .slice(0, MAX_PREVIEW_ERRORS)
        .map(({ rowIndex, errorCode, message, field }) => ({
          row: rowIndex,
          code: errorCode,
          message,
          ...(field ? { field } : {}),
        })),
      sample: run.creatable
        .slice(0, PREVIEW_SAMPLE_ROWS)
        .map(({ rowIndex, data }, index) => ({
          row: rowIndex,
          values: this.sampleValues(handler, {
            ...data,
            ...(planned?.[index]?.category
              ? { category: planned[index].category.name }
              : {}),
          }),
        })),
    };
  }

  /** The fields of a row as they will be saved, never its password. */
  private sampleValues(
    handler: ImportSheetHandler,
    data: Record<string, unknown>,
  ): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of handler.editableFields) {
      const value = data[field];
      if (field === 'password' || value === undefined || value === '') {
        continue;
      }
      values[field] =
        typeof value === 'boolean' ? (value ? 'Sí' : 'No') : String(value);
    }
    return values;
  }

  /**
   * The plate follows the vehicles module, as POST /customers does. Read once
   * per sheet, never per row.
   */
  private async loadDisabledFields(
    sheetId: SheetId,
    organizationId: string,
  ): Promise<ReadonlySet<string> | undefined> {
    return sheetId === 'clientes' &&
      !(await this.modules.isEnabled(organizationId, 'vehicles'))
      ? VEHICLE_FIELDS
      : undefined;
  }

  private rowContext(
    owner: ImportOwner,
    existingKeys: Set<string>,
    disabledFields?: ReadonlySet<string>,
  ): SheetRowContext {
    return {
      organizationId: owner.organizationId,
      userId: owner.userId,
      actorRole: owner.callerRole,
      prisma: this.prisma,
      planLimits: this.planLimits,
      existingKeys,
      disabledFields,
    };
  }

  /** The context of a real run, which also collects what it changes. */
  private sheetContext(
    job: MultiSheetJob,
    sheet: SheetJobState,
    existingKeys: Set<string>,
    disabledFields?: ReadonlySet<string>,
  ): SheetRowContext {
    return {
      ...this.rowContext(job, existingKeys, disabledFields),
      onCategoryChange: (change, name) =>
        sheet.notices.addCategory(change, name),
    };
  }

  /**
   * Creates the rows of a sheet, in batches where its handler can. Either way
   * each row ends up counted and reported as if created one by one, in order.
   */
  private async writeRows(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    rows: ParsedFileRow[],
    ctx: SheetRowContext,
    findRefusal: FindRefusal,
  ) {
    let batch: CheckedRow[] = [];
    let creatable = 0;

    for (const [index, row] of rows.entries()) {
      const result = this.checkRow(handler, row, ctx, findRefusal);
      if (!handler.createBatch) {
        await this.createOne(job, sheet, handler, { row, result }, ctx);
        continue;
      }

      batch.push({ row, result });
      if (result.ok) creatable += 1;
      if (creatable === BATCH_SIZE || index === rows.length - 1) {
        await this.writeBatch(job, sheet, handler, batch, ctx, findRefusal);
        batch = [];
        creatable = 0;
      }
    }
  }

  private async writeBatch(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    batch: CheckedRow[],
    ctx: SheetRowContext,
    findRefusal: FindRefusal,
  ) {
    const creatable = batch.flatMap(({ result }) =>
      result.ok ? [result.data] : [],
    );
    let outcomes: RowOutcome[] = [];
    try {
      if (creatable.length > 0) {
        outcomes = await handler.createBatch!(creatable, ctx);
      }
    } catch (error) {
      recordProtectedDiagnostic(
        {
          boundary: 'multi-sheet-import-batch',
          jobId: job.id,
          row: batch[0].row.rowIndex,
        },
        error,
      );
      // Nothing was stored: the rows go one by one, each with its own error.
      // Where a row frees its codes when it fails, the rows are checked again,
      // after releasing them all, so a later row can take them.
      creatable.forEach((data) => handler.releaseRow?.(data));
      for (const checked of batch) {
        const { row } = checked;
        const result = handler.releaseRow
          ? this.checkRow(handler, row, ctx, findRefusal)
          : checked.result;
        await this.createOne(job, sheet, handler, { row, result }, ctx);
      }
      return;
    }

    let next = 0;
    for (const { row, result } of batch) {
      this.countProcessed(job, sheet);
      if (result.ok) {
        this.addImportedRow(job, sheet, row, result.data, outcomes[next++]);
      } else {
        this.addRowError(job, sheet, handler, row, result.error, ctx);
      }
    }
  }

  private async createOne(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    { row, result }: CheckedRow,
    ctx: SheetRowContext,
  ) {
    this.countProcessed(job, sheet);
    if (!result.ok) {
      this.addRowError(job, sheet, handler, row, result.error, ctx);
      return;
    }

    try {
      const outcome = await handler.createRow(result.data, ctx);
      this.addImportedRow(job, sheet, row, result.data, outcome);
    } catch (error) {
      recordProtectedDiagnostic(
        {
          boundary: 'multi-sheet-import-row',
          jobId: job.id,
          row: row.rowIndex,
        },
        error,
      );
      handler.releaseRow?.(result.data);
      const mapped = this.mapCreationError(error, row.rowIndex, result.data);
      this.addRowError(job, sheet, handler, row, mapped, ctx);
    }
  }

  private countProcessed(job: MultiSheetJob, sheet: SheetJobState) {
    sheet.processedRows += 1;
    job.processedRows += 1;
  }

  private addImportedRow(
    job: MultiSheetJob,
    sheet: SheetJobState,
    { rowIndex }: ParsedFileRow,
    data: Record<string, unknown>,
    outcome: RowOutcome | void,
  ) {
    sheet.notices.addRow(rowIndex, data, outcome?.category);
    job.importedCount += 1;
    sheet.imported += 1;
    this.addEvent(job, 'SUCCESS', `Fila ${rowIndex} importada`, rowIndex);
  }

  private addRowError(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    row: ParsedFileRow,
    error: RowError,
    { disabledFields }: SheetRowContext,
  ) {
    sheet.errors += 1;
    job.errorCount += 1;
    const importRowError: ImportRowError = {
      rowIndex: row.rowIndex,
      sheetId: sheet.sheetId,
      errorCode: error.errorCode,
      message: error.message,
      field: error.field,
      mappedData: error.mappedData,
      editableFields: handler.editableFields.filter(
        (field) => !disabledFields?.has(field),
      ),
      retried: false,
    };
    sheet.rowErrors.push(importRowError);
    job.rowErrors.push(importRowError);
    this.addEvent(job, 'ERROR', error.message, row.rowIndex);
  }

  private applyRetryFailure(unresolved: ImportRowError, error: RowError) {
    unresolved.retried = true;
    unresolved.retriedSuccess = false;
    unresolved.errorCode = error.errorCode;
    unresolved.message = error.message;
    unresolved.field = error.field;
    unresolved.mappedData = error.mappedData;
  }

  private mapCreationError(
    error: unknown,
    rowIndex: number,
    mappedData: Record<string, unknown>,
  ): RowError {
    const responseMessage = (() => {
      const getResponse = (error as { getResponse?: unknown }).getResponse;
      if (typeof getResponse !== 'function') return '';
      const response = (error as { getResponse: () => unknown }).getResponse();
      const message =
        response && typeof response === 'object' && 'message' in response
          ? (response as { message?: unknown }).message
          : undefined;
      return typeof message === 'string' ? message : '';
    })();
    const messageText =
      `${responseMessage} ${String(error instanceof Error ? error.message : '')}`.toLowerCase();
    if (messageText.includes('plan limit')) {
      return {
        errorCode: 'PLAN_LIMIT_EXCEEDED',
        message: 'Supera el límite del plan',
        mappedData,
      };
    }
    // UsersService reserves ADMIN accounts for the primary owner.
    if (
      error instanceof ForbiddenException &&
      mappedData.role === OrgRole.ADMIN
    ) {
      return {
        errorCode: 'FORBIDDEN_ROLE',
        message: 'Solo el propietario puede crear administradores',
        field: 'role',
        mappedData,
      };
    }
    if (error instanceof ConflictException) {
      const message = String(error.message ?? '').toLowerCase();
      if (message.includes('sku')) {
        return {
          errorCode: 'DUPLICATE_SKU',
          message: 'SKU ya existe en la base de datos',
          field: 'sku',
          mappedData,
        };
      }
      if (message.includes('barcode')) {
        return {
          errorCode: 'DUPLICATE_BARCODE',
          message: 'Código de barras ya existe en la base de datos',
          field: 'barcode',
          mappedData,
        };
      }
      if (message.includes('document')) {
        return {
          errorCode: 'DUPLICATE_DOCUMENT',
          message: 'Ya existe un registro con ese número de documento',
          field: 'documentNumber',
          mappedData,
        };
      }
      // `UsersService` words an email of another organization this way.
      if (message.includes('email') || message === 'user already exists') {
        return {
          errorCode: 'DUPLICATE_EMAIL',
          message: 'Ya existe un usuario con ese correo',
          field: 'email',
          mappedData,
        };
      }
    }

    return {
      errorCode: 'IMPORT_ROW_FAILED',
      message: PUBLIC_IMPORT_MESSAGES.ROW_FAILED,
      mappedData,
    };
  }

  private sanitizeCorrectedData(
    data: Record<string, unknown>,
    editableFields: string[],
  ): Record<string, unknown> {
    const allowed = new Set(editableFields);
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (allowed.has(key)) {
        output[key] = value;
      }
    }
    return output;
  }

  private buildRegistry(): SheetRegistry {
    return new SheetRegistry([
      new ProductHandler(this.productsService),
      new CustomerHandler(this.customersService),
      new SupplierHandler(this.suppliersService),
      new UserHandler(this.usersService),
    ]);
  }

  private buildStatusResponse(job: MultiSheetJob) {
    // Polled while the job runs: the counters, and each row error only once.
    const running = job.status === 'PARSING' || job.status === 'PROCESSING';

    return {
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
      processedRows: job.processedRows,
      importedCount: job.importedCount,
      skippedCount: job.skippedCount,
      errorCount: job.errorCount,
      warningCount: job.sheets.reduce(
        (sum, sheet) => sum + sheet.notices.assumedRows,
        0,
      ),
      ignoredSheets: job.ignoredSheets,
      sheets: job.sheets.map((sheet) => ({
        sheetId: sheet.sheetId,
        status: sheet.status,
        totalRows: sheet.totalRows,
        processedRows: sheet.processedRows,
        imported: sheet.imported,
        skipped: sheet.skipped,
        errors: sheet.errors,
        warnings: sheet.notices.assumedRows,
        notices: sheet.notices.toNotices(),
        missingRequiredFields: sheet.missingRequiredFields,
        planLimitRejected: sheet.planLimitRejected,
        planLimitMessage: sheet.planLimitMessage,
        roleRejected: sheet.roleRejected,
        roleRejectedMessage: sheet.roleRejectedMessage,
      })),
      errors: running
        ? []
        : job.rowErrors.map((error) => this.toPublicRowError(job, error)),
      warnings: job.warnings.map((warning) => ({
        row: warning.rowIndex,
        code: warning.warningCode,
        message: warning.message,
        correlationId: job.correlationId,
      })),
      recentEvents: job.recentEvents.map((event) => ({
        type: event.type,
        row: event.rowIndex,
        code: event.type === 'ERROR' ? 'IMPORT_ROW_FAILED' : event.type,
        message:
          event.type === 'ERROR'
            ? event.message
            : event.type === 'SUCCESS'
              ? 'Import row processed'
              : event.type === 'WARNING'
                ? 'Import warning'
                : event.message === 'Importacion finalizada'
                  ? 'Import completed'
                  : 'Import processing started',
        correlationId: job.correlationId,
      })),
      correlationId: job.correlationId,
      progress:
        job.totalRows > 0
          ? Math.min(100, Math.round((job.processedRows / job.totalRows) * 100))
          : 0,
    };
  }

  private toPublicRowError(job: MultiSheetJob, error: ImportRowError) {
    return {
      row: error.rowIndex,
      sheetId: error.sheetId,
      code: error.errorCode,
      message: error.message,
      ...(error.field ? { field: error.field } : {}),
      correlationId: job.correlationId,
      editableFields: error.editableFields,
      retried: error.retried,
      ...(error.retriedSuccess !== undefined
        ? { retriedSuccess: error.retriedSuccess }
        : {}),
    };
  }

  private getJobOrThrow(jobId: string, userId: string) {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    if (job.userId !== userId) {
      // Same response as a nonexistent job: a foreign id must not confirm
      // existence (url-identifier-policy §5).
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    return job;
  }

  private cleanupExpiredJobs() {
    for (const [jobId, job] of this.jobs.entries()) {
      if (this.isExpired(job)) {
        this.jobs.delete(jobId);
      }
    }
  }

  private isExpired(job: MultiSheetJob): boolean {
    const referenceTime = job.completedAt?.getTime() ?? job.startedAt.getTime();
    return Date.now() - referenceTime > JOB_TTL_MS;
  }

  private async loadExistingKeys(
    sheetId: SheetId,
    organizationId: string,
  ): Promise<Set<string>> {
    let keys: string[] = [];

    switch (sheetId) {
      case 'productos': {
        const products = await this.prisma.product.findMany({
          where: { organizationId },
          select: { sku: true },
        });
        keys = products
          .map((product) => normalizeLookupKey(product.sku))
          .filter(Boolean);
        break;
      }
      case 'clientes': {
        const customers = await this.prisma.customer.findMany({
          where: { organizationId },
          select: { documentNumber: true },
        });
        keys = customers
          .map((customer) => normalizeLookupKey(customer.documentNumber))
          .filter(Boolean);
        break;
      }
      case 'proveedores': {
        const suppliers = await this.prisma.supplier.findMany({
          where: { organizationId },
          select: { documentNumber: true },
        });
        keys = suppliers
          .map((supplier) => normalizeLookupKey(supplier.documentNumber))
          .filter(Boolean);
        break;
      }
      case 'usuarios': {
        const memberships = await this.prisma.organizationUser.findMany({
          where: { organizationId },
          select: { user: { select: { email: true } } },
        });
        keys = memberships
          .map((membership) => normalizeLookupKey(membership.user.email))
          .filter(Boolean);
        break;
      }
    }

    return new Set(keys);
  }

  private validateIncomingFile(file: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new BadRequestException('Archivo no recibido o inválido');
    }

    const lowerName = file.originalname.toLowerCase();
    if (!lowerName.endsWith('.xlsx')) {
      throw new BadRequestException(
        'Formato no soportado. Usa un archivo .xlsx',
      );
    }
  }

  private async parseWorkbook(buffer: Buffer): Promise<ParsedWorkbookSheet[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);

    if (workbook.worksheets.length === 0) {
      throw new UnprocessableEntityException(
        'El archivo Excel no contiene hojas',
      );
    }

    const sheets: ParsedWorkbookSheet[] = [];

    for (const worksheet of workbook.worksheets) {
      const sheetId = this.resolveSheetId(worksheet.name);
      // Blank sheets (Excel's own `Hoja2`) are not part of the import.
      const parsed = isBlankWorksheet(worksheet)
        ? null
        : readWorksheet(
            worksheet,
            sheetId === 'usuarios' ? nameUserColumn : undefined,
          );
      if (!parsed) {
        continue;
      }

      sheets.push({
        name: worksheet.name,
        sheetId,
        ...parsed,
      });
    }

    if (sheets.length === 0) {
      throw new UnprocessableEntityException(
        'No se detectaron columnas en el archivo',
      );
    }

    return sheets;
  }

  private resolveSheetId(name: string): SheetId | undefined {
    const normalized = normalizeHeader(name);
    return SHEET_ORDER.find((sheetId) => sheetId === normalized);
  }

  private addEvent(
    job: MultiSheetJob,
    type: ImportEventType,
    message: string,
    rowIndex: number,
  ) {
    job.recentEvents.push({
      type,
      message,
      rowIndex,
      timestamp: new Date(),
    });
    if (job.recentEvents.length > MAX_RECENT_EVENTS) {
      job.recentEvents.shift();
    }
  }
}
