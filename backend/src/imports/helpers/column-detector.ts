import type { SheetId } from '../engine/import-sheet-handler.interface';

export type ImportFieldKey =
  | 'name'
  | 'sku'
  | 'barcode'
  | 'category'
  | 'salePrice'
  | 'costPrice'
  | 'stock'
  | 'minStock'
  | 'taxRate'
  | 'description';

/** Result of {@link detectColumns} for a single entity sheet. */
export interface SheetColumnDetectionResult {
  sheetId: SheetId;
  detectedColumns: string[];
  mapping: Record<string, string>;
  missingRequiredFields: string[];
}

export type ColumnMapping = Partial<Record<ImportFieldKey, string>>;

export interface ColumnDetectionResult {
  detectedColumns: string[];
  mapping: ColumnMapping;
  missingRequiredFields: Array<'name' | 'salePrice' | 'stock'>;
  usesGenericPriceColumn: boolean;
}

const COLUMN_ALIASES: Record<ImportFieldKey, string[]> = {
  name: [
    'nombre',
    'name',
    'producto',
    'product',
    'descripcion_corta',
    'articulo',
  ],
  sku: ['sku', 'codigo', 'code', 'ref', 'referencia', 'codigo_interno'],
  barcode: [
    'codigo_de_barras',
    'barcode',
    'ean',
    'upc',
    'codigo_barras',
    'codigobarras',
  ],
  category: ['categoria', 'category', 'cat', 'tipo', 'grupo', 'familia'],
  salePrice: ['precio_venta', 'sale_price', 'pvp', 'precio_de_venta', 'precio'],
  costPrice: [
    'precio_costo',
    'cost_price',
    'costo',
    'precio_de_costo',
    'precio_compra',
  ],
  stock: [
    'stock',
    'cantidad',
    'qty',
    'quantity',
    'existencia',
    'inventario',
    'unidades',
  ],
  minStock: [
    'stock_minimo',
    'min_stock',
    'punto_reorden',
    'minimo',
    'stock_min',
  ],
  taxRate: [
    'impuesto',
    'iva',
    'tax',
    'tax_rate',
    'tasa_impuesto',
    'porcentaje_iva',
    'impuesto_porcentaje',
    'iva_porcentaje',
  ],
  description: [
    'descripcion',
    'description',
    'detalle',
    'notas',
    'observaciones',
    'descripcion_larga',
  ],
};

export function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[%]/g, 'porcentaje')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Whether a column holds the SKU or the barcode of a product. */
export function isProductCodeHeader(header: string): boolean {
  const normalized = normalizeHeader(header);
  return (
    COLUMN_ALIASES.sku.includes(normalized) ||
    COLUMN_ALIASES.barcode.includes(normalized)
  );
}

/** Whether a column holds the tax rate of a product. */
export function isProductTaxHeader(header: string): boolean {
  return COLUMN_ALIASES.taxRate.includes(normalizeHeader(header));
}

export function detectColumnMapping(headers: string[]): ColumnDetectionResult {
  const detectedColumns = headers.filter((header) => header.trim().length > 0);
  const normalizedHeaders = detectedColumns.map(normalizeHeader);
  const mapping: ColumnMapping = {};

  for (const [field, aliases] of Object.entries(COLUMN_ALIASES) as Array<
    [ImportFieldKey, string[]]
  >) {
    const matchedIndex = normalizedHeaders.findIndex((header) =>
      aliases.includes(header),
    );

    if (matchedIndex >= 0) {
      mapping[field] = detectedColumns[matchedIndex];
    }
  }

  const missingRequiredFields = (
    ['name', 'salePrice', 'stock'] as Array<'name' | 'salePrice' | 'stock'>
  ).filter((field) => !mapping[field]);

  const salePriceHeader = mapping.salePrice;
  const usesGenericPriceColumn =
    !!salePriceHeader && normalizeHeader(salePriceHeader) === 'precio';

  return {
    detectedColumns,
    mapping,
    missingRequiredFields,
    usesGenericPriceColumn,
  };
}

/** Fields that must be present on each sheet for it to be importable. */
export const SHEET_REQUIRED_FIELDS: Record<SheetId, string[]> = {
  productos: ['name', 'salePrice', 'stock'],
  clientes: ['name', 'documentType', 'documentNumber'],
  proveedores: ['name', 'documentNumber'],
  usuarios: ['email', 'password'],
};

/** Spanish column name of each importable field: the template and the messages. */
export const DISPLAY_HEADERS: Record<string, string> = {
  name: 'Nombre',
  sku: 'SKU',
  barcode: 'Codigo de Barras',
  category: 'Categoria',
  salePrice: 'Precio Venta',
  costPrice: 'Precio Costo',
  stock: 'Stock',
  minStock: 'Stock Minimo',
  taxRate: 'Impuesto',
  description: 'Descripcion',
  image: 'Imagen',
  documentType: 'Tipo de Documento',
  documentNumber: 'Documento',
  email: 'Email',
  phone: 'Telefono',
  segment: 'Segmento',
  password: 'Contraseña',
  role: 'Rol',
  address: 'Direccion',
  contactName: 'Nombre de Contacto',
  bank: 'Banco',
  accountNumber: 'Numero de Cuenta',
  accountType: 'Tipo de Cuenta',
  referencia: 'Referencia',
  placaMoto: 'Placa de la Moto',
  type: 'Tipo de Producto',
  tracksStock: 'Maneja Inventario',
  taxCode: 'Codigo de Impuesto',
};

/**
 * Per-entity column alias tables, keyed by import field name and normalized
 * via {@link normalizeHeader}. The Productos table reuses the existing
 * product-only aliases so both code paths share one source of truth.
 */
