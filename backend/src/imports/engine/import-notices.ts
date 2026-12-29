import type { Category } from '@prisma/client';
import { toPublicImageUrl } from '../../cloudinary/image-source';
import { resolveEffectiveTaxRate } from '../../common/utils/tax.util';
import { describeColumns } from '../helpers/column-detector';
import type { CategoryChange, SheetId } from './import-sheet-handler.interface';

export type ImportNoticeCode =
  | 'UNKNOWN_COLUMNS'
  | 'DUPLICATE_COLUMNS'
  | 'DISABLED_COLUMNS'
  | 'NOT_UPDATED_FIELDS'
  | 'INVALID_IMAGE_URL'
  | CategoryChange
  | 'TAX_INHERITED'
  | 'COST_INFERRED'
  | 'SKU_GENERATED';

/** Something a sheet ignored or assumed, aggregated over its rows. */
export interface ImportNotice {
  code: ImportNoticeCode;
  message: string;
  /** Rows affected, or number of columns or categories. */
  count: number;
  /** First Excel row numbers; empty when the notice is about columns. */
  rows: number[];
  /** Column headers or category names. */
  items: string[];
}

const NOTICE_ORDER: ImportNoticeCode[] = [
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
];
const MAX_NOTICE_ROWS = 5;
const MAX_NOTICE_ITEMS = 20;

interface NoticeData {
  rows: Set<number>;
  items: string[];
}

/**
 * The notices of one sheet: what its columns leave out, known from the header
 * row, and what its rows assume, added row by row as they are created (or, in
 * a preview, would be).
 */
export class SheetNotices {
  private readonly entries = new Map<ImportNoticeCode, NoticeData>();
  private readonly assumedRowIndexes = new Set<number>();
  private readonly taxRates = new Set<number>();
  private readonly columnsInUse: string[] = [];

  /** `disabledFields` belong to a business module that is turned off. */
  constructor(
    sheetId: SheetId,
    headers: string[],
    disabledFields?: ReadonlySet<string>,
  ) {
    for (const { header, field, usedInstead } of describeColumns(
      sheetId,
      headers,
    )) {
      // A repeated column of a disabled field is disabled too, not repeated.
      const fieldOfColumn =
        field ?? describeColumns(sheetId, [header])[0].field;
      if (fieldOfColumn && disabledFields?.has(fieldOfColumn)) {
        this.entry('DISABLED_COLUMNS').items.push(header);
      } else if (usedInstead !== undefined) {
        this.entry('DUPLICATE_COLUMNS').items.push(header);
        this.columnsInUse.push(usedInstead);
      } else if (field === null) {
        this.entry('UNKNOWN_COLUMNS').items.push(header);
      }
    }
  }

  /** Rows that carry at least one assumed value. */
  get assumedRows(): number {
    return this.assumedRowIndexes.size;
  }

  /** Columns of an existing product's row that an update never changes. */
  addNotUpdated(rowIndex: number, columns: string[]): void {
    if (columns.length === 0) return;
    const { rows, items } = this.entry('NOT_UPDATED_FIELDS');
    rows.add(rowIndex);
    items.push(...columns.filter((column) => !items.includes(column)));
  }

  /** A photo address that will not be used; the row is imported without it. */
  addImage(rowIndex: number, address: string | undefined): void {
    if (address && !toPublicImageUrl(address)) {
      this.entry('INVALID_IMAGE_URL').rows.add(rowIndex);
    }
  }

  addCategory(change: CategoryChange, name: string): void {
    const { items } = this.entry(change);
    if (!items.includes(name)) items.push(name);
  }

  /** Records what a created row took for granted. */
  addRow(
    rowIndex: number,
    data: Record<string, unknown>,
    category?: Category,
  ): void {
    if (data.skuGenerated) this.assume('SKU_GENERATED', rowIndex);
    if (data.costInferred) this.assume('COST_INFERRED', rowIndex);
    this.addImage(rowIndex, data.image as string | undefined);
    if (!category) return;

    for (const change of [
      'CATEGORY_CREATED',
      'CATEGORY_REACTIVATED',
    ] as const) {
      if (this.entries.get(change)?.items.includes(category.name)) {
        this.assume(change, rowIndex);
      }
    }

    // A row without tax of its own is sold with the one of its category.
    const rate = data.taxRate
      ? 0
      : resolveEffectiveTaxRate({ taxable: false }, category);
    if (rate > 0) {
      this.taxRates.add(rate);
      const { items } = this.assume('TAX_INHERITED', rowIndex);
      if (!items.includes(category.name)) items.push(category.name);
    }
  }

