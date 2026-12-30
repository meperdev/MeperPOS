import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
  MaxLength,
} from 'class-validator';
import type { ImportNoticeCode } from '../engine/import-notices';

/** The four importable entity sheets processed by the multi-sheet importer. */
export const IMPORT_SHEET_IDS = [
  'productos',
  'clientes',
  'proveedores',
  'usuarios',
] as const;

export type ImportSheetId = (typeof IMPORT_SHEET_IDS)[number];

/** Per-sheet lifecycle sub-status used inside a job's per-sheet breakdown. */
export const IMPORT_SHEET_STATUSES = [
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'REJECTED',
  'FAILED',
] as const;

export type ImportSheetStatus = (typeof IMPORT_SHEET_STATUSES)[number];

/** Overall import job lifecycle status. */
export const IMPORT_JOB_STATUSES = [
  'PREVIEW',
  'PARSING',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
] as const;

export type ImportJobStatus = (typeof IMPORT_JOB_STATUSES)[number];

export class RetryImportRowDto {
  @ApiProperty({ example: 5 })
  @IsInt()
  @Min(2)
  rowIndex: number;

  @ApiPropertyOptional({
    enum: IMPORT_SHEET_IDS,
    description:
      'Sheet the failed row belongs to. Product-only retries default to "productos".',
  })
  @IsOptional()
  @IsIn(IMPORT_SHEET_IDS)
  sheetId?: ImportSheetId;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: {
      name: 'Coca Cola 400ml',
      sku: 'BEB-001',
      salePrice: 4800,
      stock: 25,
      category: 'Bebidas',
    },
  })
  @IsObject()
  correctedData: Record<string, unknown>;
}

/** Something a sheet ignored or assumed, aggregated over its rows. */
export class ImportNoticeDto {
  @ApiProperty({
    enum: [
      'UNKNOWN_COLUMNS',
      'DUPLICATE_COLUMNS',
      'DISABLED_COLUMNS',
      'NOT_UPDATED_FIELDS',
      'INVALID_IMAGE_URL',
      'CATEGORY_CREATED',
      'CATEGORY_REACTIVATED',
      'TAX_INHERITED',
      'COST_INFERRED',
      'SKU_GENERATED',
    ],
  })
  code: ImportNoticeCode;

  @ApiProperty({
    example:
      '2 productos sin precio de costo: se toma el precio de venta como costo.',
  })
  message: string;

  @ApiProperty({
    example: 2,
    description: 'Rows affected, or number of columns or categories.',
  })
  count: number;

  @ApiProperty({
    type: [Number],
    description: 'First 5 Excel rows; empty when about columns.',
  })
  rows: number[];

  @ApiProperty({
    type: [String],
    description: 'First 20 column headers or category names.',
  })
  items: string[];
}

export class ImportPreviewColumnDto {
  @ApiProperty({ example: 'Precio Venta' })
  header: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'salePrice',
    description: 'null when the column is ignored.',
  })
  field: string | null;
}

export class ImportPreviewErrorDto {
  @ApiProperty({ example: 5 })
  row: number;

  @ApiProperty({ example: 'INVALID_PRICE' })
  code: string;

  @ApiProperty({ example: 'Precio de venta inválido' })
  message: string;

  @ApiPropertyOptional({ example: 'salePrice' })
  field?: string;

  @ApiPropertyOptional({
    example: 'Aceite 20W50 (ACE-001)',
    description: 'Which record the row is.',
  })
  subject?: string;

  @ApiPropertyOptional({
    example: '25 mil',
    description:
      'Text of the failing cell, up to 120 characters; never a password.',
  })
  value?: string;
}

export class ImportPreviewSampleDto {
  @ApiProperty({ example: 2 })
  row: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Field -> value as it will be saved; never a password.',
  })
  values: Record<string, string>;
}

/** What an update does with the stock the file writes. */
export const IMPORT_STOCK_CHOICES = ['keep', 'add', 'replace'] as const;

export type ImportStockChoice = (typeof IMPORT_STOCK_CHOICES)[number];

/** Which existing products take the photo of their row. */
export const IMPORT_IMAGE_CHOICES = ['missing', 'replace'] as const;

export type ImportImageChoice = (typeof IMPORT_IMAGE_CHOICES)[number];

