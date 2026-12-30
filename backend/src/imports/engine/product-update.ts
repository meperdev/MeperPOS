import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ProductChangeRejected,
  resolveProductChange,
  type ProductBatchChange,
  type ProductBatchStock,
  type ProductRefusal,
} from '../../products/products.service';
import { tracksStock } from '../../products/product-type.logic';
import { toPublicImageUrl } from '../../cloudinary/image-source';
import { DISPLAY_HEADERS } from '../helpers/column-detector';
import { normalizeCategoryName } from '../helpers/row-validator';
import {
  IMPORT_STOCK_CHOICES,
  type ImportBlockedRowDto,
  type ImportExistingChangeDto,
  type ImportExistingDto,
} from '../dto/import.dto';
import type { CatalogProduct, ImportSite } from './product-catalog';
import type { WrittenProductRow } from './handlers/product.handler';

/** A file row whose product already exists. */
export interface ExistingRow {
  product: CatalogProduct;
  written: WrittenProductRow;
}

/** A row refused, without the cells it came from. */
export interface Refused {
  errorCode: string;
  message: string;
  field?: string;
}

/** What updating a row would do. */
export interface PlannedUpdate {
  change: ProductBatchChange;
  /** Set when the file names another category; resolved when applied. */
  categoryName?: string;
  /** Fields that differ from what is stored, stock aside. */
  changedFields: string[];
  /** Columns that say something an update never changes. */
  notUpdated: string[];
  /** Units it would add to the site, or take from it. */
  stockDelta: number;
}

const MAX_BLOCKED = 100;
const MAX_CHANGES = 20;
const MAX_NEW_CATEGORIES = 20;

const REFUSALS: Record<ProductRefusal, Refused> = {
  MISSING: {
    errorCode: 'INACTIVE_PRODUCT',
    message:
      'El producto está desactivado o ya no existe: no se actualiza ni se reactiva.',
  },
  CATEGORY: {
    errorCode: 'IMPORT_ROW_FAILED',
    message: 'La categoría ya no existe. Vuelve a importar la fila.',
    field: 'category',
  },
  BARCODE: {
    errorCode: 'DUPLICATE_BARCODE',
    message:
      'Otro producto ya tiene este código de barras. Escribe uno distinto.',
    field: 'barcode',
  },
  TAX: {
    errorCode: 'INVALID_FIELD',
    message:
      'Un código de impuesto necesita un impuesto mayor que 0. Escribe el impuesto o borra el código.',
    field: 'taxCode',
  },
  PROMOTION: {
    errorCode: 'INVALID_PRICE',
    message:
      'No es compatible con la promoción activa del producto. Cambia o quita la promoción primero.',
    field: 'salePrice',
  },
  UNTRACKED: {
    errorCode: 'INVALID_STOCK',
    message:
      'Un servicio o un producto sin inventario no lleva stock. Deja la celda vacía o escribe 0.',
    field: 'stock',
  },
  RESERVED: {
    errorCode: 'STOCK_BELOW_RESERVED',
    message:
      'Quedaría por debajo de las unidades reservadas del producto. Escribe una cantidad mayor.',
    field: 'stock',
  },
};

export function describeRefusal(error: ProductChangeRejected): Refused {
  return REFUSALS[error.refusal];
}

/** What one row would do to its product at one site, or why it cannot. */
export function planUpdate(
  { product, written }: ExistingRow,
  mode: ProductBatchStock['mode'],
  site?: ImportSite,
): PlannedUpdate | { error: Refused } {
  if (!product.active) {
    return {
      error: {
        errorCode: 'INACTIVE_PRODUCT',
        message: `«${product.name}» está desactivado: no se actualiza ni se reactiva.`,
      },
    };
  }
  const error =
    written.error ?? (mode === 'keep' ? undefined : written.stockError);
  if (error) return { error };
  if (mode !== 'keep' && written.quantity !== undefined && !site) {
    return {
      error: {
        errorCode: 'INVALID_STOCK',
        message: 'No se eligió la sede donde aplicar el stock.',
        field: 'stock',
      },
    };
  }

  const balance = product.locationStocks.find(
    (row) => row.locationId === site?.id,
  );
  let resolved: ReturnType<typeof resolveProductChange>;
  try {
    resolved = resolveProductChange(product, written.fields, {
      mode,
      quantity: written.quantity,
      balance,
    });
  } catch (refusal) {
    if (!(refusal instanceof ProductChangeRejected)) throw refusal;
    if (refusal.refusal === 'RESERVED' && balance?.reservedStock) {
      return {
        error: {
          ...REFUSALS.RESERVED,
          message: `En «${site!.name}» hay ${balance.reservedStock} unidades reservadas: el stock no puede quedar en menos.`,
        },
      };
    }
    return { error: describeRefusal(refusal) };
  }

  const categoryName =
    written.category &&
    normalizeCategoryName(written.category) !==
      normalizeCategoryName(product.category?.name ?? '')
      ? written.category
      : undefined;
  const changedFields: string[] = [
    ...new Set(
      resolved.changed.map((field) =>
        field === 'taxable' ? 'taxRate' : field,
      ),
    ),
    ...(categoryName ? ['category'] : []),
  ];
  const notUpdated = [
    written.sku !== undefined && written.sku !== product.sku && 'sku',
    written.type !== undefined && written.type !== product.type && 'type',
    written.tracksStock !== undefined &&
      written.tracksStock !== product.tracksStock &&
      'tracksStock',
  ].flatMap((field) => (field ? [DISPLAY_HEADERS[field]] : []));

  return {
    change: {
      id: product.id,
      fields: written.fields,
      quantity: written.quantity,
    },
    categoryName,
    changedFields,
    notUpdated,
    stockDelta: resolved.stockDelta,
  };
}

