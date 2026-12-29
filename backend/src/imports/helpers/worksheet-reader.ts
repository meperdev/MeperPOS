import type * as ExcelJS from 'exceljs';
import type { ParsedFileRow } from '../engine/import-sheet-handler.interface';
import {
  cellToString,
  codeCellToString,
  readCell,
  readPercentCell,
} from './cell-value';
import { isProductCodeHeader, isProductTaxHeader } from './column-detector';

export interface ParsedWorksheet {
  headers: string[];
  rows: ParsedFileRow[];
}

/** A worksheet with nothing written in it, such as Excel's own `Hoja2`. */
export function isBlankWorksheet(worksheet: ExcelJS.Worksheet): boolean {
  let blank = true;
  worksheet.eachRow((row) => {
    row.eachCell((cell) => {
      if (cellToString(cell) !== '') blank = false;
    });
  });
  return blank;
}

/**
 * The header row and the data rows of a worksheet, shared by both importers.
 * `null` when the sheet has no columns at all. `nameColumn` replaces a header
 * before anything else sees it.
 */
export function readWorksheet(
  worksheet: ExcelJS.Worksheet,
  nameColumn?: (header: string, column: number) => string,
): ParsedWorksheet | null {
  const headerRow = worksheet.getRow(1);
  if (Math.max(headerRow.cellCount, worksheet.columnCount) === 0) {
    return null;
  }

  const columns: Array<{ number: number; header: string }> = [];
  headerRow.eachCell((cell, number) => {
    const header = cellToString(cell);
    if (header) {
      columns.push({ number, header: nameColumn?.(header, number) ?? header });
    }
  });

  // Of two columns with the same header, the first one is read.
  const read = columns.filter(
    ({ header }, index) =>
      columns.findIndex((column) => column.header === header) === index,
  );

  const rows: ParsedFileRow[] = [];
  // Only the rows in the file: walking up to `rowCount` would create every
  // row below a stray cell.
  worksheet.eachRow((row, rowIndex) => {
    if (rowIndex === 1) {
      return;
    }

    const rawData: ParsedFileRow['rawData'] = {};
    let hasValues = false;

    for (const { number, header } of read) {
      const cell = row.getCell(number);
      const value = isProductCodeHeader(header)
        ? codeCellToString(cell)
        : isProductTaxHeader(header)
          ? readPercentCell(cell)
          : readCell(cell);
      rawData[header] = value;
      if (value !== '') {
        hasValues = true;
      }
    }

    if (hasValues) {
      rows.push({ rowIndex, rawData });
    }
  });

  return { headers: columns.map(({ header }) => header), rows };
}