/** What to do with the rows whose product already exists. */
export class ConfirmImportProductsDto {
  @ApiProperty({ enum: ['skip', 'update'] })
  @IsIn(['skip', 'update'])
  existing: 'skip' | 'update';

  @ApiPropertyOptional({ enum: IMPORT_STOCK_CHOICES, default: 'keep' })
  @IsOptional()
  @IsIn(IMPORT_STOCK_CHOICES)
  stock?: ImportStockChoice;

  @ApiPropertyOptional({
    description:
      'Required to add or replace stock when there are several sites.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  locationId?: string;

  @ApiPropertyOptional({
    enum: IMPORT_IMAGE_CHOICES,
    default: 'missing',
    description:
      'With `update`: whether a product that has a photo gets the new one.',
  })
  @IsOptional()
  @IsIn(IMPORT_IMAGE_CHOICES)
  images?: ImportImageChoice;
}

export class ConfirmImportDto {
  @ApiPropertyOptional({
    type: ConfirmImportProductsDto,
    description: 'Absent leaves existing products as they are.',
  })
  @IsOptional()
  // `@ValidateNested` alone accepts lists, whose items are never read.
  @IsObject()
  @ValidateNested()
  @Type(() => ConfirmImportProductsDto)
  products?: ConfirmImportProductsDto;
}

export class ImportExistingSiteDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  isDefault: boolean;
}

export class ImportExistingFieldDto {
  @ApiProperty({ example: 'salePrice' })
  field: string;

  @ApiProperty({ example: '1000' })
  before: string;

  @ApiProperty({ example: '1200' })
  after: string;
}

export class ImportExistingStockDto {
  @ApiProperty({ description: 'Quantity written in the file.' })
  file: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    description: 'Current balance by site id.',
  })
  current: Record<string, number>;
}

export class ImportExistingChangeDto {
  @ApiProperty()
  row: number;

  @ApiProperty()
  name: string;

  @ApiProperty()
  sku: string;

  @ApiProperty({ type: [ImportExistingFieldDto] })
  fields: ImportExistingFieldDto[];

  @ApiPropertyOptional({ type: ImportExistingStockDto })
  stock?: ImportExistingStockDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: { type: 'string', enum: [...IMPORT_STOCK_CHOICES] },
    },
    description:
      'By site id, the stock choices with which the row changes something.',
  })
  choices: Record<string, ImportStockChoice[]>;
}

export class ImportBlockedRowDto extends ImportPreviewErrorDto {
  @ApiProperty({
    enum: IMPORT_STOCK_CHOICES,
    isArray: true,
    description: 'Stock choices with which the row would fail.',
  })
  choices: ImportStockChoice[];
}

/** One number per stock choice, at the default site. */
export class ImportStockCountsDto {
  @ApiProperty()
  keep: number;

  @ApiProperty()
  add: number;

  @ApiProperty()
  replace: number;
}

/** Rows of existing products with a usable photo address. */
export class ImportExistingImagesDto {
  @ApiProperty()
  total: number;

  @ApiProperty({ description: 'Their product already has a photo.' })
  alreadyHave: number;
}

/** The rows of the productos sheet whose product already exists. */
export class ImportExistingDto {
  @ApiProperty()
  matched: number;

  @ApiProperty({ description: 'At least one written field differs.' })
  withChanges: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    description: 'Rows of `withChanges` by the field that differs.',
  })
  changesByField: Record<ImportStockChoice, Record<string, number>>;

  @ApiProperty({ description: 'A written quantity on a tracked product.' })
  withStock: number;

  @ApiProperty({ type: ImportExistingImagesDto })
  withImage: ImportExistingImagesDto;

  @ApiProperty({
    type: [ImportBlockedRowDto],
    description: 'First 100 rows that would fail if updating.',
  })
  blocked: ImportBlockedRowDto[];

  @ApiProperty({ type: ImportStockCountsDto })
  blockedCount: ImportStockCountsDto;

  @ApiProperty({
    type: ImportStockCountsDto,
    description: 'Rows that would change something.',
  })
  willUpdate: ImportStockCountsDto;

  @ApiProperty({
    type: [String],
    description:
      'Categories only an update would create or reactivate; first 20.',
  })
  newCategories: string[];

  @ApiProperty({ type: [ImportExistingSiteDto] })
  sites: ImportExistingSiteDto[];

  @ApiProperty({
    type: [ImportExistingChangeDto],
    description: 'First 20 rows that change, for each site and stock choice.',
  })
  changes: ImportExistingChangeDto[];
}

