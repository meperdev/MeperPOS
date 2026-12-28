import type * as ExcelJS from 'exceljs';

/** A number format made only of zeros pads the number to that many digits. */
const ZERO_PADDING_FORMAT = /^0+$/;
/** The format a spreadsheet gives to `7.70E+12` read from a CSV file. */
const SCIENTIFIC_FORMAT = /^0(?:\.(0+))?E\+0+$/i;
/** From here a spreadsheet shows a whole number in scientific notation. */
const SCIENTIFIC_FROM = 1e11;

/** The text of a spreadsheet cell, shared by both importers. */
export function cellToString(cell: ExcelJS.Cell): string {
  return valueToString(cell.value);
}

/**
 * The text of a cell that holds a SKU or a barcode. A whole number under a
 * zero-only format (`0000000000000`) keeps the zeros the file shows. One that
 * holds no more digits than its scientific format shows was rounded, and reads
 * as `7.70E+12` so nobody takes it for a whole code.
 */
export function codeCellToString(cell: ExcelJS.Cell): string {
  return valueToString(cell.value, cell.numFmt);
}

function valueToString(value: ExcelJS.CellValue, numFmt?: string): string {
  if (value === null || value === undefined) {
    return '';
  }

  if (value instanceof Date) {
    return value.toISOString();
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

  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }

    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((entry) => entry?.text ?? '')
        .join('')
        .trim();
    }

    if ('result' in value) {
      return valueToString(value.result as ExcelJS.CellValue, numFmt);
    }
  }

  return String(value).trim();
}
