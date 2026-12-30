import { Injectable } from '@nestjs/common';
import { Prisma, ProductType, type Category } from '@prisma/client';
import type {
  ImportSheetHandler,
  ParsedFileRow,
  RowError,
  RowOutcome,
  SheetRowContext,
  ValidationResult,
} from '../import-sheet-handler.interface';
import { DuplicateTracker } from '../duplicate-tracker';
import type { CatalogProduct, ProductCatalog } from '../product-catalog';
import type { PlannedUpdate, Refused } from '../product-update';
import {
  detectColumns,
  DISPLAY_HEADERS,
  mapRawRow,
  type SheetColumnDetectionResult,
} from '../../helpers/column-detector';
import {
  buildGeneratedSku,
  findExcelError,
  normalizeCategoryName,
  normalizeLookupKey,
  normalizeText,
  parseDecimal,
  parseInteger,
  toTitleCase,
} from '../../helpers/row-validator';
import { findDtoError } from '../../helpers/dto-check';
import { clashMessage, type KeyOwner } from '../../helpers/evidence';
import { lookupLabel, valueLabels } from '../../helpers/labels';
import {
  ProductsService,
  type ProductBatchChange,
  type ProductFieldChange,
} from '../../../products/products.service';
import {
  CreateProductDto,
  UpdateProductDto,
} from '../../../products/dto/product.dto';
import { tracksStock } from '../../../products/product-type.logic';
import { DianTaxCode } from '../../../common/utils/tax.util';

/** Fields the UI exposes for inline editing of a product row. */
export const PRODUCT_EDITABLE_FIELDS = [
  'name',
  'sku',
  'barcode',
  'category',
  'salePrice',
  'costPrice',
  'stock',
  'minStock',
  'taxRate',
  'description',
  'type',
  'tracksStock',
  'taxCode',
];

const TYPE_LABELS = valueLabels<ProductType>({
  PRODUCT: ['Producto'],
  SERVICE: ['Servicio'],
});

const YES_NO_LABELS = valueLabels<'yes' | 'no'>({
  yes: ['Sí', 'true', '1', 'x'],
  no: ['false', '0'],
});

/** Normalized product import data after {@link parseProductRow}. */
export interface ParsedProductData {
  name: string;
  sku: string;
  barcode?: string;
  category: string;
  salePrice: number;
  costPrice: number;
  stock: number;
  minStock: number;
  taxRate: number;
  taxRateProvided: boolean;
  description?: string;
  costInferred: boolean;
  skuGenerated: boolean;
  type: ProductType;
  tracksStock: boolean;
  taxCode?: DianTaxCode;
  /** The `Imagen` cell; never part of what creates the product. */
  image?: string;
}

/** `7.70E+12` or `7,70E+12`: a code a spreadsheet rounded to a number. */
const SCIENTIFIC_NOTATION = /^\d+([.,]\d+)?E\+\d+$/i;

export type ParseProductRowResult =
  | {
      kind: 'error';
      errorCode: string;
      message: string;
      field?: string;
      mappedData: Record<string, unknown>;
    }
  | { kind: 'ok'; data: ParsedProductData };

const refused = (
  errorCode: string,
  field: string,
  message: string,
): Refused => ({ errorCode, message, field });

const isRefused = (value: unknown): value is Refused =>
  typeof value === 'object' && value !== null && 'errorCode' in value;

/*
 * The rule of each cell. Creating and updating read them alike; they differ in
 * what an empty cell means, which is for each parser to say.
 */