export const SHEET_COLUMN_ALIASES: Record<SheetId, Record<string, string[]>> = {
  // Type, stock tracking, tax code and photo are read by the multi-sheet
  // importer only.
  productos: {
    ...COLUMN_ALIASES,
    type: ['tipo_producto', 'tipo_de_producto', 'product_type'],
    tracksStock: [
      'maneja_inventario',
      'maneja_stock',
      'controla_stock',
      'tracks_stock',
    ],
    taxCode: ['codigo_impuesto', 'codigo_de_impuesto', 'tax_code'],
    image: [
      'imagen',
      'foto',
      'url_imagen',
      'url_de_imagen',
      'imagen_url',
      'image',
      'image_url',
      'link_imagen',
      'enlace_imagen',
    ],
  },
  clientes: {
    name: ['nombre', 'name', 'cliente', 'customer', 'nombre_cliente'],
    documentType: [
      'tipo_documento',
      'document_type',
      'tipo_doc',
      'tipo_de_documento',
      'documenttype',
    ],
    documentNumber: [
      'documento',
      'document_number',
      'numero_documento',
      'cedula',
      'documento_identidad',
      'num_documento',
      'nit',
    ],
    email: ['email', 'correo', 'correo_electronico', 'mail'],
    phone: ['telefono', 'phone', 'celular', 'movil'],
    segment: ['segmento', 'segment', 'tipo_cliente'],
    address: ['direccion', 'address', 'domicilio'],
    referencia: ['referencia', 'punto_referencia'],
    placaMoto: ['placa', 'placa_moto', 'placa_de_la_moto', 'matricula'],
  },
  proveedores: {
    name: ['nombre', 'name', 'proveedor', 'supplier', 'razon_social'],
    documentNumber: [
      'documento',
      'document_number',
      'nit',
      'nit_number',
      'numero_documento',
      'cedula',
      'ruc',
      'cuit',
    ],
    email: ['email', 'correo', 'correo_electronico', 'mail'],
    phone: ['telefono', 'phone', 'celular', 'movil'],
    address: ['direccion', 'address', 'domicilio'],
    contactName: [
      'contacto',
      'nombre_contacto',
      'nombre_de_contacto',
      'persona_de_contacto',
      'contact_name',
    ],
    bank: ['banco', 'bank', 'entidad', 'banco_entidad'],
    accountNumber: [
      'numero_cuenta',
      'numero_de_cuenta',
      'numero_de_cuenta_o_llave',
      'cuenta',
      'account_number',
      'llave',
    ],
    accountType: [
      'tipo_cuenta',
      'account_type',
      'tipo_de_cuenta',
      'accounttype',
    ],
  },
  usuarios: {
    email: ['email', 'correo', 'correo_electronico', 'mail'],
    password: ['password', 'contrasena', 'clave', 'pass'],
    name: ['nombre', 'name', 'usuario', 'user', 'nombres'],
    role: ['rol', 'role', 'perfil'],
  },
};

/**
 * Detects the column mapping for a single entity sheet, returning the minimum
 * set of import fields that are missing so the sheet can be rejected (or
 * repaired) before any row is processed.
 */
export function detectColumns(
  sheetId: SheetId,
  headers: string[],
): SheetColumnDetectionResult {
  const detectedColumns = headers.filter((header) => header.trim().length > 0);
  const normalizedHeaders = detectedColumns.map(normalizeHeader);
  const aliases = SHEET_COLUMN_ALIASES[sheetId] ?? {};
  const mapping: Record<string, string> = {};

  for (const [field, fieldAliases] of Object.entries(aliases)) {
    const matchedIndex = normalizedHeaders.findIndex((header) =>
      fieldAliases.includes(header),
    );

    if (matchedIndex >= 0) {
      mapping[field] = detectedColumns[matchedIndex];
    }
  }

  const missingRequiredFields = (SHEET_REQUIRED_FIELDS[sheetId] ?? []).filter(
    (field) => !mapping[field],
  );

  return {
    sheetId,
    detectedColumns,
    mapping,
    missingRequiredFields,
  };
}

/**
 * What each column of a sheet is used for, the way {@link detectColumns} picks
 * them: the first column of a field wins. A `null` field is ignored;
 * `usedInstead` names the column that already holds that field.
 */
export function describeColumns(
  sheetId: SheetId,
  headers: string[],
): Array<{ header: string; field: string | null; usedInstead?: string }> {
  const aliases = Object.entries(SHEET_COLUMN_ALIASES[sheetId]);
  const used = new Map<string, string>();

  return headers.map((header) => {
    const normalized = normalizeHeader(header);
    const field = aliases.find(([, names]) => names.includes(normalized))?.[0];
    if (!field) return { header, field: null };

    const usedInstead = used.get(field);
    if (usedInstead !== undefined) {
      return { header, field: null, usedInstead };
    }
    used.set(field, header);
    return { header, field };
  });
}

/**
 * Re-maps a raw worksheet row's header-keyed cells into the field-keyed object
 * the per-entity handlers expect, using the alias detection for `sheetId`.
 *
 * Cell values are left as read (text or number); field-level parsing and
 * normalization are owned by each entity's validator/parser so the helpers here
 * stay purely about column mapping.
 */
export function mapRawRow(
  sheetId: SheetId,
  rawData: Record<string, string | number>,
): Record<string, unknown> {
  const { mapping } = detectColumns(sheetId, Object.keys(rawData));
  const mapped: Record<string, unknown> = {};

  for (const [field, header] of Object.entries(mapping)) {
    mapped[field] = rawData[header];
  }

  return mapped;
}
