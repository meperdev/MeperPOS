import * as ExcelJS from 'exceljs';
import { readWorksheet } from './worksheet-reader';

/** The last row of a spreadsheet. */
const LAST_ROW = 1_048_576;

async function roundTrip(
  fill: (worksheet: ExcelJS.Worksheet) => void,
): Promise<ExcelJS.Worksheet> {
  const source = new ExcelJS.Workbook();
  fill(source.addWorksheet('Productos'));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await source.xlsx.writeBuffer());
  return workbook.worksheets[0];
}

describe('readWorksheet', () => {
  it('reads only the rows in the file and the columns with a header', async () => {
    const worksheet = await roundTrip((sheet) => {
      sheet.addRow(['Nombre', '', 'Stock']);
      sheet.addRow(['Pan', 'sin encabezado', 1]);
      sheet.getCell('A5').value = 'Leche';
      sheet.getCell('XFD9').value = 'celda suelta';
      sheet.getCell(`C${LAST_ROW}`).value = 3;
    });

    const parsed = readWorksheet(worksheet);

    expect(parsed).toEqual({
      headers: ['Nombre', 'Stock'],
      rows: [
        { rowIndex: 2, rawData: { Nombre: 'Pan', Stock: 1 } },
        { rowIndex: 5, rawData: { Nombre: 'Leche', Stock: '' } },
        { rowIndex: LAST_ROW, rawData: { Nombre: '', Stock: 3 } },
      ],
    });
    // Nothing between the real rows was created.
    for (const rowNumber of [3, 4, 10, 500_000, LAST_ROW - 1]) {
      expect(worksheet.findRow(rowNumber)).toBeUndefined();
    }
  });

  it('answers null for a sheet with no columns', async () => {
    expect(readWorksheet(await roundTrip(() => undefined))).toBeNull();
  });
});
