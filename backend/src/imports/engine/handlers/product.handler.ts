import { Injectable } from '@nestjs/common';
import { Prisma, ProductType, type Category } from '@prisma/client';
import type {
  ImportSheetHandler,
  ParsedFileRow,
  RowOutcome,
  SheetRowContext,
  ValidationResult,
} from '../import-sheet-handler.interface';
import { DuplicateTracker } from '../duplicate-tracker';
import {
  detectColumns,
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
import { lookupLabel, valueLabels } from '../../helpers/labels';
import { ProductsService } from '../../../products/products.service';
import { CreateProductDto } from '../../../products/dto/product.dto';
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
  const excelError = findExcelError(mapped);
  if (excelError) {
    return { kind: 'error', ...excelError };
  }

  const name = normalizeText(mapped.name);

  if (!name) {
    return {
      kind: 'error',
      errorCode: 'EMPTY_NAME',
      message: 'Nombre de producto requerido',
      field: 'name',
      mappedData: { ...mapped },
    };
  }

  let sku = normalizeText(mapped.sku);
  const skuGenerated = !sku;
  if (skuGenerated) {
    sku = buildGeneratedSku(rowIndex - 1);
  }

  // A leading apostrophe is how a spreadsheet marks text; it is not the code.
  const barcode = normalizeText(mapped.barcode).replace(/^'/, '');
  if (SCIENTIFIC_NOTATION.test(barcode)) {
    return {
      kind: 'error',
      errorCode: 'INVALID_BARCODE',
      message:
        'El código de barras está en notación científica y perdió dígitos. Escribe el código completo en una celda con formato de texto.',
      field: 'barcode',
      mappedData: { ...mapped },
    };
  }

  const salePrice = parseDecimal(mapped.salePrice);
  if (salePrice === null || salePrice <= 0) {
    return {
      kind: 'error',
      errorCode: 'INVALID_PRICE',
      message: 'Precio de venta inválido',
      field: 'salePrice',
      mappedData: { ...mapped },
    };
  }

  const writtenType = normalizeText(mapped.type);
  const type = writtenType
    ? lookupLabel(TYPE_LABELS, writtenType)
    : ProductType.PRODUCT;
  if (!type) {
    return {
      kind: 'error',
      errorCode: 'INVALID_FIELD',
      message: 'Tipo de producto inválido. Usa Producto o Servicio',
      field: 'type',
      mappedData: { ...mapped },
    };
  }

  const writtenTracking = normalizeText(mapped.tracksStock);
  const tracking = writtenTracking
    ? lookupLabel(YES_NO_LABELS, writtenTracking)
    : 'yes';
  if (!tracking) {
    return {
      kind: 'error',
      errorCode: 'INVALID_FIELD',
      message: '«Maneja Inventario» debe ser Sí o No',
      field: 'tracksStock',
      mappedData: { ...mapped },
    };
  }

  // A service is never tracked: the same rule ProductsService applies.
  const tracked = tracksStock({ type, tracksStock: tracking === 'yes' });
  const stock =
    !tracked && !normalizeText(mapped.stock) ? 0 : parseInteger(mapped.stock);
  if (stock !== null && stock > 0 && !tracked) {
    return {
      kind: 'error',
      errorCode: 'INVALID_STOCK',
      message:
        'Un servicio o un producto sin inventario no lleva stock. Deja la celda vacía o escribe 0',
      field: 'stock',
      mappedData: { ...mapped },
    };
  }
  if (stock === null || stock < 0) {
    return {
      kind: 'error',
      errorCode: 'INVALID_STOCK',
      message: 'Stock inválido. Debe ser un número entero mayor o igual a 0',
      field: 'stock',
      mappedData: { ...mapped },
    };
  }

  let costInferred = false;
  let costPrice = parseDecimal(mapped.costPrice);

  if (!normalizeText(mapped.costPrice)) {
    costInferred = true;
    costPrice = salePrice;
  }

  if (costPrice === null || costPrice < 0) {
    return {
      kind: 'error',
      errorCode: 'INVALID_COST_PRICE',
      message: 'Precio de costo inválido',
      field: 'costPrice',
      mappedData: { ...mapped },
    };
  }

  let minStock = parseInteger(mapped.minStock);
  if (!normalizeText(mapped.minStock)) {
    minStock = 0;
  }

  if (minStock === null || minStock < 0) {
    return {
      kind: 'error',
      errorCode: 'INVALID_MIN_STOCK',
      message:
        'Stock mínimo inválido. Debe ser un número entero mayor o igual a 0',
      field: 'minStock',
      mappedData: { ...mapped },
    };
  }

  const taxRateProvided = normalizeText(mapped.taxRate).length > 0;
  let taxRate = parseDecimal(mapped.taxRate);
  if (!taxRateProvided) {
    taxRate = 0;
  }

  if (taxRate === null || taxRate < 0 || taxRate > 100) {
    return {
      kind: 'error',
      errorCode: 'INVALID_TAX_RATE',
      message: 'Impuesto inválido',
      field: 'taxRate',
      mappedData: { ...mapped },
    };
  }

  const writtenTaxCode = normalizeText(mapped.taxCode).toUpperCase();
  const taxCode = Object.values(DianTaxCode).find(
    (code) => code === writtenTaxCode,
  );
  if (writtenTaxCode && (!taxCode || taxRate === 0)) {
    return {
      kind: 'error',
      errorCode: 'INVALID_FIELD',
      message: taxCode
        ? 'El código de impuesto necesita un impuesto mayor que 0'
        : 'Código de impuesto inválido. Usa IVA, INC o ICA',
      field: 'taxCode',
      mappedData: { ...mapped },
    };
  }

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
    },
  };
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

  private readonly skuTracker = new DuplicateTracker();
  private readonly barcodeTracker = new DuplicateTracker();
  private readonly categoriesByNormalizedName = new Map<string, Category>();
  private seededExisting = false;

  constructor(private readonly productsService: ProductsService) {}

  detectColumns(headers: string[]): SheetColumnDetectionResult {
    return detectColumns(this.sheetId, headers);
  }

  validateRow(row: ParsedFileRow, ctx: SheetRowContext): ValidationResult {
    const mapped = mapRawRow(this.sheetId, row.rawData);
    const parsed = parseProductRow(mapped, row.rowIndex);

    if (parsed.kind === 'error') {
      return {
        ok: false,
        error: {
          errorCode: parsed.errorCode,
          message: parsed.message,
          field: parsed.field,
          mappedData: parsed.mappedData,
        },
      };
    }

    // Seed the sku tracker with the organization's existing skus on first use.
    // Barcodes are tracked for same-file duplicates only; barcode collisions
    // against the database are caught by `ProductsService.create`.
    if (!this.seededExisting) {
      for (const key of ctx.existingKeys) {
        this.skuTracker.seed(key);
      }
      this.seededExisting = true;
    }

    const data = parsed.data;
    const skuKey = normalizeLookupKey(data.sku);
    const barcodeKey = data.barcode ? normalizeLookupKey(data.barcode) : '';

    if (this.skuTracker.isDuplicate(skuKey)) {
      return this.duplicateError('DUPLICATE_SKU', 'SKU duplicado', 'sku', data);
    }

    if (barcodeKey && this.barcodeTracker.isDuplicate(barcodeKey)) {
      return this.duplicateError(
        'DUPLICATE_BARCODE',
        'Código de barras duplicado',
        'barcode',
        data,
      );
    }

    // The category is resolved when the row is created, so it has no id yet.
    const invalid = findDtoError(
      CreateProductDto,
      toProductInput(data),
      { ...data },
      ['categoryId'],
    );
    if (invalid) {
      return { ok: false, error: invalid };
    }

    this.skuTracker.register(skuKey);
    if (barcodeKey) {
      this.barcodeTracker.register(barcodeKey);
    }
    ctx.existingKeys.add(skuKey);

    return { ok: true, data: { ...data } };
  }

  releaseRow(data: Record<string, unknown>): void {
    const { sku, barcode } = data as unknown as ParsedProductData;
    this.skuTracker.release(normalizeLookupKey(sku));
    if (barcode) {
      this.barcodeTracker.release(normalizeLookupKey(barcode));
    }
  }

  async createRow(
    data: Record<string, unknown>,
    ctx: SheetRowContext,
  ): Promise<RowOutcome> {
    const { category, input } = await this.toCreation(data, ctx);
    await this.productsService.create(input, ctx.userId, ctx.organizationId);
    return { category };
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
    await this.productsService.createBatch(
      creations.map(({ input }) => input),
      ctx.userId,
      ctx.organizationId,
    );
    return creations.map(({ category }) => ({ category }));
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

  private duplicateError(
    errorCode: string,
    message: string,
    field: string,
    data: ParsedProductData,
  ): {
    ok: false;
    error: {
      errorCode: string;
      message: string;
      field: string;
      mappedData: Record<string, unknown>;
    };
  } {
    return {
      ok: false,
      error: {
        errorCode,
        message,
        field,
        mappedData: { ...data },
      },
    };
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
