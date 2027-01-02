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
import {
  drain,
  ProductImagesService,
} from '../products/product-images.service';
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
import { editableCells, rowEvidence, type KeyOwner } from './helpers/evidence';
import { SheetNotices } from './engine/import-notices';
import type {
  ConfirmImportProductsDto,
  ImportPreviewDto,
  ImportPreviewSheetDto,
} from './dto/import.dto';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  loadProductCatalog,
  loadWritableSites,
  type ImportSite,
  type ProductCatalog,
} from './engine/product-catalog';
import {
  describeRefusal,
  isCertainRollback,
  planUpdate,
  summarizeExisting,
  type ExistingRow,
  type PlannedUpdate,
  type Refused,
} from './engine/product-update';
import {
  ProductChangeRejected,
  type ProductBatchChange,
  type ProductBatchStock,
} from '../products/products.service';
import { SheetRegistry } from './engine/sheet-registry';
import { ProductHandler } from './engine/handlers/product.handler';
import { CustomerHandler } from './engine/handlers/customer.handler';
import { SupplierHandler } from './engine/handlers/supplier.handler';
import { UserHandler } from './engine/handlers/user.handler';
import { PUBLIC_IMPORT_MESSAGES } from '../common/errors/public-error.model';
import { recordProtectedDiagnostic } from '../common/errors/protected-diagnostics';
import type {
  ImportRowError,
  ImportSheetHandler,
  MatchedRow,
  ParsedFileRow,
  RowError,
  RowOutcome,
  SheetId,
  SheetRowContext,
  SheetStatus,
  ValidationResult,
} from './engine/import-sheet-handler.interface';
import { toPublicImageUrl } from '../cloudinary/image-source';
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
  errors: Array<
    RowError & { rowIndex: number; cells: Record<string, unknown> }
  >;
  /** Rows whose product already exists. */
  existing: Array<{
    rowIndex: number;
    match: ExistingRow;
    cells: Record<string, unknown>;
  }>;
}

/** What the create services would refuse, told from one read of the database. */
type FindRefusal = (data: Record<string, unknown>) => Error | undefined;

/** What became of a row whose product exists. */
type ExistingOutcome = 'skipped' | 'updated' | 'unchanged' | RowError;

/** A row to create, or already refused, by the checks before writing. */
interface CheckedNewRow {
  row: ParsedFileRow;
  result: Exclude<ValidationResult, MatchedRow>;
}

/** A row of an existing product: its update, or already how it ended. */
interface CheckedExistingRow {
  row: ParsedFileRow;
  result: MatchedRow;
  update?: PlannedUpdate;
  outcome?: ExistingOutcome;
}

type CheckedRow = CheckedNewRow | CheckedExistingRow;

const isExisting = (checked: CheckedRow): checked is CheckedExistingRow =>
  checked.result.ok && !!checked.result.match;

/** A photo a written row asks for. */
interface RowPhoto {
  productId: string;
  url: string;
  row: number;
}

