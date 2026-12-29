import { describe, it, expect } from "vitest";
import {
  CODE_LABELS,
  fieldLabel,
  formatImportValue,
  getImportErrorCodeLabel,
  missingColumnsMessage,
} from "./labels";

describe("getImportErrorCodeLabel", () => {
  it("returns the Spanish label for a known code", () => {
    expect(getImportErrorCodeLabel("DUPLICATE_SKU")).toBe("SKU duplicado");
    expect(getImportErrorCodeLabel("INVALID_EMAIL")).toBe("Correo inválido");
    expect(getImportErrorCodeLabel("INVALID_BARCODE")).toBe("Código de barras inválido");
    expect(getImportErrorCodeLabel("INVALID_CELL")).toBe("Celda con error de Excel");
    expect(getImportErrorCodeLabel("UNKNOWN_ERROR")).toBe("Error desconocido");
  });

  it("maps every known code to a non-raw label", () => {
    for (const [code, label] of Object.entries(CODE_LABELS)) {
      expect(label, code).not.toBe(code);
      expect(label, code).not.toMatch(/^[A-Z_]+$/);
    }
  });

  it("falls back to a generic Spanish label for an unknown code, never the raw code", () => {
    const label = getImportErrorCodeLabel("SOMETHING_NEW_FROM_BACKEND");
    expect(label).toBe("Error de validación");
    expect(label).not.toContain("SOMETHING_NEW_FROM_BACKEND");
  });

  it("falls back for null, undefined and empty codes", () => {
    expect(getImportErrorCodeLabel(null)).toBe("Error de validación");
    expect(getImportErrorCodeLabel(undefined)).toBe("Error de validación");
    expect(getImportErrorCodeLabel("")).toBe("Error de validación");
  });

  it("does not resolve inherited object keys as labels", () => {
    expect(getImportErrorCodeLabel("constructor")).toBe("Error de validación");
    expect(getImportErrorCodeLabel("toString")).toBe("Error de validación");
  });
});

describe("import fields and saved values", () => {
  it("labels the new codes", () => {
    expect(getImportErrorCodeLabel("INVALID_FIELD")).toBe("Dato no válido");
    expect(getImportErrorCodeLabel("FORBIDDEN_ROLE")).toBe("Rol no permitido");
    expect(getImportErrorCodeLabel("PLAN_LIMIT_EXCEEDED")).toBe("Límite del plan");
  });

  it("labels the new fields as the create forms call them", () => {
    expect(
      ["segment", "bank", "accountNumber", "referencia", "placaMoto", "type", "tracksStock", "taxCode"]
        .map(fieldLabel),
    ).toEqual([
      "Segmento",
      "Banco / Entidad",
      "Número de cuenta o Llave",
      "Referencia",
      "Placa de la moto",
      "Tipo",
      "Maneja inventario",
      "Código de impuesto",
    ]);
  });

  it.each([
    ["type", "SERVICE", "Servicio"],
    ["accountType", "SAVINGS", "Ahorros"],
    ["accountType", "CHECKING", "Corriente"],
    ["role", "CASHIER", "Cajero"],
    ["role", "INVENTORY_USER", "Inventario"],
    ["role", "ADMIN", "Administrador"],
    ["segment", "FREQUENT", "Frecuente"],
    ["segment", "OCCASIONAL", "Ocasional"],
    ["documentType", "CC", "Cédula de ciudadanía"],
    ["documentType", "PEP", "PEP"],
    ["name", "SERVICE", "SERVICE"],
    ["stock", "1200", "1.200"],
  ])("shows the saved %s %s as %s", (field, saved, shown) => {
    expect(formatImportValue(field, saved)).toBe(shown);
  });

  it("names one missing column in singular", () => {
    expect(missingColumnsMessage(["stock"])).toBe("Falta la columna obligatoria: «Stock».");
  });
});
