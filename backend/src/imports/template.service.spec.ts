import * as ExcelJS from 'exceljs';
import {
  TemplateService,
  buildTemplateDefinitions,
  SHEET_DISPLAY_NAMES,
} from './template.service';

function readRow(cells: { value: ExcelJS.CellValue }[]): string[] {
  return cells.map((cell) => String(cell.value ?? ''));
}

function readAllRowsText(worksheet: ExcelJS.Worksheet): string {
  const parts: string[] = [];
  for (let rowNumber = 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    for (let col = 1; col <= row.cellCount; col += 1) {
      parts.push(String(row.getCell(col).value ?? ''));
    }
  }
  return parts.join(' ');
}

function readHeaderRow(worksheet: ExcelJS.Worksheet, count: number): string[] {
  const row = worksheet.getRow(1);
  const cells: { value: ExcelJS.CellValue }[] = [];
  for (let i = 1; i <= count; i += 1) {
    cells.push({ value: row.getCell(i).value });
  }
  return readRow(cells);
}

describe('TemplateService', () => {
  let service: TemplateService;

  beforeEach(() => {
    service = new TemplateService();
  });

  describe('buildTemplateDefinitions', () => {
    it('defines the four entity sheets in the required order', () => {
      const defs = buildTemplateDefinitions();
      expect(defs.map((def) => def.sheetName)).toEqual([
        'Productos',
        'Clientes',
        'Proveedores',
        'Usuarios',
      ]);
      expect(defs.map((def) => def.sheetId)).toEqual([
        'productos',
        'clientes',
        'proveedores',
        'usuarios',
      ]);
    });

    it('marks the required columns per entity', () => {
      const defs = buildTemplateDefinitions();
      const productos = defs.find((def) => def.sheetId === 'productos')!;
      expect(productos.requiredKeys).toEqual(['name', 'salePrice', 'stock']);

      const clientes = defs.find((def) => def.sheetId === 'clientes')!;
      expect(clientes.requiredKeys).toEqual([
        'name',
        'documentType',
        'documentNumber',
      ]);

      const proveedores = defs.find((def) => def.sheetId === 'proveedores')!;
      expect(proveedores.requiredKeys).toEqual(['name', 'documentNumber']);

      const usuarios = defs.find((def) => def.sheetId === 'usuarios')!;
      expect(usuarios.requiredKeys).toEqual(['email', 'password']);
    });

    it('exposes a display header for every column', () => {
      const defs = buildTemplateDefinitions();
      for (const def of defs) {
        const columns = def.columns;
        expect(columns.length).toBeGreaterThan(0);
        for (const column of columns) {
          expect(column.header.length).toBeGreaterThan(0);
          expect(column.key.length).toBeGreaterThan(0);
        }
      }
      expect(SHEET_DISPLAY_NAMES.productos).toBe('Productos');
    });
  });

  describe('buildWorkbook', () => {
    it('builds a workbook with the four entity sheets plus Instrucciones', () => {
      const workbook = service.buildWorkbook();
      expect(workbook.worksheets.map((ws) => ws.name)).toEqual([
        'Productos',
        'Clientes',
        'Proveedores',
        'Usuarios',
        'Instrucciones',
      ]);
    });

    it('marks required columns with an asterisk in the Productos header row', () => {
      const workbook = service.buildWorkbook();
      const productos = workbook.getWorksheet('Productos')!;
      const def = buildTemplateDefinitions().find(
        (item) => item.sheetId === 'productos',
      )!;
      const headers = readHeaderRow(productos, def.columns.length);

      expect(headers[0]).toBe('Nombre *');
      const salePriceIndex = def.columns.findIndex(
        (col) => col.key === 'salePrice',
      );
      expect(headers[salePriceIndex]).toBe('Precio Venta *');
      const stockIndex = def.columns.findIndex((col) => col.key === 'stock');
      expect(headers[stockIndex]).toBe('Stock *');
      const skuIndex = def.columns.findIndex((col) => col.key === 'sku');
      expect(headers[skuIndex]).toBe('SKU');
    });

    it('leaves only the header row on each entity sheet', async () => {
      const buffer = await service.buildWorkbook().xlsx.writeBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer);

      for (const { sheetName } of buildTemplateDefinitions()) {
        expect(workbook.getWorksheet(sheetName)!.actualRowCount).toBe(1);
      }
    });

    it('shows one example line per sheet in Instrucciones, without a usable password', () => {
      const text = readAllRowsText(
        service.buildWorkbook().getWorksheet('Instrucciones')!,
      );

      expect(text).toContain('Productos - Ejemplo: Nombre: Ejemplo; ');
      expect(text).toContain('Clientes - Ejemplo: Nombre: Ejemplo; ');
      expect(text).toContain('Proveedores - Ejemplo: Nombre: Ejemplo; ');
      expect(text).toContain('Usuarios - Ejemplo: Email: ejemplo@correo.com; ');
      // The example line leaves the password out: nothing there to copy.
      expect(text).not.toContain('Contraseña: (');
      expect(text).toContain(
        'Usuarios - La contraseña debe tener mínimo 10 caracteres y no ser una contraseña común.',
      );
      expect(text).not.toContain('ContrasenaSegura123');
    });

    it('formats the Productos SKU and barcode columns as text', async () => {
      const buffer = await service.buildWorkbook().xlsx.writeBuffer();
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer);
      const productos = workbook.getWorksheet('Productos')!;
      const keys = buildTemplateDefinitions()
        .find((item) => item.sheetId === 'productos')!
        .columns.map((column) => column.key);

      for (const key of ['sku', 'barcode']) {
        const column = keys.indexOf(key) + 1;
        expect(productos.getColumn(column).numFmt).toBe('@');
        expect(productos.getRow(2).getCell(column).numFmt).toBe('@');
      }
      expect(
        productos.getColumn(keys.indexOf('salePrice') + 1).numFmt,
      ).toBeUndefined();
    });

    it('lists required columns, example rows and retry guidance in Instrucciones', () => {
      const workbook = service.buildWorkbook();
      const instrucciones = workbook.getWorksheet('Instrucciones')!;
      const text = readAllRowsText(instrucciones);
      expect(text.toLowerCase()).toContain('columna requerida');
      expect(text.toLowerCase()).toContain('reintentar');
      expect(text.toLowerCase()).toContain('productos - columnas requeridas');
    });
  });
});
