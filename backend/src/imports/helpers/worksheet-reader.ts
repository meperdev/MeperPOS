import type * as ExcelJS from 'exceljs';
import type { ParsedFileRow } from '../engine/import-sheet-handler.interface';
import { cellToString, codeCellToString, readCell } from './cell-value';
import { isProductCodeHeader } from './column-detector';

export interface ParsedWorksheet {
  headers: string[];
  rows: ParsedFileRow[];
}

/**
 * The header row and the data rows of a worksheet, shared by both importers.
 * `null` when the sheet has no columns at all.
 */
export function readWorksheet(
  worksheet: ExcelJS.Worksheet,
): ParsedWorksheet | null {
  const headerRow = worksheet.getRow(1);
  if (Math.max(headerRow.cellCount, worksheet.columnCount) === 0) {
    return null;
  }

  const columns: Array<{ number: number; header: string }> = [];
  headerRow.eachCell((cell, number) => {
    const header = cellToString(cell);
    if (header) {
      columns.push({ number, header });
    }
  });

  const rows: ParsedFileRow[] = [];
  // Only the rows in the file: walking up to `rowCount` would create every
  // row below a stray cell.
  worksheet.eachRow((row, rowIndex) => {
    if (rowIndex === 1) {
      return;
    }

    const rawData: ParsedFileRow['rawData'] = {};
    let hasValues = false;

    for (const { number, header } of columns) {
      const cell = row.getCell(number);
      const value = isProductCodeHeader(header)
        ? codeCellToString(cell)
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
