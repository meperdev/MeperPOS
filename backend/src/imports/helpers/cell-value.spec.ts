import * as ExcelJS from 'exceljs';
import { readCell, readPercentCell } from './cell-value';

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

describe('readPercentCell', () => {
  async function read(value: number, numFmt: string) {
    const source = new ExcelJS.Workbook();
    const cell = source.addWorksheet('Productos').getCell('A1');
    cell.value = value;
    cell.numFmt = numFmt;
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(await source.xlsx.writeBuffer());
    return readPercentCell(loaded.worksheets[0].getCell('A1'));
  }

  // Excel multiplies by 100 to show these.
  it.each(['0%', '0.00%', '0 %', '0.0\\ %', '#,##0.0%;-#,##0.0%', '\\\\0%'])(
    'reads the percentage of the format %s',
    async (numFmt) => {
      await expect(read(0.19, numFmt)).resolves.toBe(19);
    },
  );

  // A literal sign: Excel shows the number as it is.
  it.each(['0"%"', '0_%'])(
    'keeps the number under the format %s',
    async (numFmt) => {
      await expect(read(0.5, numFmt)).resolves.toBe(0.5);
    },
  );
});