/** A field as the preview shows it, stored or as the file leaves it. */
function shown(
  product: CatalogProduct,
  written: WrittenProductRow,
  field: string,
): { before: string; after: string } {
  const { fields } = written;
  const text = (value: unknown) =>
    value instanceof Prisma.Decimal
      ? String(Number(value))
      : String(value ?? '');
  if (field === 'taxRate') {
    const before = product.taxable ? Number(product.taxRate) : 0;
    return { before: String(before), after: String(fields.taxRate ?? before) };
  }
  const key = field as keyof typeof fields & keyof CatalogProduct;
  return { before: text(product[key]), after: text(fields[key]) };
}

/**
 * What the file would do to the products it already holds, with each stock
 * choice at the default site. `categories` are the names a row's category
 * resolves to, in the order of `rows`.
 */
export function summarizeExisting(
  rows: Array<{ rowIndex: number; match: ExistingRow }>,
  sites: ImportSite[],
  categories: string[],
  newCategories: string[],
): ImportExistingDto {
  const summary: ImportExistingDto = {
    matched: rows.length,
    withChanges: 0,
    changesByField: { keep: {}, add: {}, replace: {} },
    withStock: 0,
    withImage: { total: 0, alreadyHave: 0 },
    blocked: [],
    blockedCount: { keep: 0, add: 0, replace: 0 },
    willUpdate: { keep: 0, add: 0, replace: 0 },
    newCategories: newCategories.slice(0, MAX_NEW_CATEGORIES),
    sites,
    changes: [],
  };
  const defaultSite = sites.find((site) => site.isDefault) ?? sites[0];
  /** Rows listed so far that change with each site and choice. */
  const listed = new Map<string, number>();

  rows.forEach(({ rowIndex, match }, index) => {
    const { product, written } = match;
    const quantity = tracksStock(product) ? written.quantity : undefined;
    if (quantity !== undefined) summary.withStock += 1;

    // One entry per refusal, with the choices that meet it.
    const refusals: ImportBlockedRowDto[] = [];
    let plan: PlannedUpdate | undefined;
    for (const choice of IMPORT_STOCK_CHOICES) {
      const result = planUpdate(match, choice, defaultSite);
      if ('error' in result) {
        const { errorCode, message, field } = result.error;
        summary.blockedCount[choice] += 1;
        const same = refusals.find(
          (entry) => entry.code === errorCode && entry.message === message,
        );
        if (same) same.choices.push(choice);
        else {
          refusals.push({
            row: rowIndex,
            code: errorCode,
            message,
            ...(field ? { field } : {}),
            choices: [choice],
          });
        }
        continue;
      }
      const byField = summary.changesByField[choice];
      for (const field of result.changedFields) {
        byField[field] = (byField[field] ?? 0) + 1;
      }
      // The fields it changes are the same with every choice.
      if (choice === 'keep') plan = result;
      if (result.changedFields.length > 0 || result.stockDelta !== 0) {
        summary.willUpdate[choice] += 1;
      }
    }
    summary.blocked.push(
      ...refusals.slice(0, MAX_BLOCKED - summary.blocked.length),
    );
    if (!plan) return;

    if (written.image && toPublicImageUrl(written.image)) {
      summary.withImage.total += 1;
      if (product.imageUrl) summary.withImage.alreadyHave += 1;
    }
    if (plan.changedFields.length > 0) summary.withChanges += 1;
    // Told here, per site: a replace can fail at one site and not another.
    const choices: ImportExistingChangeDto['choices'] = {};
    let wanted = false;
    for (const site of sites) {
      choices[site.id] = IMPORT_STOCK_CHOICES.filter((choice) => {
        const result = planUpdate(match, choice, site);
        return (
          !('error' in result) &&
          (result.changedFields.length > 0 || result.stockDelta !== 0)
        );
      });
      for (const choice of choices[site.id]) {
        const key = `${site.id} ${choice}`;
        const count = listed.get(key) ?? 0;
        if (count < MAX_CHANGES) wanted = true;
        listed.set(key, count + 1);
      }
    }
    if (wanted) {
      summary.changes.push({
        choices,
        row: rowIndex,
        name: product.name,
        sku: product.sku,
        fields: plan.changedFields.map((field) => ({
          field,
          ...(field === 'category'
            ? {
                before: product.category?.name ?? '',
                after: categories[index],
              }
            : shown(product, written, field)),
        })),
        ...(quantity !== undefined
          ? {
              stock: {
                file: quantity,
                current: Object.fromEntries(
                  sites.map((site) => [
                    site.id,
                    product.locationStocks.find(
                      (row) => row.locationId === site.id,
                    )?.stock ?? 0,
                  ]),
                ),
              },
            }
          : {}),
      });
    }
  });

  return summary;
}

/**
 * Whether a failed write is known to have stored nothing: the service refused
 * it, or the database answered with an error. A lost connection (P1xxx), a
 * transaction that expired (P2028: its commit may have reached the database)
 * or anything else leaves it unknown, and the row must not be applied again.
 */
export function isCertainRollback(error: unknown): boolean {
  return (
    error instanceof HttpException ||
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      !error.code.startsWith('P1') &&
      error.code !== 'P2028')
  );
}
