import { formatCurrency } from "@/lib/utils";
import type { ImportSheetId } from "@/types";

export const SHEET_LABELS: Record<ImportSheetId, string> = {
  productos: "Productos",
  clientes: "Clientes",
  proveedores: "Proveedores",
  usuarios: "Usuarios",
};

export const FIELD_LABELS: Record<string, string> = {
  name: "Nombre",
  sku: "SKU",
  barcode: "Código de barras",
  category: "Categoría",
  salePrice: "Precio venta",
  costPrice: "Precio costo",
  stock: "Stock",
  minStock: "Stock mínimo",
  taxRate: "Impuesto (%)",
  description: "Descripción",
  documentType: "Tipo de documento",
  documentNumber: "N° documento",
  email: "Email",
  password: "Contraseña",
  role: "Rol",
  accountType: "Tipo de cuenta",
  phone: "Teléfono",
  address: "Dirección",
  contactName: "Nombre de contacto",
  segment: "Segmento",
  bank: "Banco / Entidad",
  accountNumber: "Número de cuenta o Llave",
  referencia: "Referencia",
  placaMoto: "Placa de la moto",
  type: "Tipo",
  tracksStock: "Maneja inventario",
  taxCode: "Código de impuesto",
  image: "Imagen",
};

export const CODE_LABELS: Record<string, string> = {
  EMPTY_NAME: "Nombre vacío",
  EMPTY_EMAIL: "Correo vacío",
  EMPTY_PASSWORD: "Contraseña vacía",
  EMPTY_DOCUMENT: "Documento vacío",
  EMPTY_DOCUMENT_TYPE: "Tipo de documento vacío",
  EMPTY_ROW: "Fila vacía",
  INVALID_CELL: "Celda con error de Excel",
  INVALID_PRICE: "Precio inválido",
  INVALID_STOCK: "Stock inválido",
  INVALID_COST_PRICE: "Precio de costo inválido",
  INVALID_MIN_STOCK: "Stock mínimo inválido",
  INVALID_TAX_RATE: "Impuesto inválido",
  INVALID_EMAIL: "Correo inválido",
  INVALID_PASSWORD: "Contraseña inválida",
  INVALID_ROLE: "Rol inválido",
  INVALID_ACCOUNT_TYPE: "Tipo de cuenta inválido",
  INVALID_SEGMENT: "Segmento inválido",
  INVALID_FIELD: "Dato no válido",
  FORBIDDEN_ROLE: "Rol no permitido",
  PLAN_LIMIT_EXCEEDED: "Límite del plan",
  DUPLICATE_SKU: "SKU duplicado",
  DUPLICATE_SKU_FILE: "SKU repetido en el archivo",
  DUPLICATE_SKU_DB: "SKU ya registrado",
  DUPLICATE_BARCODE: "Código de barras duplicado",
  INVALID_BARCODE: "Código de barras inválido",
  DUPLICATE_BARCODE_FILE: "Código de barras repetido en el archivo",
  DUPLICATE_BARCODE_DB: "Código de barras ya registrado",
  DUPLICATE_EMAIL: "Correo ya registrado",
  DUPLICATE_DOCUMENT: "Documento ya registrado",
  MATCH_CONFLICT: "Códigos de productos distintos",
  INACTIVE_PRODUCT: "Producto desactivado",
  DUPLICATE_NAME: "Nombre ya registrado",
  STOCK_BELOW_RESERVED: "Stock menor a lo reservado",
  UNCONFIRMED: "Sin confirmar",
  IMPORT_ROW_FAILED: "No se pudo importar la fila",
  IMPORT_PARSE_FAILED: "No se pudo leer el archivo",
  IMPORT_JOB_FAILED: "La importación falló",
  UNKNOWN_ERROR: "Error desconocido",
};

const GENERIC_CODE_LABEL = "Error de validación";

export function getImportErrorCodeLabel(code: string | null | undefined): string {
  if (!code || !Object.prototype.hasOwnProperty.call(CODE_LABELS, code)) {
    return GENERIC_CODE_LABEL;
  }
  return CODE_LABELS[code];
}

export function sheetLabel(sheetId: ImportSheetId): string {
  return SHEET_LABELS[sheetId] ?? sheetId;
}

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

/** The codes the importer saves, as the create forms show them. */
const VALUE_LABELS: Record<string, Record<string, string>> = {
  type: { PRODUCT: "Producto", SERVICE: "Servicio" },
  accountType: { SAVINGS: "Ahorros", CHECKING: "Corriente" },
  role: { ADMIN: "Administrador", CASHIER: "Cajero", INVENTORY_USER: "Inventario" },
  segment: { VIP: "VIP", FREQUENT: "Frecuente", OCCASIONAL: "Ocasional", INACTIVE: "Inactivo" },
  documentType: {
    CC: "Cédula de ciudadanía",
    NIT: "NIT",
    CE: "Cédula de extranjería",
    TI: "Tarjeta de identidad",
  },
};

export const MONEY_FIELDS = new Set(["salePrice", "costPrice"]);
export const COUNT_FIELDS = new Set(["stock", "minStock", "taxRate"]);

export function formatImportValue(field: string, value: string): string {
  if (MONEY_FIELDS.has(field)) return formatCurrency(Number(value));
  if (COUNT_FIELDS.has(field)) return Number(value).toLocaleString("es-CO");
  return VALUE_LABELS[field]?.[value] ?? value;
}

/** Why a sheet was refused for its columns, worded like the preview's message. */
export function missingColumnsMessage(fields: string[]): string {
  const columns = fields.map((field) => `«${fieldLabel(field)}»`).join(", ");
  return fields.length === 1
    ? `Falta la columna obligatoria: ${columns}.`
    : `Faltan las columnas obligatorias: ${columns}.`;
}

export function ignoredSheetsMessage(names: string[]): string {
  const listed = names.map((name) => `«${name}»`).join(", ");
  return names.length === 1
    ? `Se ignora una hoja que el importador no reconoce: ${listed}.`
    : `Se ignoran hojas que el importador no reconoce: ${listed}.`;
}
