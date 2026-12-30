import type { Category, OrgRole } from '@prisma/client';
import type { SheetColumnDetectionResult } from '../helpers/column-detector';
import type { PrismaService } from '../../prisma/prisma.service';
import type { PlanLimitService } from '../../plan-limits/plan-limits.service';
import type { ProductCatalog } from './product-catalog';
import type { ExistingRow } from './product-update';
import type { KeyOwner } from '../helpers/evidence';

/**
 * Identifies one of the four importable entity sheets processed by the
 * multi-sheet importer.
 */
export type SheetId = 'productos' | 'clientes' | 'proveedores' | 'usuarios';

/**
 * Lifecycle sub-status of a single sheet inside an import job.
 *
 * `REJECTED` is used when a sheet fails a hard, sheet-level check (e.g. a
 * missing required column or a plan-limit breach) while sibling sheets keep
 * processing.
 */
export type SheetStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'REJECTED'
  | 'FAILED';

/**
 * A raw worksheet row: its 1-based row index plus its key-value cells
 * (normalized column header -> raw cell value, a number for a numeric cell).
 */
export interface ParsedFileRow {
  rowIndex: number;
  rawData: Record<string, string | number>;
}

/** A per-row validation failure surfaced to the import report. */
export interface RowError {
  errorCode: string;
  message: string;
  field?: string;
  mappedData: Record<string, unknown>;
  /** The row's product already exists: it never creates one. */
  existing?: true;
}

/** A reported row error carrying its originating sheet and retry state. */
export interface ImportRowError extends RowError {
  rowIndex: number;
  sheetId: SheetId;
  editableFields: string[];
  retried: boolean;
  retriedSuccess?: boolean;
  /** What the person has written in the retries so far; never sent back. */
  corrected?: Record<string, unknown>;
  /** The row as the file has it, corrections included: its evidence. */
  cells: Record<string, unknown>;
  /** The stored product of the row, for a file that does not name it. */
  known?: { name: string; sku: string };
}

/** Per-sheet counters and sub-status tracked on an import job. */
export interface ImportSheetStatus {
  sheetId: SheetId;
  status: SheetStatus;
  totalRows: number;
  processedRows: number;
  imported: number;
  skipped: number;
  errors: number;
  warnings: number;
  missingRequiredFields?: string[];
  planLimitRejected?: boolean;
  rowErrors?: Array<Record<string, unknown>>;
}

/** What creating a row does to the category it names. */
export type CategoryChange = 'CATEGORY_CREATED' | 'CATEGORY_REACTIVATED';

/** What a created row ended up with, beyond what the file says. */
export interface RowOutcome {
  category?: Category;
  /** The photo the row asks for, copied once the rows are written. */
  photo?: { productId: string; url: string };
}

/** Runtime context handed to a handler while processing a sheet row. */
export interface SheetRowContext {
  organizationId: string;
  userId: string;
  /** Role of the importing user; the users sheet passes it to UsersService. */
  actorRole?: OrgRole | 'SUPER_ADMIN';
  prisma: PrismaService;
  planLimits: PlanLimitService;
  /** Documents or emails already taken, stored or by an earlier row. */
  existingKeys: Map<string, KeyOwner>;
  /** Fields of a business module that is turned off: never read nor written. */
  disabledFields?: ReadonlySet<string>;
  /** The organization's products, for the productos sheet. */
  catalog?: ProductCatalog;
  /**
   * On a retry: the products the run found. Any other one was created since,
   * possibly by this very import, and is never updated by it.
   */
  foundByRun?: ReadonlySet<string>;
  onCategoryChange?: (change: CategoryChange, name: string) => void;
}

/** A row that would be created. */
export interface NewRow {
  ok: true;
  data: Record<string, unknown>;
  /** The cells behind `data`: what a failed row keeps for its retry. */
  source?: Record<string, unknown>;
  match?: undefined;
}

/** A row whose product already exists. It holds nothing to create it from. */
export interface MatchedRow {
  ok: true;
  match: ExistingRow;
  data?: undefined;
  /** What a failed row keeps for its retry. */
  cells: Record<string, unknown>;
}

/** Result of {@link ImportSheetHandler.validateRow}. */
export type ValidationResult =
  | NewRow
  | MatchedRow
  | { ok: false; error: RowError };

/**
 * A per-entity sheet importer: column detection, per-row validation and row
 * creation, all scoped to the JWT organization.
 */
export interface ImportSheetHandler {
  sheetId: SheetId;
  requiredFields: string[];
  editableFields: string[];
  detectColumns(headers: string[]): SheetColumnDetectionResult;
  validateRow(row: ParsedFileRow, ctx: SheetRowContext): ValidationResult;
  createRow(
    data: Record<string, unknown>,
    ctx: SheetRowContext,
  ): Promise<RowOutcome | void>;
  /**
   * `createRow` for many rows at once, one outcome per row: all of them are
   * created or none.
   */
  createBatch?(
    rows: Record<string, unknown>[],
    ctx: SheetRowContext,
  ): Promise<RowOutcome[]>;
  /** What `createRow` would do for these rows, in order, without writing. */
  planCreation?(
    rows: Record<string, unknown>[],
    ctx: SheetRowContext,
  ): Promise<RowOutcome[]>;
  /** Frees the keys a validated row reserved, when it was not created. */
  releaseRow?(data: Record<string, unknown>): void;
}
