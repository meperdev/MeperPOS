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

  // ExcelJS turns that error into an invalid date, which used to throw and
  // refuse the whole file.
  it('reads the error of a formula under a date format as an error', async () => {
    const source = new ExcelJS.Workbook();
    const cell = source.addWorksheet('Productos').getCell('A1');
    cell.value = {
      formula: 'B9',
      result: { error: '#N/A' },
    } as ExcelJS.CellFormulaValue;
    cell.numFmt = 'dd/mm/yyyy';
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(await source.xlsx.writeBuffer());

    expect(readCell(loaded.worksheets[0].getCell('A1'))).toBe('#N/A');
  });
});
