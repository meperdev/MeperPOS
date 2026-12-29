import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import type { SheetId } from './engine/import-sheet-handler.interface';
import {
  DISPLAY_HEADERS,
  SHEET_COLUMN_ALIASES,
  SHEET_REQUIRED_FIELDS,
} from './helpers/column-detector';
import { PASSWORD_MIN_LENGTH } from '../common/validators/password.policy';

/** Human readable name of each importable sheet used on the template. */
export const SHEET_DISPLAY_NAMES: Record<SheetId, string> = {
  productos: 'Productos',
  clientes: 'Clientes',
  proveedores: 'Proveedores',
  usuarios: 'Usuarios',
};

export const TEMPLATE_SHEET_ORDER: SheetId[] = [
  'productos',
  'clientes',
  'proveedores',
  'usuarios',
];

/** Example value of each field, shown on the Instrucciones sheet. */
const EXAMPLE_VALUES: Record<string, string | number> = {
  name: 'Ejemplo',
  sku: 'IMP-001',
  barcode: '7700000000001',
  category: 'General',
  salePrice: 5000,
  costPrice: 3500,
  stock: 10,
  minStock: 2,
  taxRate: 19,
  description: 'Descripcion opcional',
  documentType: 'CC',
  documentNumber: '1234567890',
  email: 'ejemplo@correo.com',
  phone: '3001234567',
  segment: 'OCCASIONAL',
  role: 'CASHIER',
  address: 'Calle 123 #45-67',
  contactName: 'Juan Perez',
  bank: 'Bancolombia',
  accountNumber: '1234567890',
  accountType: 'SAVINGS',
  referencia: 'Frente al parque',
  placaMoto: 'ABC12D',
  type: 'Producto',
  tracksStock: 'Sí',
  taxCode: 'IVA',
  image: 'https://ejemplo.com/foto.jpg',
};

export interface TemplateColumn {
  key: string;
  header: string;
  required: boolean;
  example: string | number;
}

export interface SheetTemplateDefinition {
  sheetId: SheetId;
  sheetName: string;
  columns: TemplateColumn[];
  requiredKeys: string[];
}

/**
 * Builds the canonical column definitions for the four importable sheets,
 * deriving each column list from the per-entity alias tables (which reflect
 * the fields the create-service DTOs accept) and the required-column set.
 */
export function buildTemplateDefinitions(): SheetTemplateDefinition[] {
  return TEMPLATE_SHEET_ORDER.map((sheetId) => {
    const aliases = SHEET_COLUMN_ALIASES[sheetId] ?? {};
    const required = SHEET_REQUIRED_FIELDS[sheetId] ?? [];
    const columns: TemplateColumn[] = Object.keys(aliases).map((key) => ({
      key,
      header: DISPLAY_HEADERS[key] ?? key,
      required: required.includes(key),
      example: EXAMPLE_VALUES[key] ?? '',
    }));
    return {
      sheetId,
      sheetName: SHEET_DISPLAY_NAMES[sheetId],
      columns,
      requiredKeys: [...required],
    };
  });
}

/**
 * Generates the multi-sheet import template workbook on the fly. It contains
 * the four entity sheets (Productos, Clientes, Proveedores, Usuarios) with a
 * marked header row only, so nothing in them can be imported by mistake, plus
 * an Instrucciones sheet with required columns, examples and retry guidance.
 */
@Injectable()
export class TemplateService {
  /** Builds the full template workbook in memory. */
  buildWorkbook(): ExcelJS.Workbook {
    const workbook = new ExcelJS.Workbook();
    const definitions = buildTemplateDefinitions();

    for (const definition of definitions) {
      const worksheet = workbook.addWorksheet(definition.sheetName);
      const headerRow = definition.columns.map((column) =>
        column.required ? `${column.header} *` : column.header,
      );
      worksheet.addRow(headerRow);
      worksheet.columns.forEach((column) => {
        column.width = 18;
      });
      // Codes stay text, so a spreadsheet keeps their zeros and digits.
      definition.columns.forEach(({ key }, index) => {
        if (key === 'sku' || key === 'barcode') {
          worksheet.getColumn(index + 1).numFmt = '@';
        }
      });
    }

    this.buildInstructionsSheet(workbook, definitions);
    return workbook;
  }

  /** Streams the generated template to the response with an xlsx content type. */
  async downloadTemplate(response: Response): Promise<void> {
    const workbook = this.buildWorkbook();

    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename=plantilla_importacion_multi_${Date.now()}.xlsx`,
    );

    const buffer = await workbook.xlsx.writeBuffer();
    response.send(Buffer.from(buffer));
  }

  private buildInstructionsSheet(
    workbook: ExcelJS.Workbook,
    definitions: SheetTemplateDefinition[],
  ): void {
    const instructions = workbook.addWorksheet('Instrucciones');
    const lines: string[] = [];

    lines.push(
      '(*) indica columna requerida para importar esa hoja.',
      'Descarga la plantilla, completa cada hoja y súbela en Administración > Importar y exportar.',
      '',
    );

    for (const definition of definitions) {
      const required = definition.columns
        .filter((column) => column.required)
        .map((column) => column.header)
        .join(', ');
      lines.push(`${definition.sheetName} - Columnas requeridas: ${required}.`);
    }

    lines.push('');
    for (const definition of definitions) {
      // No password on the example line: whatever stood there could be copied.
      const example = definition.columns
        .filter((column) => column.key !== 'password')
        .map((column) => `${column.header}: ${column.example}`)
        .join('; ');
      lines.push(`${definition.sheetName} - Ejemplo: ${example}.`);
    }

    lines.push(
      `Usuarios - La contraseña debe tener mínimo ${PASSWORD_MIN_LENGTH} caracteres y no ser una contraseña común.`,
      '',
      'Cada fila se crea mediante el servicio de creacion de la entidad.',
      'Productos - Un producto que ya existe (mismo SKU o código de barras) se deja como está, salvo que elijas actualizarlo antes de confirmar. Una celda vacía no borra nada y para cambiar precios basta con el SKU y la columna que cambia.',
      'Productos - En «Imagen» puedes escribir la dirección https:// pública de una foto jpg, png, webp o gif. Las fotos se copian después de guardar las filas.',
      'Puedes corregir errores y reintentar fila por fila desde la interfaz.',
    );

    lines.forEach((text) => {
      instructions.addRow([text]);
    });
    instructions.getColumn(1).width = 120;
  }
}