  toNotices(): ImportNotice[] {
    return NOTICE_ORDER.flatMap((code) => {
      const entry = this.entries.get(code);
      if (!entry) return [];
      const rows = [...entry.rows].sort((a, b) => a - b);
      const isRowNotice =
        code === 'NOT_UPDATED_FIELDS' ||
        code === 'INVALID_IMAGE_URL' ||
        code === 'TAX_INHERITED' ||
        code === 'COST_INFERRED' ||
        code === 'SKU_GENERATED';
      const count = isRowNotice ? rows.length : entry.items.length;
      return [
        {
          code,
          message: this.describe(code, count, entry.items),
          count,
          rows: rows.slice(0, MAX_NOTICE_ROWS),
          items: entry.items.slice(0, MAX_NOTICE_ITEMS),
        },
      ];
    });
  }

  private entry(code: ImportNoticeCode): NoticeData {
    let entry = this.entries.get(code);
    if (!entry) {
      entry = { rows: new Set(), items: [] };
      this.entries.set(code, entry);
    }
    return entry;
  }

  private assume(code: ImportNoticeCode, rowIndex: number): NoticeData {
    const entry = this.entry(code);
    entry.rows.add(rowIndex);
    this.assumedRowIndexes.add(rowIndex);
    return entry;
  }

  private describe(
    code: ImportNoticeCode,
    count: number,
    items: string[],
  ): string {
    const one = count === 1;
    const listed = (values: string[]) =>
      values.length > MAX_NOTICE_ITEMS
        ? `${values.slice(0, MAX_NOTICE_ITEMS).join(', ')} y ${values.length - MAX_NOTICE_ITEMS} más`
        : values.join(', ');
    const quoted = () => listed(items.map((item) => `«${item}»`));
    const products = one ? '1 producto' : `${count} productos`;

    switch (code) {
      case 'UNKNOWN_COLUMNS':
        return one
          ? `Se ignora una columna que el importador no reconoce: ${quoted()}.`
          : `Se ignoran ${count} columnas que el importador no reconoce: ${quoted()}.`;
      case 'DUPLICATE_COLUMNS':
        return `Hay columnas repetidas para un mismo dato: ${items
          .slice(0, MAX_NOTICE_ITEMS)
          .map(
            (header, index) =>
              `se usa «${this.columnsInUse[index]}» y se ignora «${header}»`,
          )
          .join('; ')}.`;
      case 'DISABLED_COLUMNS':
        // The vehicles module is the only one that takes columns out.
        return `El módulo de vehículos está desactivado: ${one ? 'se ignora la columna' : 'se ignoran las columnas'} ${quoted()}.`;
      case 'NOT_UPDATED_FIELDS':
        return `En ${products} que ya ${one ? 'existe' : 'existen'} no se cambia lo escrito en ${quoted()}: el SKU, el tipo y el manejo de inventario no se actualizan.`;
      case 'INVALID_IMAGE_URL':
        return `${products} con una dirección de foto no válida: esa foto no se carga. Debe ser una dirección https:// pública.`;
      case 'CATEGORY_CREATED':
        return one
          ? `Categoría nueva que se crea: ${listed(items)}.`
          : `Categorías nuevas que se crean: ${listed(items)}.`;
      case 'CATEGORY_REACTIVATED':
        return one
          ? `Categoría inactiva que vuelve a quedar activa: ${listed(items)}.`
          : `Categorías inactivas que vuelven a quedar activas: ${listed(items)}.`;
      case 'TAX_INHERITED': {
        const rates = [...this.taxRates]
          .sort((a, b) => a - b)
          .map((rate) => `${String(rate).replace('.', ',')} %`)
          .join(', ');
        return `${products} sin impuesto en el archivo ${one ? 'queda' : 'quedan'} con el impuesto de su categoría (${rates}).`;
      }
      case 'COST_INFERRED':
        return `${products} sin precio de costo: se toma el precio de venta como costo.`;
      case 'SKU_GENERATED':
        return `${products} sin SKU: se ${one ? 'le' : 'les'} genera uno automático.`;
    }
  }
}
