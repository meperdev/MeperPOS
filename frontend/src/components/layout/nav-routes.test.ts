import { describe, expect, it } from "vitest";
import {
  filterNavItems,
  isNavItemActive,
  isNestedPath,
  navItems,
  resolveSectionLabel,
  sectionHref,
} from "./nav-routes";

// S45: team, import/export and subscription leave Configuración for the rail.
const OWN_PAGES = [
  ["/settings/team", "Usuarios"],
  ["/settings/data", "Importar y exportar"],
  ["/settings/billing", "Suscripción"],
] as const;

const rows = (role: string) =>
  filterNavItems(role).map((item) => `${item.group}: ${item.label}`);

describe("navigation map audiences (S45)", () => {
  it("lists the three under Equipo and Administración for ADMIN", () => {
    expect(rows("ADMIN").slice(-6)).toEqual([
      "Equipo: Nómina",
      "Equipo: Tareas",
      "Equipo: Usuarios",
      "Administración: Sedes",
      "Administración: Importar y exportar",
      "Administración: Suscripción",
    ]);
  });

  it("points them at the addresses they already had", () => {
    for (const [href, label] of OWN_PAGES) {
      expect(navItems.find((item) => item.href === href)?.label).toBe(label);
    }
  });

  it("shows a cashier the same items as before", () => {
    expect(rows("CASHIER")).toEqual([
      "Operación: POS",
      "Operación: Ventas",
      "Operación: Clientes",
      "Inventario: Inventario",
      "Inventario: Transferencias",
      "Finanzas: Préstamos",
      "Equipo: Tareas",
    ]);
  });

  it("shows an inventory user the same items as before", () => {
    expect(rows("INVENTORY_USER")).toEqual([
      "Operación: Panel",
      "Inventario: Inventario",
      "Inventario: Categorías",
      "Inventario: Proveedores",
      "Inventario: Compras",
      "Equipo: Tareas",
    ]);
  });

  // SUPER_ADMIN reached the three through Configuración, so it keeps them.
  it("gives SUPER_ADMIN its previous rows plus the three it reached in Configuración", () => {
    expect(rows("SUPER_ADMIN")).toEqual([
      "Operación: Panel",
      "Operación: POS",
      "Operación: Ventas",
      "Operación: Clientes",
      "Inventario: Inventario",
      "Inventario: Categorías",
      "Inventario: Proveedores",
      "Inventario: Compras",
      "Inventario: Transferencias",
      "Finanzas: Salidas",
      "Finanzas: Reportes",
      "Finanzas: Préstamos",
      "Equipo: Tareas",
      "Equipo: Usuarios",
      "Administración: Importar y exportar",
      "Administración: Suscripción",
      "Administración: SuperAdmin",
    ]);
  });

  it.each(["ADMIN", "CASHIER", "INVENTORY_USER", "SUPER_ADMIN"])(
    "never paints two neighbours of the %s rail with one icon",
    (role) => {
      const icons = filterNavItems(role).map(
        (item) => (item.icon as React.ReactElement).type,
      );
      icons.slice(1).forEach((icon, index) => expect(icon).not.toBe(icons[index]));
    },
  );
});

describe("own pages under /settings read as top-level destinations (S45)", () => {
  it.each(OWN_PAGES)("names %s %s and offers no way up", (href, label) => {
    expect(sectionHref(href)).toBe(href);
    expect(resolveSectionLabel(href)).toBe(label);
    expect(isNestedPath(href)).toBe(false);
    expect(isNavItemActive(href, href)).toBe(true);
  });

  it.each([
    "/settings/general",
    "/settings/invoicing",
    "/settings/purchase-orders",
    "/settings/whatsapp",
  ])("keeps %s inside Configuración", (href) => {
    expect(sectionHref(href)).toBe("/settings");
    expect(resolveSectionLabel(href)).toBe("Configuración");
    expect(isNestedPath(href)).toBe(true);
    expect(navItems.some((item) => isNavItemActive(href, item.href))).toBe(false);
  });

  it("still treats a detail route as nested under its section", () => {
    expect(sectionHref("/sales/abc")).toBe("/sales");
    expect(isNestedPath("/sales/abc")).toBe(true);
    expect(isNestedPath("/sales")).toBe(false);
  });
});