export class ImportPreviewSheetDto {
  @ApiProperty({ enum: IMPORT_SHEET_IDS })
  sheetId: ImportSheetId;

  @ApiProperty({ example: 10 })
  totalRows: number;

  @ApiProperty({ example: 9, description: '0 when the sheet is rejected.' })
  willCreate: number;

  @ApiProperty({
    example: 7,
    description: 'Rows to create with a valid photo address.',
  })
  newImages: number;

  @ApiProperty({ example: 1 })
  errorCount: number;

  @ApiProperty({ example: false })
  rejected: boolean;

  @ApiPropertyOptional({ example: 'Falta la columna obligatoria: «Stock».' })
  rejectionMessage?: string;

  @ApiProperty({ type: [String] })
  missingRequiredFields: string[];

  @ApiProperty({ type: [ImportPreviewColumnDto] })
  columns: ImportPreviewColumnDto[];

  @ApiProperty({ type: [ImportNoticeDto] })
  notices: ImportNoticeDto[];

  @ApiProperty({ type: [ImportPreviewErrorDto], description: 'First 100.' })
  errors: ImportPreviewErrorDto[];

  @ApiProperty({
    type: [ImportPreviewSampleDto],
    description: 'First 5 rows that would be created.',
  })
  sample: ImportPreviewSampleDto[];

  @ApiProperty({
    type: ImportExistingDto,
    nullable: true,
    description: 'null when no row matches an existing product.',
  })
  existing: ImportExistingDto | null;
}

/** What importing a file would do, before anything is written. */
export class ImportPreviewDto {
  @ApiProperty({ example: 'a1b2c3d4' })
  jobId: string;

  @ApiProperty({ example: 'inventario.xlsx' })
  fileName: string;

  @ApiProperty({ example: 10 })
  totalRows: number;

  @ApiProperty({ example: 9 })
  willCreate: number;

  @ApiProperty({ example: 1 })
  errorCount: number;

  @ApiProperty({ example: 0, description: 'Rows of products that exist.' })
  existingCount: number;

  @ApiProperty({ type: [String] })
  ignoredSheets: string[];

  @ApiProperty({ type: [ImportPreviewSheetDto] })
  sheets: ImportPreviewSheetDto[];
}

export class ImportStartedSheetDto {
  @ApiProperty({ enum: IMPORT_SHEET_IDS })
  sheetId: ImportSheetId;

  @ApiProperty({ enum: IMPORT_SHEET_STATUSES })
  status: ImportSheetStatus;

  @ApiProperty({ example: 10 })
  totalRows: number;
}

/** The answer of a confirmed import, the shape of `POST /imports/full`. */
export class ImportStartedDto {
  @ApiProperty({ example: 'a1b2c3d4' })
  jobId: string;

  @ApiProperty({ example: 10 })
  totalRows: number;

  @ApiProperty({ type: [ImportStartedSheetDto] })
  sheets: ImportStartedSheetDto[];
}

/** A reported row error carrying its originating sheet and retry state. */
export class ImportRowErrorDto {
  @ApiProperty({ example: 5 })
  @IsInt()
  row: number;

  @ApiProperty({ enum: IMPORT_SHEET_IDS })
  @IsIn(IMPORT_SHEET_IDS)
  sheetId: ImportSheetId;

  @ApiProperty({ example: 'INVALID_PRICE' })
  @IsString()
  @MaxLength(64)
  code: string;

  @ApiProperty({ example: 'Precio de venta inválido' })
  @IsString()
  @MaxLength(1000)
  message: string;