/** A leading apostrophe is how a spreadsheet marks text; it is not the code. */
const barcodeText = (cell: unknown) => normalizeText(cell).replace(/^'/, '');

function readBarcode(cell: unknown): string | Refused {
  const barcode = barcodeText(cell);
  return SCIENTIFIC_NOTATION.test(barcode)
    ? refused(
        'INVALID_BARCODE',
        'barcode',
        'Está en notación científica y perdió dígitos. Escribe el código completo en una celda con formato de texto.',
      )
    : barcode;
}

/** The message of a cell that holds nothing to read. */
const missing = (cell: unknown, message: string, otherwise: string) =>
  normalizeText(cell) ? otherwise : message;

function readSalePrice(cell: unknown): number | Refused {
  const price = parseDecimal(cell);
  if (price !== null && price > 0) return price;
  return refused(
    'INVALID_PRICE',
    'salePrice',
    price === null
      ? missing(
          cell,
          'Falta el precio. Escribe un número mayor que 0, por ejemplo 25000.',
          'No es un número claro. Escríbelo completo, por ejemplo 25000.',
        )
      : 'Debe ser mayor que 0. Escribe el precio, por ejemplo 25000.',
  );
}

const NEGATIVE = 'No puede ser negativo. Escribe 0 o más.';

function readType(written: string): ProductType | Refused {
  return (
    lookupLabel(TYPE_LABELS, written) ??
    refused(
      'INVALID_FIELD',
      'type',
      'No es un tipo de producto. Escribe Producto o Servicio.',
    )
  );
}

function readTracking(written: string): 'yes' | 'no' | Refused {
  return (
    lookupLabel(YES_NO_LABELS, written) ??
    refused('INVALID_FIELD', 'tracksStock', 'No se entiende. Escribe Sí o No.')
  );
}

function readStock(cell: unknown): number | Refused {
  const stock = parseInteger(cell);
  if (stock !== null && stock >= 0) return stock;
  return refused(
    'INVALID_STOCK',
    'stock',
    stock === null
      ? missing(
          cell,
          'Falta la cantidad. Escribe un número entero, por ejemplo 10, o 0 si no hay.',
          'No es un número entero. Escribe las unidades sin decimales, por ejemplo 10.',
        )
      : NEGATIVE,
  );
}

function readCostPrice(cell: unknown): number | Refused {
  const cost = parseDecimal(cell);
  if (cost !== null && cost >= 0) return cost;
  return refused(
    'INVALID_COST_PRICE',
    'costPrice',
    cost === null
      ? 'No es un número claro. Escríbelo completo, por ejemplo 18000.'
      : NEGATIVE,
  );
}

function readMinStock(cell: unknown): number | Refused {
  const minStock = parseInteger(cell);
  if (minStock !== null && minStock >= 0) return minStock;
  return refused(
    'INVALID_MIN_STOCK',
    'minStock',
    minStock === null
      ? 'No es un número entero. Escribe las unidades sin decimales, por ejemplo 5.'
      : NEGATIVE,
  );
}

function readTaxRate(cell: unknown): number | Refused {
  const rate = parseDecimal(cell);
  return rate === null || rate < 0 || rate > 100
    ? refused(
        'INVALID_TAX_RATE',
        'taxRate',
        'Escribe un porcentaje entre 0 y 100, por ejemplo 19.',
      )
    : rate;
}

/** A tribute code needs a tax; an unknown `rate` is the stored product's. */
function readTaxCode(
  written: string,
  rate: number | undefined,
): DianTaxCode | Refused {
  const taxCode = Object.values(DianTaxCode).find(
    (code) => code === written.toUpperCase(),
  );
  if (taxCode && rate !== 0) return taxCode;
  return refused(
    'INVALID_FIELD',
    'taxCode',
    taxCode
      ? 'Un código de impuesto necesita un impuesto mayor que 0. Escribe el impuesto o borra el código.'
      : 'No es un código de impuesto. Escribe IVA, INC o ICA.',
  );
}

/**
 * Pure, field-keyed row parser for the Productos sheet. Given the mapped cells
 * (field name -> raw string or number) it applies the current product import semantics:
 * a generated SKU when absent, an inferred cost price, defaulted min-stock and
 * tax rate, and the same numeric parsing helpers as the product-only importer.
 */
export function parseProductRow(
  mapped: Record<string, unknown>,
  rowIndex: number,
): ParseProductRowResult {
  // A bad photo address never stops the row, an Excel error included.
  const { image, ...cells } = mapped;
  const excelError = findExcelError(cells);
  if (excelError) {
    return { kind: 'error', ...excelError, mappedData: { ...mapped } };
  }
  const fail = (error: Refused): ParseProductRowResult => ({
    kind: 'error',
    ...error,
    mappedData: { ...mapped },
  });

  const name = normalizeText(mapped.name);
  if (!name) {
    return fail(
      refused(
        'EMPTY_NAME',
        'name',
        'Falta el nombre. Escribe cómo se llama el producto.',
      ),
    );
  }

  let sku = normalizeText(mapped.sku);
  const skuGenerated = !sku;
  if (skuGenerated) {
    sku = buildGeneratedSku(rowIndex - 1);
  }

  const barcode = readBarcode(mapped.barcode);
  if (isRefused(barcode)) return fail(barcode);

  const salePrice = readSalePrice(mapped.salePrice);
  if (isRefused(salePrice)) return fail(salePrice);

  const writtenType = normalizeText(mapped.type);
  const type = writtenType ? readType(writtenType) : ProductType.PRODUCT;
  if (isRefused(type)) return fail(type);

  const writtenTracking = normalizeText(mapped.tracksStock);
  const tracking = writtenTracking ? readTracking(writtenTracking) : 'yes';
  if (isRefused(tracking)) return fail(tracking);

  // A service is never tracked: the same rule ProductsService applies.
  const tracked = tracksStock({ type, tracksStock: tracking === 'yes' });
  const stock =
    !tracked && !normalizeText(mapped.stock) ? 0 : readStock(mapped.stock);
  if (!tracked && (parseInteger(mapped.stock) ?? 0) > 0) {
    return fail(
      refused(
        'INVALID_STOCK',
        'stock',
        'Un servicio o un producto sin inventario no lleva stock. Deja la celda vacía o escribe 0.',
      ),
    );
  }
  if (isRefused(stock)) return fail(stock);

  const costInferred = !normalizeText(mapped.costPrice);
  const costPrice = costInferred ? salePrice : readCostPrice(mapped.costPrice);
  if (isRefused(costPrice)) return fail(costPrice);

  const minStock = normalizeText(mapped.minStock)
    ? readMinStock(mapped.minStock)
    : 0;
  if (isRefused(minStock)) return fail(minStock);

  const taxRateProvided = normalizeText(mapped.taxRate).length > 0;
  const taxRate = taxRateProvided ? readTaxRate(mapped.taxRate) : 0;
  if (isRefused(taxRate)) return fail(taxRate);

  const writtenTaxCode = normalizeText(mapped.taxCode);
  const taxCode = writtenTaxCode
    ? readTaxCode(writtenTaxCode, taxRate)
    : undefined;
  if (isRefused(taxCode)) return fail(taxCode);

  return {
    kind: 'ok',
    data: {
      name,
      sku,
      barcode: barcode || undefined,
      category: normalizeText(mapped.category) || 'General',
      salePrice,
      costPrice,
      stock,
      minStock,
      taxRate,
      taxRateProvided,
      description: normalizeText(mapped.description) || undefined,
      costInferred,
      skuGenerated,
      type,
      tracksStock: tracked,
      taxCode,
      image: normalizeText(image) || undefined,
    },
  };
}

/**
 * What a row writes on a product that exists: only its written cells, and
 * never a default.
 */
export interface WrittenProductRow {
  fields: ProductFieldChange;
  category?: string;
  quantity?: number;
  /** A stock cell that is no quantity: it matters only when stock changes. */
  stockError?: Refused;
  /** Read to say they are not changed. */
  sku?: string;
  type?: ProductType;
  tracksStock?: boolean;
  /** The photo address, whatever it says. */
  image?: string;
  error?: Refused;
}

export function parseWrittenRow(
  mapped: Record<string, unknown>,
): WrittenProductRow {
  const row: WrittenProductRow = { fields: {} };
  const { fields } = row;
  const written = (field: string) => normalizeText(mapped[field]);
  const excelError = (cells: Record<string, unknown>): Refused | undefined => {
    const found = findExcelError(cells);
    if (!found) return undefined;
    const { mappedData, ...error } = found;
    return error;
  };

  const { stock, image, ...others } = mapped;
  if (normalizeText(image)) row.image = normalizeText(image);
  if (normalizeText(stock)) {
    const quantity = excelError({ stock }) ?? readStock(stock);
    if (isRefused(quantity)) row.stockError = quantity;
    else row.quantity = quantity;
  }

  const fail = (error: Refused) => ({ ...row, error });
  const damaged = excelError(others);
  if (damaged) return fail(damaged);

  if (written('name')) fields.name = written('name');
  if (written('description')) fields.description = written('description');
  if (written('category')) row.category = written('category');
  if (written('sku')) row.sku = written('sku');

  const barcode = readBarcode(mapped.barcode);
  if (isRefused(barcode)) return fail(barcode);
  if (barcode) fields.barcode = barcode;

  if (written('salePrice')) {
    const price = readSalePrice(mapped.salePrice);
    if (isRefused(price)) return fail(price);
    fields.salePrice = price;
  }
  if (written('type')) {
    const type = readType(written('type'));
    if (isRefused(type)) return fail(type);
    row.type = type;
  }
  if (written('tracksStock')) {
    const tracking = readTracking(written('tracksStock'));
    if (isRefused(tracking)) return fail(tracking);
    row.tracksStock = tracking === 'yes';
  }
  if (written('costPrice')) {
    const cost = readCostPrice(mapped.costPrice);
    if (isRefused(cost)) return fail(cost);
    fields.costPrice = cost;
  }
  if (written('minStock')) {
    const minStock = readMinStock(mapped.minStock);
    if (isRefused(minStock)) return fail(minStock);
    fields.minStock = minStock;
  }
  if (written('taxRate')) {
    const rate = readTaxRate(mapped.taxRate);
    if (isRefused(rate)) return fail(rate);
    fields.taxRate = rate;
    // A written 0 removes the tax.
    fields.taxable = rate > 0;
  }
  if (written('taxCode')) {
    const taxCode = readTaxCode(written('taxCode'), fields.taxRate);
    if (isRefused(taxCode)) return fail(taxCode);
    fields.taxCode = taxCode;
  }

  const invalid = findDtoError(UpdateProductDto, fields, mapped);
  if (invalid) {
    const { mappedData, ...error } = invalid;
    return fail(error);
  }
  return row;
}

/** What a row sends to `ProductsService.create`, all but its category. */
function toProductInput(data: ParsedProductData) {
  const taxable = data.taxRateProvided && data.taxRate > 0;
  return {
    name: data.name,
    sku: data.sku,
    barcode: data.barcode,
    description: data.description,
    costPrice: data.costPrice,
    salePrice: data.salePrice,
    taxable,
    taxRate: taxable ? data.taxRate : 0,
    taxCode: data.taxCode,
    type: data.type,
    tracksStock: data.tracksStock,
    stock: data.stock,
    minStock: data.minStock,
  };
}

/**
 * Self-contained, unit-testable handler for the Productos sheet. It preserves
 * the current product import semantics — sku/barcode org-unique duplicate
 * detection and category auto-create — without wiring the full product-only
 * pipeline onto it (that rewire is the final slice).
 *
 * The handler is meant to be instantiated once per import job so the in-file
 * duplicate trackers and the category cache stay job-scoped.
 */
@Injectable()
export class ProductHandler implements ImportSheetHandler {
  readonly sheetId = 'productos';
  readonly requiredFields = ['name', 'salePrice', 'stock'];
  readonly editableFields = PRODUCT_EDITABLE_FIELDS;

  /** SKUs of the rows of this file that create a product. */
  private readonly skuTracker = new DuplicateTracker();
  /** Which row holds each barcode and each existing product of this file. */
  private readonly barcodeRows = new Map<string, Required<KeyOwner>>();
  private readonly productRows = new Map<
    string,
    Required<KeyOwner> & { sku: string; barcode: string }
  >();
  private readonly categoriesByNormalizedName = new Map<string, Category>();
  private nextNumber = 1;

  constructor(private readonly productsService: ProductsService) {}

  detectColumns(headers: string[]): SheetColumnDetectionResult {
    return detectColumns(this.sheetId, headers);
  }

  validateRow(row: ParsedFileRow, ctx: SheetRowContext): ValidationResult {
    const mapped = mapRawRow(this.sheetId, row.rawData);
    const code = (text: string) =>
      findExcelError({ code: text }) || SCIENTIFIC_NOTATION.test(text)
        ? ''
        : text;
    const writtenSku = code(normalizeText(mapped.sku));
    const writtenBarcode = code(barcodeText(mapped.barcode));
    const found = ctx.catalog?.match(writtenSku, writtenBarcode);

    if (found && 'conflict' in found) {
      return this.refuse(
        refused('MATCH_CONFLICT', found.field, found.conflict),
        mapped,
      );
    }
    if (found) return this.validateExisting(row.rowIndex, mapped, found, ctx);

    const parsed = parseProductRow(mapped, row.rowIndex);
    if (parsed.kind === 'error') {
      const { kind, mappedData, ...error } = parsed;
      return this.refuse(this.explainMissing(error, row), mappedData);
    }

    const data = parsed.data;
    const catalog = ctx.catalog;
    // Importing a file without codes twice must not copy the catalogue.
    if (data.skuGenerated && !data.barcode && catalog?.hasName(data.name)) {
      return this.refuse(
        refused(
          'DUPLICATE_NAME',
          'sku',
          `Ya existe un producto llamado «${data.name}». Escribe su SKU para actualizarlo, o uno nuevo si es otro producto.`,
        ),
        mapped,
      );
    }

    if (data.skuGenerated) data.sku = this.nextFreeSku(catalog);
    const skuKey = normalizeLookupKey(data.sku);
    const barcodeKey = data.barcode ? normalizeLookupKey(data.barcode) : '';

    const skuOwner = this.skuTracker.ownerOf(skuKey);
    if (skuOwner) {
      return this.refuse(this.duplicateSku(data.sku, skuOwner), mapped);
    }
    const barcodeOwner = this.barcodeOwner(barcodeKey, row.rowIndex);
    if (barcodeOwner) {
      return this.refuse(
        this.duplicateBarcode(data.barcode!, barcodeOwner),
        mapped,
      );
    }

    // The category is resolved when the row is created, so it has no id yet.
    const invalid = findDtoError(
      CreateProductDto,
      toProductInput(data),
      { ...mapped },
      ['categoryId'],
    );
    if (invalid) {
      return { ok: false, error: invalid };
    }

    const owner = { row: row.rowIndex, name: data.name };
    this.skuTracker.register(skuKey, owner);
    if (barcodeKey) {
      this.barcodeRows.set(barcodeKey, owner);
    }

    return { ok: true, data: { ...data }, source: mapped };
  }

  /** A row of a product that exists: what it writes, and only once per file. */
  private validateExisting(
    rowIndex: number,
    mapped: Record<string, unknown>,
    { product, by }: { product: CatalogProduct; by: 'sku' | 'barcode' },
    ctx: SheetRowContext,
  ): ValidationResult {
    const written = parseWrittenRow(mapped);
    const barcode = written.fields.barcode ?? '';
    const barcodeKey = normalizeLookupKey(barcode);
    const reject = (error: Refused) =>
      this.refuse({ ...error, existing: true }, mapped);

    const createdSinceRun = !!ctx.foundByRun && !ctx.foundByRun.has(product.id);
    const owner = this.productRows.get(product.id);
    if (createdSinceRun || (owner && owner.row !== rowIndex)) {
      // The code this row found its product by, as it wrote it.
      const code =
        by === 'sku' ? normalizeText(mapped.sku) : barcodeText(mapped.barcode);
      const holder = owner ?? { name: product.name };
      // Two rows of one product may name it by different codes.
      if (owner && owner[by] !== code) {
        return reject(
          refused(
            by === 'sku' ? 'DUPLICATE_SKU' : 'DUPLICATE_BARCODE',
            by,
            `Este producto ya está en la fila ${owner.row} (${owner.name}).`,
          ),
        );
      }
      return reject(
        by === 'sku'
          ? this.duplicateSku(code, holder)
          : this.duplicateBarcode(code, holder),
      );
    }
    const barcodeOwner = this.barcodeOwner(barcodeKey, rowIndex);
    if (barcodeOwner) {
      return reject(this.duplicateBarcode(barcode, barcodeOwner));
    }

    const holder = { row: rowIndex, name: product.name };
    this.productRows.set(product.id, {
      ...holder,
      sku: normalizeText(mapped.sku),
      barcode: barcodeText(mapped.barcode),
    });
    if (barcodeKey) {
      this.barcodeRows.set(barcodeKey, holder);
    }
    return { ok: true, cells: { ...mapped }, match: { product, written } };
  }

  private refuse(
    error: Refused & Pick<RowError, 'existing'>,
    mappedData: Record<string, unknown>,
  ): { ok: false; error: RowError } {
    return { ok: false, error: { ...error, mappedData: { ...mappedData } } };
  }

  /** In a price list, a row that matches nothing lacks whole columns. */
  private explainMissing(error: Refused, row: ParsedFileRow): Refused {
    const missing = this.detectColumns(
      Object.keys(row.rawData),
    ).missingRequiredFields;
    if (!missing.includes(error.field ?? '')) return error;
    const columns = missing.map((field) => `«${DISPLAY_HEADERS[field]}»`);
    return {
      ...error,
      message: `No existe un producto con este código. Para crearlo falta: ${columns.join(', ')}.`,
    };
  }

  private duplicateSku(sku: string, owner: KeyOwner): Refused {
    return refused(
      'DUPLICATE_SKU',
      'sku',
      clashMessage('El SKU', sku, owner, 'del producto'),
    );
  }

  private duplicateBarcode(barcode: string, owner: KeyOwner): Refused {
    return refused(
      'DUPLICATE_BARCODE',
      'barcode',
      clashMessage('El código de barras', barcode, owner, 'del producto'),
    );
  }

  /** The other row of this file that holds a barcode. */
  private barcodeOwner(key: string, rowIndex: number) {
    const owner = this.barcodeRows.get(key);
    return owner?.row === rowIndex ? undefined : owner;
  }

  /** The first `IMP-` number neither stored nor used by this file. */
  private nextFreeSku(catalog?: ProductCatalog): string {
    for (;;) {
      const sku = buildGeneratedSku(this.nextNumber);
      if (
        !catalog?.isSkuTaken(sku) &&
        !this.skuTracker.isDuplicate(normalizeLookupKey(sku))
      ) {
        return sku;
      }
      this.nextNumber += 1;
    }
  }

  releaseRow(data: Record<string, unknown>): void {
    const { sku, barcode } = data as unknown as ParsedProductData;
    this.skuTracker.release(normalizeLookupKey(sku));
    if (barcode) {
      this.barcodeRows.delete(normalizeLookupKey(barcode));
    }
    // A freed number is the next one again.
    this.nextNumber = 1;
  }

  /** A planned update as the service takes it, its category resolved. */
  async toChange(
    { change, categoryName }: PlannedUpdate,
    ctx: SheetRowContext,
  ): Promise<ProductBatchChange> {
    if (!categoryName) return change;
    const category = await this.resolveCategory(categoryName, ctx);
    return { ...change, fields: { ...change.fields, categoryId: category.id } };
  }

  async createRow(
    data: Record<string, unknown>,
    ctx: SheetRowContext,
  ): Promise<RowOutcome> {
    const { category, input } = await this.toCreation(data, ctx);
    const created = await this.productsService.create(
      input,
      ctx.userId,
      ctx.organizationId,
    );
    const url = data.image as string | undefined;
    return url
      ? { category, photo: { productId: created.id, url } }
      : { category };
  }

  async createBatch(
    rows: Record<string, unknown>[],
    ctx: SheetRowContext,
  ): Promise<RowOutcome[]> {
    // One after the other: rows that name a new category must find it.
    const creations: Array<Awaited<ReturnType<ProductHandler['toCreation']>>> =
      [];
    for (const data of rows) {
      creations.push(await this.toCreation(data, ctx));
    }
    const ids = await this.productsService.createBatch(
      creations.map(({ input }) => input),
      ctx.userId,
      ctx.organizationId,
    );
    return creations.map(({ category }, index) => {
      const url = rows[index].image as string | undefined;
      return url
        ? { category, photo: { productId: ids[index], url } }
        : { category };
    });
  }

  /** What a row asks `ProductsService` for, with its category resolved. */
  private async toCreation(
    data: Record<string, unknown>,
    ctx: SheetRowContext,
  ) {
    const parsed = data as unknown as ParsedProductData;
    const category = await this.resolveCategory(parsed.category, ctx);
    return {
      category,
      input: { ...toProductInput(parsed), categoryId: category.id },
    };
  }

  /**
   * The category `createRow` would give each row, and what it would create or
   * reactivate, from one read of the organization's categories.
   */
  async planCreation(
    rows: Record<string, unknown>[],
    ctx: SheetRowContext,
  ): Promise<RowOutcome[]> {
    const existing = await ctx.prisma.category.findMany({
      where: { organizationId: ctx.organizationId },
      select: {
        id: true,
        name: true,
        active: true,
        taxable: true,
        defaultTaxRate: true,
        defaultTaxCode: true,
      },
    });
    const byName = new Map(
      existing.map((category) => [category.name.toLowerCase(), category]),
    );
    const planned = new Map<string, Category>();

    return rows.map((data) => {
      const name = (data as unknown as ParsedProductData).category;
      const cached = planned.get(normalizeCategoryName(name));
      if (cached) return { category: cached };

      const displayName = toTitleCase(name) || 'General';
      const found =
        byName.get(normalizeText(name).toLowerCase()) ??
        existing.find((category) => category.name === displayName);
      const category = (found ?? {
        name: displayName,
        taxable: false,
      }) as Category;
      // `createRow` reactivates only the category it finds by the name read.
      if (!found) {
        ctx.onCategoryChange?.('CATEGORY_CREATED', category.name);
      } else if (
        !found.active &&
        found.name.toLowerCase() === normalizeText(name).toLowerCase()
      ) {
        ctx.onCategoryChange?.('CATEGORY_REACTIVATED', category.name);
      }
      planned.set(normalizeCategoryName(category.name), category);
      return { category };
    });
  }

  private async reactivate(
    id: string,
    ctx: SheetRowContext,
  ): Promise<Category> {
    const updated = await ctx.prisma.category.update({
      where: { id },
      data: { active: true },
    });
    ctx.onCategoryChange?.('CATEGORY_REACTIVATED', updated.name);
    return updated;
  }

  private async resolveCategory(
    categoryName: string,
    ctx: SheetRowContext,
  ): Promise<Category> {
    const normalized = normalizeCategoryName(categoryName || 'General');
    const cached = this.categoriesByNormalizedName.get(normalized);

    if (cached) {
      if (!cached.active) {
        const updated = await this.reactivate(cached.id, ctx);
        this.categoriesByNormalizedName.set(
          normalizeCategoryName(updated.name),
          updated,
        );
        return updated;
      }
      return cached;
    }

    const existing = await ctx.prisma.category.findFirst({
      where: {
        organizationId: ctx.organizationId,
        name: {
          equals: normalizeText(categoryName),
          mode: 'insensitive',
        },
      },
    });

    if (existing) {
      if (!existing.active) {
        const updated = await this.reactivate(existing.id, ctx);
        this.categoriesByNormalizedName.set(
          normalizeCategoryName(updated.name),
          updated,
        );
        return updated;
      }

      this.categoriesByNormalizedName.set(
        normalizeCategoryName(existing.name),
        existing,
      );
      return existing;
    }

    const displayName = toTitleCase(categoryName || 'General') || 'General';

    try {
      const createdCategory = await ctx.prisma.category.create({
        data: {
          name: displayName,
          organizationId: ctx.organizationId,
        },
      });
      this.categoriesByNormalizedName.set(
        normalizeCategoryName(createdCategory.name),
        createdCategory,
      );
      ctx.onCategoryChange?.('CATEGORY_CREATED', createdCategory.name);
      return createdCategory;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const fallback = await ctx.prisma.category.findFirst({
          where: {
            organizationId: ctx.organizationId,
            name: {
              equals: displayName,
              mode: 'insensitive',
            },
          },
        });

        if (fallback) {
          this.categoriesByNormalizedName.set(
            normalizeCategoryName(fallback.name),
            fallback,
          );
          return fallback;
        }
      }

      throw error;
    }
  }
}