/** The photo phase of a job: it runs after the rows, and on each retry. */
interface JobPhotos {
  running: boolean;
  total: number;
  saved: number;
  skipped: number;
  queue: RowPhoto[];
  failures: Array<{ photo: RowPhoto; message: string }>;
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
  updated: number;
  unchanged: number;
  errors: number;
  notices: SheetNotices;
  missingRequiredFields?: string[];
  planLimitRejected?: boolean;
  planLimitMessage?: string;
  roleRejected?: boolean;
  roleRejectedMessage?: string;
  /** Why it was refused, when the missing columns do not say it. */
  rejectionMessage?: string;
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
  updatedCount: number;
  unchangedCount: number;
  errorCount: number;
  /** What the person chose for products that exist; skip until confirmed. */
  productChoice: Required<
    Pick<ConfirmImportProductsDto, 'existing' | 'stock' | 'images'>
  > &
    Pick<ConfirmImportProductsDto, 'locationId'>;
  actor?: RequestUser;
  /** Of rows written, not yet handed to the photo phase. */
  pendingPhotos: RowPhoto[];
  photos?: JobPhotos;
  /** Sites the person can choose from, known once a row matches. */
  sites?: ImportSite[];
  /** The products the run found, for its retries. */
  foundByRun?: ReadonlySet<string>;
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
const MAX_PHOTO_ERRORS = 100;
const PHOTOS_AT_ONCE = 5;
/** Before the one retry of a photo Cloudinary refused for going too fast. */
const RATE_LIMIT_WAIT_MS = 30_000;
const PREVIEW_SAMPLE_ROWS = 5;
/** What a clientes sheet leaves out when the vehicles module is off. */
const VEHICLE_FIELDS: ReadonlySet<string> = new Set(['placaMoto']);
/** A write whose answer was lost: applying it again could apply it twice. */
const UNCONFIRMED: Refused = {
  errorCode: 'UNCONFIRMED',
  message:
    'No se pudo confirmar si la fila se guardó. Revisa el producto antes de volver a importarla.',
};
const JOB_NOT_FOUND_MESSAGE = 'No se encontró la importación solicitada';
const ROLE_REJECTED_MESSAGE =
  'Solo un administrador puede importar la hoja Usuarios';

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
  /** The row errors whose retry is running. */
  private readonly retrying = new WeakSet<ImportRowError>();
  private readonly cleanupInterval: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly planLimits: PlanLimitService,
    private readonly productsService: ProductsService,
    private readonly customersService: CustomersService,
    private readonly suppliersService: SuppliersService,
    private readonly usersService: UsersService,
    private readonly modules: BusinessModulesService,
    private readonly productImages: ProductImagesService,
  ) {
    this.cleanupInterval = setInterval(
      () => this.cleanupExpiredJobs(),
      5 * 60 * 1000,
    );
    this.cleanupInterval.unref?.();
  }

  onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.cleanupInterval);
    // No photo starts from here on; those in flight finish by themselves.
    for (const job of this.jobs.values()) job.photos?.queue.splice(0);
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
      existingCount: sheets.reduce(
        (sum, sheet) => sum + (sheet.existing?.matched ?? 0),
        0,
      ),
      ignoredSheets: job.ignoredSheets,
      sheets,
    };
  }

  /** Starts a previewed import; everything is validated again as it runs. */
  async confirmImport(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
    choice?: { products: ConfirmImportProductsDto; actor: RequestUser },
  ) {
    const job = this.getJobOrThrow(jobId, userId, organizationId);
    if (this.isExpired(job)) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    this.assertUnconfirmed(job);
    // Refused before the job is taken: the preview stays usable.
    if (choice) {
      const resolved = await this.resolveProductChoice(job, choice.products);
      // While the sites were read, a new preview may have replaced the job, or
      // another confirm taken it.
      if (this.jobs.get(jobId) !== job) {
        throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
      }
      this.assertUnconfirmed(job);
      job.productChoice = resolved.productChoice;
      job.sites = resolved.sites ?? job.sites;
      job.actor = choice.actor;
    }

    // No await up to here: a second confirm finds the job already taken.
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

  private assertUnconfirmed(job: MultiSheetJob) {
    if (job.status !== 'PREVIEW') {
      throw new ConflictException('La importación ya fue confirmada');
    }
  }

  /**
   * Only the literal choices change anything: whatever else arrives leaves
   * the products, or their stock, as they are. The site is read now, not
   * taken from the preview.
   */
  private async resolveProductChoice(
    job: MultiSheetJob,
    { existing, stock, locationId, images }: ConfirmImportProductsDto,
  ): Promise<{
    productChoice: MultiSheetJob['productChoice'];
    sites?: ImportSite[];
  }> {
    if (existing !== 'update') {
      return {
        productChoice: { existing: 'skip', stock: 'keep', images: 'missing' },
      };
    }
    const photos = images === 'replace' ? images : 'missing';
    if (stock !== 'add' && stock !== 'replace') {
      return { productChoice: { existing, stock: 'keep', images: photos } };
    }

    const sites = await loadWritableSites(this.prisma, job.organizationId);
    const only = sites.length === 1 ? sites[0].id : undefined;
    const site = sites.find(({ id }) => id === (locationId ?? only));
    if (!site) {
      throw new BadRequestException(
        locationId
          ? 'La sede seleccionada no es válida para aplicar el stock'
          : 'Elige la sede donde se aplica el stock del archivo',
      );
    }
    return {
      productChoice: { existing, stock, locationId: site.id, images: photos },
      sites,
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

  getImportStatus(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
  ) {
    const job = this.getJobOrThrow(jobId, userId, organizationId);
    return this.buildStatusResponse(job);
  }

  /** Sheet-aware retry: validates and creates a corrected row with the handler for its sheet. */
  async retryImportRow(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
    dto: SheetAwareRetryDto,
    callerRole: OrgRole | 'SUPER_ADMIN' | undefined,
  ) {
    // User creation is ADMIN-gated on every other surface; a
    // lower-privileged caller must not reach it through a retry either
    // (e.g. after a demotion between the import and the retry).
    if (dto.sheetId === 'usuarios' && !this.canImportUsersSheet(callerRole)) {
      throw new ForbiddenException(
        'Solo un administrador puede importar la hoja Usuarios',
      );
    }

    const job = this.getJobOrThrow(jobId, userId, organizationId);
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
    if (unresolved.errorCode === UNCONFIRMED.errorCode) {
      throw new ConflictException(UNCONFIRMED.message);
    }
    // Before any await: the same request again must not apply the row twice.
    if (this.retrying.has(unresolved)) {
      throw new ConflictException('La fila ya se está reintentando');
    }
    this.retrying.add(unresolved);
    try {
      await this.retryRow(job, sheet, unresolved, dto);
    } finally {
      this.retrying.delete(unresolved);
    }
    // While the rows run, their end hands the photos over.
    if (job.status === 'COMPLETED' || job.status === 'FAILED') {
      this.startPhotos(job);
    }
    return this.buildStatusResponse(job);
  }

  /** Runs the photos that failed again. */
  retryImages(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
  ) {
    const job = this.getJobOrThrow(jobId, userId, organizationId);
    const { photos } = job;
    if (photos?.running) {
      throw new ConflictException('Las fotos ya se están cargando');
    }
    if (photos?.failures.length) {
      photos.queue.push(...photos.failures.splice(0).map((item) => item.photo));
      this.runPhotos(job, photos);
    }
    return this.buildStatusResponse(job);
  }

  private startPhotos(job: MultiSheetJob) {
    const pending = job.pendingPhotos.splice(0);
    if (pending.length === 0 || this.stopped) return;
    const photos = (job.photos ??= {
      running: false,
      total: 0,
      saved: 0,
      skipped: 0,
      queue: [],
      failures: [],
    });
    photos.total += pending.length;
    photos.queue.push(...pending);
    if (!photos.running) this.runPhotos(job, photos);
  }

  /** Empties the queue, what is added meanwhile included. */
  private runPhotos(job: MultiSheetJob, photos: JobPhotos) {
    photos.running = true;
    void (async () => {
      while (photos.queue.length > 0) {
        await drain(photos.queue, PHOTOS_AT_ONCE, (photo) =>
          this.savePhoto(job, photos, photo),
        );
      }
      photos.running = false;
      // The job is kept from the end of its work.
      job.completedAt = new Date();
    })();
  }

  private async savePhoto(
    job: MultiSheetJob,
    photos: JobPhotos,
    photo: RowPhoto,
  ) {
    const save = () =>
      this.productImages.save(
        { productId: photo.productId, source: photo.url },
        job.productChoice.images === 'replace',
        { userId: job.userId, organizationId: job.organizationId },
      );
    let result = await save();
    if (result.rateLimited) {
      await new Promise((resolve) =>
        setTimeout(resolve, RATE_LIMIT_WAIT_MS).unref(),
      );
      if (!this.stopped) result = await save();
    }
    if (result.status === 'saved') photos.saved += 1;
    else if (result.status === 'skipped') photos.skipped += 1;
    else photos.failures.push({ photo, message: result.message! });
  }

  private async retryRow(
    job: MultiSheetJob,
    sheet: SheetJobState,
    unresolved: ImportRowError,
    dto: SheetAwareRetryDto,
  ): Promise<void> {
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
    unresolved.cells = { ...unresolved.cells, ...corrected };
    // The screen corrects one field at a time: the earlier ones stay written.
    unresolved.corrected = { ...unresolved.corrected, ...corrected };
    const merged: Record<string, unknown> = {
      ...unresolved.mappedData,
      ...unresolved.corrected,
    };
    // A corrected field may have no column in the file (a price list).
    const headers = {
      ...Object.fromEntries(
        Object.keys(unresolved.corrected).map((field) => [
          field,
          DISPLAY_HEADERS[field],
        ]),
      ),
      ...sheet.mapping,
    };
    const rawData: ParsedFileRow['rawData'] = {};
    for (const [field, header] of Object.entries(headers)) {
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
    const ctx: SheetRowContext = {
      ...this.sheetContext(
        job,
        sheet,
        existingKeys,
        await this.loadDisabledFields(dto.sheetId, job.organizationId),
      ),
      ...(dto.sheetId === 'productos'
        ? {
            catalog: await loadProductCatalog(this.prisma, job.organizationId),
            foundByRun: job.foundByRun,
          }
        : {}),
    };

    const result = handler.validateRow(row, ctx);
    if (!result.ok) {
      this.applyRetryFailure(unresolved, result.error);
      this.addEvent(job, 'ERROR', result.error.message, dto.rowIndex);
      return;
    }
    if (result.match) {
      await this.retryExisting(job, sheet, unresolved, { row, result }, ctx);
      return;
    }
    // Its product lost the row's codes since: only codes written now by the
    // person can make this row create a product.
    if (
      unresolved.existing &&
      !normalizeText(corrected.sku) &&
      !normalizeText(corrected.barcode)
    ) {
      handler.releaseRow?.(result.data);
      this.applyRetryFailure(unresolved, {
        errorCode: 'MATCH_CONFLICT',
        field: 'sku',
        message:
          'El producto de esta fila ya no tiene ese código y no se crea otro. Escribe su SKU actual.',
        mappedData: merged,
      });
      this.addEvent(job, 'ERROR', unresolved.message, dto.rowIndex);
      return;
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
          mappedData: result.source ?? result.data,
        });
        this.addEvent(job, 'ERROR', 'Supera el límite del plan', dto.rowIndex);
        return;
      }
    }

    try {
      const outcome = await handler.createRow(result.data, ctx);
      sheet.notices.addRow(dto.rowIndex, result.data, outcome?.category);
      this.collectPhoto(job, dto.rowIndex, outcome?.photo);
      job.importedCount += 1;
      sheet.imported += 1;
      this.resolveError(
        job,
        sheet,
        unresolved,
        'Fila corregida e importada correctamente',
      );
      this.addEvent(
        job,
        'SUCCESS',
        'Fila reintentada e importada',
        dto.rowIndex,
      );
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
      const mapped = this.mapCreationError(
        error,
        dto.rowIndex,
        result.source ?? result.data,
      );
      this.applyRetryFailure(unresolved, mapped);
      this.addEvent(job, 'ERROR', mapped.message, dto.rowIndex);
    }
  }

  private resolveError(
    job: MultiSheetJob,
    sheet: SheetJobState,
    unresolved: ImportRowError,
    message: string,
  ) {
    job.errorCount = Math.max(0, job.errorCount - 1);
    sheet.errors = Math.max(0, sheet.errors - 1);
    unresolved.retried = true;
    unresolved.retriedSuccess = true;
    unresolved.message = message;
  }

  /** A corrected row whose product exists goes by the job's choice. */
  private async retryExisting(
    job: MultiSheetJob,
    sheet: SheetJobState,
    unresolved: ImportRowError,
    checked: CheckedExistingRow,
    ctx: SheetRowContext,
  ) {
    const planned = this.planExisting(job, checked);
    await this.applyUpdates(job, [planned], ctx);
    const { outcome } = planned;
    if (typeof outcome === 'object') {
      this.applyRetryFailure(unresolved, outcome);
      if (outcome.errorCode === UNCONFIRMED.errorCode) {
        unresolved.editableFields = [];
      }
      this.addEvent(job, 'ERROR', outcome.message, checked.row.rowIndex);
      return;
    }
    this.resolveError(
      job,
      sheet,
      unresolved,
      outcome === 'skipped'
        ? 'El producto ya existe: se dejó como está'
        : 'Fila corregida y aplicada correctamente',
    );
    this.countExisting(job, sheet, planned);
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
        updated: 0,
        unchanged: 0,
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
      updatedCount: 0,
      unchangedCount: 0,
      errorCount: 0,
      productChoice: { existing: 'skip', stock: 'keep', images: 'missing' },
      pendingPhotos: [],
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
    // No await since the status ended: a poll sees both or neither.
    this.startPhotos(job);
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
    // Sheet-level gate, before any write: a rejected sheet writes nothing
    // and its siblings keep processing.
    const { rejection, catalog } = await this.openSheet(
      job,
      sheetId,
      detection,
      parsed.rows,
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
        if (rejection.unmatched) sheet.rejectionMessage = rejection.message;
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
    if (catalog) job.foundByRun = catalog.ids;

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
        this.dryRunSheet(
          job,
          sheetId,
          parsed.rows,
          existingKeys,
          await loadRefusals(),
          disabledFields,
          catalog,
        ),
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
    const ctx = {
      ...this.sheetContext(job, sheet, existingKeys, disabledFields),
      catalog,
    };

    const findRefusal = await loadRefusals();
    await this.writeRows(job, sheet, handler, parsed.rows, ctx, findRefusal);

    sheet.status = 'COMPLETED';
    this.addEvent(job, 'INFO', `Hoja ${sheetId} procesada`, 1);

    const limitType = SHEET_LIMIT_TYPES[sheetId];
    if (limitType) {
      this.planLimits.invalidateCache(limitType, job.organizationId);
    }
  }

  /**
   * Whether a sheet can be imported, and the products its rows are matched
   * against. A price list lacks columns and is accepted when a row matches.
   */
  private async openSheet(
    owner: ImportOwner,
    sheetId: SheetId,
    detection: SheetColumnDetectionResult,
    rows: ParsedFileRow[],
  ): Promise<{
    rejection?: {
      reason: 'role' | 'columns';
      message: string;
      unmatched?: boolean;
    };
    catalog?: ProductCatalog;
  }> {
    const rejection = this.findSheetRejection(
      owner.callerRole,
      sheetId,
      detection,
    );
    const { sku, barcode } = detection.mapping;
    if (sheetId !== 'productos' || (rejection && !sku && !barcode)) {
      return { rejection };
    }

    const catalog = await loadProductCatalog(this.prisma, owner.organizationId);
    let matched = false;
    let coded = false;
    // A code that points at two products is not an unknown one.
    let known = false;
    for (const row of rows) {
      const cells = mapRawRow(sheetId, row.rawData);
      const writtenSku = normalizeText(cells.sku);
      if (writtenSku) catalog.reserveSku(writtenSku);
      if (rejection && !matched) {
        const barcode = normalizeText(cells.barcode).replace(/^'/, '');
        const found = catalog.match(writtenSku, barcode);
        coded ||= !!(writtenSku || barcode);
        known ||= !!found;
        matched = !!found && 'product' in found;
      }
    }
    if (matched || !rejection) return { catalog };
    return {
      rejection:
        coded && !known
          ? {
              ...rejection,
              message: this.unmatchedMessage(detection.missingRequiredFields),
              unmatched: true,
            }
          : rejection,
      catalog,
    };
  }

  /** A price list whose codes are all unknown. */
  private unmatchedMessage(fields: string[]): string {
    const columns = fields.map(
      (field) => `«${DISPLAY_HEADERS[field] ?? field}»`,
    );
    const add = columns.length === 1 ? 'la columna' : 'las columnas';
    return `Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega ${add} ${columns.join(', ')}.`;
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
    dryRun: () => Promise<DryRun>,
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

    const run = await dryRun();
    const creating = run.creatable.length;
    // Updating products takes no quota.
    if (creating === 0 && run.existing.length > 0) return undefined;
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
    existingKeys: Map<string, KeyOwner>,
    findRefusal: FindRefusal,
    disabledFields?: ReadonlySet<string>,
    catalog?: ProductCatalog,
  ): Promise<DryRun> {
    const handler = this.buildRegistry().get(sheetId)!;
    const ctx = {
      ...this.rowContext(owner, new Map(existingKeys), disabledFields),
      catalog,
    };
    const run: DryRun = { creatable: [], errors: [], existing: [] };

    for (const row of rows) {
      const { rowIndex } = row;
      const result = this.checkRow(handler, row, ctx, findRefusal);
      if (result.ok && result.match) {
        const { match, cells } = result;
        run.existing.push({ rowIndex, match, cells });
      } else if (result.ok) {
        run.creatable.push({ rowIndex, data: result.data });
      } else {
        const cells = mapRawRow(sheetId, row.rawData);
        run.errors.push({ rowIndex, ...result.error, cells });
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
    if (!result.ok || result.match) return result;

    const refusal = findRefusal(result.data);
    if (!refusal) return result;

    handler.releaseRow?.(result.data);
    return {
      ok: false,
      error: this.mapCreationError(
        refusal,
        row.rowIndex,
        result.source ?? result.data,
      ),
    };
  }

  /**
   * What the create services would refuse for reasons the file cannot show,
   * read once per sheet: emails registered in any organization, and ADMIN
   * users asked for by someone who is not the primary owner.
   */
  private async loadCreationRefusals(
    owner: ImportOwner,
    sheetId: SheetId,
    rows: ParsedFileRow[],
  ): Promise<FindRefusal> {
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
      existing: null,
      willCreate: 0,
      newImages: 0,
      errorCount: 0,
      rejected: true,
      rejectionMessage,
      notices: notices.toNotices(),
      errors: [],
      sample: [],
    });

    const { rejection, catalog } = await this.openSheet(
      job,
      sheetId,
      detection,
      parsed.rows,
    );
    if (rejection) {
      return rejected(rejection.message);
    }
    sheet.missingRequiredFields = [];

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
      catalog,
    );
    const overLimit = await this.findPlanOverflow(
      sheetId,
      job.organizationId,
      () => Promise.resolve(run),
    );
    if (overLimit) {
      return rejected(
        `Supera el límite del plan: la cuenta tiene ${overLimit.current} de ${overLimit.limit} y esta hoja crearía ${overLimit.creating} más.`,
      );
    }

    const categoriesOfCreates = new Set<string>();
    const ctx: SheetRowContext = {
      ...this.rowContext(job, existingKeys),
      onCategoryChange: (change, name) => {
        categoriesOfCreates.add(name);
        notices.addCategory(change, name);
      },
    };
    const planned = await handler.planCreation?.(
      run.creatable.map(({ data }) => data),
      ctx,
    );
    run.creatable.forEach(({ rowIndex, data }, index) =>
      notices.addRow(rowIndex, data, planned?.[index]?.category),
    );

    const existing = run.existing.length
      ? await this.previewExisting(
          job,
          handler,
          run.existing,
          notices,
          categoriesOfCreates,
        )
      : null;
    if (existing) {
      const rows = new Map(run.existing.map((row) => [row.rowIndex, row]));
      existing.blocked = existing.blocked.map((entry) => {
        const { cells, match } = rows.get(entry.row)!;
        return {
          ...entry,
          ...rowEvidence(sheetId, cells, entry.field, match.product),
        };
      });
    }

    return {
      ...sheet,
      existing,
      willCreate: run.creatable.length,
      newImages: run.creatable.filter(
        ({ data }) =>
          typeof data.image === 'string' && toPublicImageUrl(data.image),
      ).length,
      errorCount: run.errors.length,
      rejected: false,
      notices: notices.toNotices(),
      errors: run.errors
        .slice(0, MAX_PREVIEW_ERRORS)
        .map(({ rowIndex, errorCode, message, field, cells }) => ({
          row: rowIndex,
          code: errorCode,
          message,
          ...(field ? { field } : {}),
          ...rowEvidence(sheetId, cells, field),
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

  /** Before and after of the rows whose product exists. */
  private async previewExisting(
    job: MultiSheetJob,
    handler: ImportSheetHandler,
    rows: DryRun['existing'],
    notices: SheetNotices,
    categoriesOfCreates: ReadonlySet<string>,
  ) {
    job.sites = await loadWritableSites(this.prisma, job.organizationId);
    // The category each row would move its product to, if any.
    const moves = rows.map(({ rowIndex, match }) => {
      const plan = planUpdate(match, 'keep');
      if ('error' in plan) return undefined;
      notices.addNotUpdated(rowIndex, plan.notUpdated);
      notices.addImage(rowIndex, match.written.image);
      return plan.categoryName;
    });
    // Named as a create would name them; nothing is reported as created.
    const newCategories: string[] = [];
    const planned = await handler.planCreation!(
      moves.flatMap((category) => (category ? [{ category }] : [])),
      {
        ...this.rowContext(job, new Map()),
        onCategoryChange: (_, name) => {
          if (!categoriesOfCreates.has(name)) newCategories.push(name);
        },
      },
    );
    let next = 0;
    return summarizeExisting(
      rows,
      job.sites,
      moves.map((name) => (name ? planned[next++].category!.name : '')),
      newCategories,
    );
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
    existingKeys: Map<string, KeyOwner>,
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
    existingKeys: Map<string, KeyOwner>,
    disabledFields?: ReadonlySet<string>,
  ): SheetRowContext {
    return {
      ...this.rowContext(job, existingKeys, disabledFields),
      onCategoryChange: (change, name) =>
        sheet.notices.addCategory(change, name),
    };
  }

  /**
   * Writes the rows of a sheet, in batches where its handler can. Either way
   * each row ends up counted and reported as if written one by one, in order.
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
    let updates = 0;

    for (const [index, row] of rows.entries()) {
      const result = this.checkRow(handler, row, ctx, findRefusal);
      if (result.ok && result.match) {
        const checked = this.planExisting(job, { row, result });
        batch.push(checked);
        if (checked.update) updates += 1;
      } else if (!handler.createBatch) {
        await this.createOne(job, sheet, handler, { row, result }, ctx);
        continue;
      } else {
        batch.push({ row, result });
        if (result.ok) creatable += 1;
      }
      if (
        creatable === BATCH_SIZE ||
        updates === BATCH_SIZE ||
        index === rows.length - 1
      ) {
        await this.writeBatch(job, sheet, handler, batch, ctx, findRefusal);
        batch = [];
        creatable = 0;
        updates = 0;
      }
    }
  }

  /** What the job's choice does with a row whose product exists. */
  private planExisting(
    job: MultiSheetJob,
    checked: CheckedExistingRow,
  ): CheckedExistingRow {
    const { existing, stock, locationId } = job.productChoice;
    if (existing !== 'update') return { ...checked, outcome: 'skipped' };

    const site = job.sites?.find(({ id }) => id === locationId);
    const plan = planUpdate(checked.result.match, stock, site);
    return 'error' in plan
      ? {
          ...checked,
          outcome: {
            ...plan.error,
            existing: true,
            mappedData: checked.result.cells,
          },
        }
      : { ...checked, update: plan };
  }

  /**
   * Updates the planned rows in one transaction and sets how each ended. After
   * a certain rollback they go one by one; when the outcome is unknown they
   * are never applied again.
   */
  private async applyUpdates(
    job: MultiSheetJob,
    rows: CheckedExistingRow[],
    ctx: SheetRowContext,
  ) {
    const handler = job.handlers.get('productos') as ProductHandler;
    const ready: Array<{
      checked: CheckedExistingRow;
      change: ProductBatchChange;
    }> = [];
    for (const checked of rows) {
      if (!checked.update) continue;
      try {
        const change = await handler.toChange(checked.update, ctx);
        ready.push({ checked, change });
      } catch (error) {
        // The category failed: nothing of the product was written.
        checked.outcome = this.describeUpdateError(job, checked, error, true);
      }
    }
    if (ready.length === 0) return;

    const { stock, locationId } = job.productChoice;
    // Without a site, the rows with a quantity were refused when planned.
    const target: ProductBatchStock =
      stock !== 'keep' && locationId
        ? { mode: stock, locationId }
        : { mode: 'keep' };
    const apply = async (items: typeof ready) => {
      const written = await this.productsService.updateBatch(
        items.map(({ change }) => change),
        target,
        job.actor!,
      );
      items.forEach(({ checked }, index) => {
        checked.outcome = written[index] ? 'updated' : 'unchanged';
      });
    };

    try {
      await apply(ready);
      return;
    } catch (error) {
      if (!isCertainRollback(error)) {
        for (const { checked } of ready) {
          checked.outcome = this.describeUpdateError(job, checked, error);
        }
        return;
      }
    }
    for (const item of ready) {
      try {
        await apply([item]);
      } catch (error) {
        item.checked.outcome = this.describeUpdateError(
          job,
          item.checked,
          error,
        );
      }
    }
  }

  private describeUpdateError(
    job: MultiSheetJob,
    { row, result }: CheckedExistingRow,
    error: unknown,
    certain = isCertainRollback(error),
  ): RowError {
    recordProtectedDiagnostic(
      {
        boundary: 'multi-sheet-import-update',
        jobId: job.id,
        row: row.rowIndex,
      },
      error,
    );
    const kept = { existing: true as const, mappedData: result.cells };
    if (error instanceof ProductChangeRejected) {
      return { ...describeRefusal(error), ...kept };
    }
    if (!certain) return { ...UNCONFIRMED, ...kept };
    return {
      ...this.mapCreationError(error, row.rowIndex, result.cells),
      existing: true,
    };
  }

  private countExisting(
    job: MultiSheetJob,
    sheet: SheetJobState,
    { row, result, update, outcome }: CheckedExistingRow,
  ) {
    if (outcome === 'skipped') {
      sheet.skipped += 1;
      job.skippedCount += 1;
      return;
    }
    sheet.notices.addNotUpdated(row.rowIndex, update!.notUpdated);
    const { product, written } = result.match;
    sheet.notices.addImage(row.rowIndex, written.image);
    this.collectPhoto(
      job,
      row.rowIndex,
      written.image ? { productId: product.id, url: written.image } : undefined,
    );
    if (outcome === 'updated') {
      sheet.updated += 1;
      job.updatedCount += 1;
    } else {
      sheet.unchanged += 1;
      job.unchangedCount += 1;
    }
    this.addEvent(
      job,
      'SUCCESS',
      `Fila ${row.rowIndex} actualizada`,
      row.rowIndex,
    );
  }

  private reportExisting(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    checked: CheckedExistingRow,
    ctx: SheetRowContext,
  ) {
    this.countProcessed(job, sheet);
    const { row, outcome } = checked;
    if (typeof outcome !== 'object') {
      this.countExisting(job, sheet, checked);
      return;
    }
    const { product } = checked.result.match;
    this.addRowError(job, sheet, handler, row, outcome, ctx, product);
  }

  private async writeBatch(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    batch: CheckedRow[],
    ctx: SheetRowContext,
    findRefusal: FindRefusal,
  ) {
    await this.applyUpdates(job, batch.filter(isExisting), ctx);
    const creatable = batch.flatMap(({ result }) =>
      result.ok && !result.match ? [result.data] : [],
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
        if (isExisting(checked)) {
          this.reportExisting(job, sheet, handler, checked, ctx);
          continue;
        }
        const { row } = checked;
        const result = this.recheckRow(handler, checked, ctx, findRefusal);
        await this.createOne(job, sheet, handler, { row, result }, ctx);
      }
      return;
    }

    let next = 0;
    for (const checked of batch) {
      if (isExisting(checked)) {
        this.reportExisting(job, sheet, handler, checked, ctx);
        continue;
      }
      const { row, result } = checked;
      this.countProcessed(job, sheet);
      if (result.ok) {
        this.addImportedRow(job, sheet, row, result.data, outcomes[next++]);
      } else {
        this.addRowError(job, sheet, handler, row, result.error, ctx);
      }
    }
  }

  /**
   * A row checked again once the codes of its batch are free. A row of an
   * existing product keeps its first refusal, the one the preview showed.
   */
  private recheckRow(
    handler: ImportSheetHandler,
    { row, result }: CheckedNewRow,
    ctx: SheetRowContext,
    findRefusal: FindRefusal,
  ): CheckedNewRow['result'] {
    if (!handler.releaseRow || (!result.ok && result.error.existing)) {
      return result;
    }
    const again = this.checkRow(handler, row, ctx, findRefusal);
    return again.ok && again.match ? result : again;
  }

  private async createOne(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    { row, result }: CheckedNewRow,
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
      const mapped = this.mapCreationError(
        error,
        row.rowIndex,
        result.source ?? result.data,
      );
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
    this.collectPhoto(job, rowIndex, outcome?.photo);
    job.importedCount += 1;
    sheet.imported += 1;
    this.addEvent(job, 'SUCCESS', `Fila ${rowIndex} importada`, rowIndex);
  }

  private collectPhoto(
    job: MultiSheetJob,
    row: number,
    photo: RowOutcome['photo'],
  ) {
    if (photo) job.pendingPhotos.push({ ...photo, row });
  }

  private addRowError(
    job: MultiSheetJob,
    sheet: SheetJobState,
    handler: ImportSheetHandler,
    row: ParsedFileRow,
    error: RowError,
    { disabledFields }: SheetRowContext,
    product?: { name: string; sku: string },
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
      existing: error.existing,
      // Nothing to correct when the row may already be saved.
      editableFields:
        error.errorCode === UNCONFIRMED.errorCode
          ? []
          : handler.editableFields.filter(
              (field) => !disabledFields?.has(field),
            ),
      retried: false,
      cells: mapRawRow(sheet.sheetId, row.rawData),
      known: product && { name: product.name, sku: product.sku },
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
    // Once matched, the row stays a row of an existing product.
    unresolved.existing ||= error.existing;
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
        message:
          'Solo el propietario puede crear administradores. Escribe Cajero o Inventario.',
        field: 'role',
        mappedData,
      };
    }
    if (error instanceof ConflictException) {
      const message = String(error.message ?? '').toLowerCase();
      if (message.includes('sku')) {
        return {
          errorCode: 'DUPLICATE_SKU',
          message: 'Otro producto ya tiene este SKU. Escribe uno distinto.',
          field: 'sku',
          mappedData,
        };
      }
      if (message.includes('barcode')) {
        return {
          errorCode: 'DUPLICATE_BARCODE',
          message:
            'Otro producto ya tiene este código de barras. Escribe uno distinto.',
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
      updated: job.updatedCount,
      unchanged: job.unchangedCount,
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
        updated: sheet.updated,
        unchanged: sheet.unchanged,
        errors: sheet.errors,
        warnings: sheet.notices.assumedRows,
        notices: sheet.notices.toNotices(),
        missingRequiredFields: sheet.missingRequiredFields,
        rejectionMessage: sheet.rejectionMessage,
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
      images: job.photos ? this.toPublicPhotos(job.photos) : null,
    };
  }

  private toPublicPhotos({
    running,
    total,
    saved,
    skipped,
    failures,
  }: JobPhotos) {
    return {
      status: running ? ('RUNNING' as const) : ('COMPLETED' as const),
      total,
      saved,
      skipped,
      failed: failures.length,
      errors: failures
        .map(({ photo, message }) => ({ row: photo.row, message }))
        .sort((a, b) => a.row - b.row)
        .slice(0, MAX_PHOTO_ERRORS),
    };
  }

  private toPublicRowError(job: MultiSheetJob, error: ImportRowError) {
    return {
      row: error.rowIndex,
      sheetId: error.sheetId,
      code: error.errorCode,
      message: error.message,
      ...(error.field ? { field: error.field } : {}),
      ...rowEvidence(error.sheetId, error.cells, error.field, error.known),
      rowData: editableCells(error.sheetId, error.cells, error.editableFields),
      correlationId: job.correlationId,
      editableFields: error.editableFields,
      retried: error.retried,
      ...(error.retriedSuccess !== undefined
        ? { retriedSuccess: error.retriedSuccess }
        : {}),
    };
  }

  private getJobOrThrow(
    jobId: string,
    userId: string,
    organizationId: string | undefined,
  ) {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(JOB_NOT_FOUND_MESSAGE);
    }
    if (job.userId !== userId || job.organizationId !== organizationId) {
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
    // A job with work running never expires.
    if (
      job.status === 'PARSING' ||
      job.status === 'PROCESSING' ||
      job.photos?.running
    ) {
      return false;
    }
    const referenceTime = job.completedAt?.getTime() ?? job.startedAt.getTime();
    return Date.now() - referenceTime > JOB_TTL_MS;
  }

  /** The documents or emails the organization holds, and who holds each. */
  private async loadExistingKeys(
    sheetId: SheetId,
    organizationId: string,
  ): Promise<Map<string, KeyOwner>> {
    let records: Array<{ key: string | null; name: string }> = [];

    // Products are matched against their catalog instead: see `openSheet`.
    switch (sheetId) {
      case 'clientes':
      case 'proveedores': {
        const query = {
          where: { organizationId },
          select: { documentNumber: true, name: true },
        };
        const stored = await (sheetId === 'clientes'
          ? this.prisma.customer.findMany(query)
          : this.prisma.supplier.findMany(query));
        records = stored.map(({ documentNumber, name }) => ({
          key: documentNumber,
          name,
        }));
        break;
      }
      case 'usuarios': {
        const memberships = await this.prisma.organizationUser.findMany({
          where: { organizationId },
          select: { user: { select: { email: true, name: true } } },
        });
        records = memberships.map(({ user }) => ({
          key: user.email,
          name: user.name,
        }));
        break;
      }
    }

    return new Map(
      records.flatMap(({ key, name }) =>
        key ? [[normalizeLookupKey(key), { name }] as const] : [],
      ),
    );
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