  @ApiPropertyOptional({ example: 'salePrice' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  field?: string;

  @ApiPropertyOptional({ example: 'Aceite 20W50 (ACE-001)' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  subject?: string;

  @ApiPropertyOptional({
    example: '25 mil',
    description: 'Text of the failing cell; never a password.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  value?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Written editable cells of the row, by field; never a password.',
  })
  @IsOptional()
  @IsObject()
  rowData?: Record<string, string>;

  @ApiProperty({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  editableFields: string[];

  @ApiProperty({ example: false })
  @IsOptional()
  @IsBoolean()
  retried: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  retriedSuccess?: boolean;

  @ApiProperty({ example: 'request-id' })
  @IsString()
  @MaxLength(128)
  correlationId: string;
}

/** Per-sheet counters and sub-status returned in a job's per-sheet breakdown. */
export class ImportSheetStatusDto {
  @ApiProperty({ enum: IMPORT_SHEET_IDS })
  @IsIn(IMPORT_SHEET_IDS)
  sheetId: ImportSheetId;

  @ApiProperty({ enum: IMPORT_SHEET_STATUSES })
  @IsIn(IMPORT_SHEET_STATUSES)
  status: ImportSheetStatus;

  @ApiProperty({ example: 10 })
  @IsInt()
  totalRows: number;

  @ApiProperty({ example: 10 })
  @IsInt()
  processedRows: number;

  @ApiProperty({ example: 10 })
  @IsInt()
  imported: number;

  @ApiProperty({ example: 0 })
  @IsInt()
  skipped: number;

  @ApiProperty({ example: 0 })
  @IsInt()
  errors: number;

  @ApiProperty({ example: 0, description: 'Existing products changed.' })
  @IsInt()
  updated: number;

  @ApiProperty({ example: 0, description: 'Existing products left equal.' })
  @IsInt()
  unchanged: number;

  @ApiProperty({ example: 0 })
  @IsInt()
  warnings: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  missingRequiredFields?: string[];

  @ApiPropertyOptional({
    description: 'Set when the missing columns alone do not say why.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionMessage?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  planLimitRejected?: boolean;

  @ApiPropertyOptional({ example: 'Supera el límite del plan' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  planLimitMessage?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'True when the sheet was rejected by the caller role gate.',
  })
  @IsOptional()
  @IsBoolean()
  roleRejected?: boolean;

  @ApiPropertyOptional({
    example: 'Solo un administrador puede importar la hoja Usuarios',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  roleRejectedMessage?: string;

  @ApiProperty({ type: [ImportNoticeDto] })
  notices: ImportNoticeDto[];
}

export class ImportImageErrorDto {
  @ApiProperty({ example: 5 })
  row: number;

  @ApiProperty()
  message: string;
}

/** The photos of the `Imagen` column, copied after the rows are written. */
export class ImportImagesDto {
  @ApiProperty({ enum: ['RUNNING', 'COMPLETED'] })
  status: 'RUNNING' | 'COMPLETED';

  @ApiProperty()
  total: number;

  @ApiProperty()
  saved: number;

  @ApiProperty()
  skipped: number;

  @ApiProperty()
  failed: number;

  @ApiProperty({ type: [ImportImageErrorDto], description: 'First 100.' })
  errors: ImportImageErrorDto[];
}

/** Shape of the multi-entity import job status / per-sheet breakdown. */
export class ImportJobStatusResponseDto {
  @ApiProperty({ example: 'a1b2c3d4' })
  @IsString()
  @MaxLength(64)
  jobId: string;

  @ApiProperty({ enum: IMPORT_JOB_STATUSES })
  @IsIn(IMPORT_JOB_STATUSES)
  status: ImportJobStatus;

  @ApiProperty({ example: 10 })
  @IsNumber()
  totalRows: number;

  @ApiProperty({ example: 10 })
  @IsNumber()
  processedRows: number;

  @ApiProperty({ example: 10 })
  @IsNumber()
  importedCount: number;

  @ApiProperty({ example: 0 })
  @IsNumber()
  skippedCount: number;

  @ApiProperty({ example: 0 })
  @IsNumber()
  updated: number;

  @ApiProperty({ example: 0 })
  @IsNumber()
  unchanged: number;

  @ApiProperty({ example: 0 })
  @IsNumber()
  errorCount: number;

  @ApiProperty({
    example: 0,
    description: 'Rows created with at least one assumed value.',
  })
  @IsNumber()
  warningCount: number;

  @ApiProperty({ type: [String] })
  ignoredSheets: string[];

  @ApiProperty({ type: [ImportSheetStatusDto] })
  @ValidateNested({ each: true })
  @Type(() => ImportSheetStatusDto)
  sheets: ImportSheetStatusDto[] = [];

  @ApiProperty({ type: [ImportRowErrorDto] })
  @ValidateNested({ each: true })
  @Type(() => ImportRowErrorDto)
  errors: ImportRowErrorDto[] = [];
  @ApiProperty({
    type: ImportImagesDto,
    nullable: true,
    description: 'null when no row asked for a photo.',
  })
  images: ImportImagesDto | null;
}
