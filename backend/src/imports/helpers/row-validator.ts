import type { RowError } from '../engine/import-sheet-handler.interface';

/** The values a spreadsheet shows in a cell it could not compute. */
const EXCEL_ERRORS = new Set([
  '#N/A',
  '#REF!',
  '#VALUE!',
  '#DIV/0!',
  '#NAME?',
  '#NUM!',
  '#NULL!',
]);

export interface ParsedImportRowData {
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
}

export function normalizeText(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value).trim();
}

/**
 * The error of a row whose mapped cells hold an Excel error. It keeps every
 * mapped value, so a retry neither defaults nor forgets another field.
 */
export function findExcelError(
  mapped: Record<string, unknown>,
): RowError | undefined {
  const field = Object.keys(mapped).find((key) =>
    EXCEL_ERRORS.has(normalizeText(mapped[key])),
  );
  if (!field) {
    return undefined;
  }

  // Nothing a password cell holds is ever repeated back.
  const shown =
    field === 'password' ? '' : ` (${normalizeText(mapped[field])})`;

  return {
    errorCode: 'INVALID_CELL',
    message: `La celda tiene un error de Excel${shown}. Corrígelo para importar la fila.`,
    field,
    mappedData: { ...mapped },
  };
}

export function normalizeLookupKey(value: string): string {
  return normalizeText(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCategoryName(value: string): string {
  return normalizeLookupKey(value);
}

export function toTitleCase(value: string): string {
  return normalizeText(value)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The accepted shapes of a written number, each with its thousands separator:
 * dots, commas or spaces in groups of three, or none. What is left after
 * removing it holds at most one dot or comma, the decimal one.
 */
const NUMBER_SHAPES: ReadonlyArray<[shape: RegExp, thousands: RegExp]> = [
  [/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/, /\./g],
  [/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/, /,/g],
  [/^[1-9]\d{0,2}(?:\s\d{3})+(?:[.,]\d+)?$/, /\s/g],
  [/^\d+(?:[.,]\d+)?$/, /(?!)/],
];

/**
 * A numeric cell keeps its value. Text may wrap one number in words or symbols
 * (`$ 1.500`, `10 unidades`); anything else is `null`, never a guess.
 */
export function parseDecimal(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  const [, prefix, body, suffix] =
    /^(\D*)(\d(?:[\s\S]*\d)?)(\D*)$/.exec(normalizeText(value)) ?? [];
  // A mark glued before the digits (`.5`), or a sign (`1500-`) or a scale
  // (`25 mil`, `10K`) after them.
  if (
    body === undefined ||
    /[.,]$/.test(prefix) ||
    /-|^\s*(?:k|mil|mill[oó]n(?:es)?)(?![a-z])/i.test(suffix)
  ) {
    return null;
  }

  const match = NUMBER_SHAPES.find(([shape]) => shape.test(body));
  if (!match) {
    return null;
  }

  const parsed = Number(body.replace(match[1], '').replace(',', '.'));
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return prefix.includes('-') ? -parsed : parsed;
}

export function parseInteger(value: unknown): number | null {
  const decimal = parseDecimal(value);

  if (decimal === null || !Number.isInteger(decimal)) {
    return null;
  }

  return decimal;
}

export function buildGeneratedSku(index: number): string {
  return `IMP-${String(index).padStart(3, '0')}`;
}
