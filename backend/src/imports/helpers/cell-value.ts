import * as ExcelJS from 'exceljs';

/** A number format made only of zeros pads the number to that many digits. */
const ZERO_PADDING_FORMAT = /^0+$/;
/** The format a spreadsheet gives to `7.70E+12` read from a CSV file. */
const SCIENTIFIC_FORMAT = /^0(?:\.(0+))?E\+0+$/i;
/** From here a spreadsheet shows a whole number in scientific notation. */
const SCIENTIFIC_FROM = 1e11;

/**
 * Quoted text and padding of a number format: a `%` there is literal. ExcelJS
 * drops the backslash of an escape when it loads a file, so `0\%` reads as `0%`.
 */
const FORMAT_LITERALS = /"[^"]*"|[_*]./g;

/** The text of a spreadsheet cell, shared by both importers. */
export function cellToString(cell: ExcelJS.Cell): string {
  return valueToString(cellValue(cell));
}

/**
 * A data cell: a number stays a number, so nothing reads its decimal point as
 * a thousands separator; anything else is its text.
 */
export function readCell(cell: ExcelJS.Cell): string | number {
  const value = cellValue(cell);
  return typeof value === 'number' ? value : valueToString(value);
}

/**
 * A percentage cell: a `%` in its number format means 19% is stored as 0.19,
 * so it reads as 19. Anything else reads like {@link readCell}.
 */
export function readPercentCell(cell: ExcelJS.Cell): string | number {
  const value = readCell(cell);
  const isPercentage = (cell.numFmt ?? '')
    .replace(FORMAT_LITERALS, '')
    .includes('%');
  return typeof value === 'number' && isPercentage
    ? Number((value * 100).toPrecision(12))
    : value;
}

/**
 * The text of a cell that holds a SKU or a barcode. A whole number under a
 * zero-only format (`0000000000000`) keeps the zeros the file shows. One that
 * holds no more digits than its scientific format shows was rounded, and reads
 * as `7.70E+12` so nobody takes it for a whole code.
 */
export function codeCellToString(cell: ExcelJS.Cell): string {
  return valueToString(cellValue(cell), cell.numFmt);
}

/**
 * The value of a cell; for a formula, its cached result (`cell.value` drops a
 * result of 0, false or empty text, `cell.result` keeps it) and for a
 * hyperlink, the value under the link.
 */
function cellValue(cell: ExcelJS.Cell): ExcelJS.CellValue {
  const source = cell.master;
  if (source.type === ExcelJS.ValueType.Formula) {
    return source.result as ExcelJS.CellValue;
  }
  return source.type === ExcelJS.ValueType.Hyperlink
    ? (source.value as ExcelJS.CellHyperlinkValue).text
    : source.value;
}

function valueToString(value: ExcelJS.CellValue, numFmt?: string): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (value instanceof Date) {
    // ExcelJS reads an error under a date format as an invalid date.
    return Number.isNaN(value.getTime()) ? '#N/A' : value.toISOString();
  }

  if (typeof value === 'string') {
    return value.trim();
  }

  if (typeof value === 'number') {
    const text = String(value);
    const scientific = SCIENTIFIC_FORMAT.exec(numFmt ?? '');
    if (scientific && value >= SCIENTIFIC_FROM) {
      const shown = value.toExponential(scientific[1]?.length ?? 0);
      return Number(shown) === value ? shown.toUpperCase() : text;
    }
    return numFmt &&
      ZERO_PADDING_FORMAT.test(numFmt) &&
      Number.isSafeInteger(value) &&
      value >= 0
      ? text.padStart(numFmt.length, '0')
      : text;
  }

  if (typeof value === 'boolean') {
    return String(value);
  }

  if ('error' in value) {
    return value.error;
  }

  if ('richText' in value) {
    return value.richText
      .map((entry) => entry?.text ?? '')
      .join('')
      .trim();
  }

  return '';
}
