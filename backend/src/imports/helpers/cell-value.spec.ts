import * as ExcelJS from 'exceljs';
import { readCell } from './cell-value';

describe('readCell', () => {
  // A file from a spreadsheet keeps the number under the link; the ExcelJS
  // writer cannot produce one, so the cell is built as a load leaves it.
  it('keeps the number of a numeric cell that carries a hyperlink', () => {
    const cell = new ExcelJS.Workbook().addWorksheet('Productos').getCell('A1');
    cell.value = {
      text: 2.375,
      hyperlink: 'https://example.com',
    } as unknown as ExcelJS.CellValue;

    expect(readCell(cell)).toBe(2.375);
  });
});
