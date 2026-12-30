import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ImportSheetProgress } from "./ImportSheetProgress";
import type { ImportSheetStatus } from "@/types";

function makeSheet(overrides: Partial<ImportSheetStatus> = {}): ImportSheetStatus {
  return {
    sheetId: "productos",
    status: "PROCESSING",
    totalRows: 10,
    processedRows: 5,
    imported: 4,
    skipped: 0,
    updated: 0,
    unchanged: 0,
    errors: 1,
    warnings: 0,
    notices: [],
    ...overrides,
  };
}

describe("ImportSheetProgress", () => {
  it("renders each sheet with its label and sub-status", () => {
    render(
      <ImportSheetProgress
        sheets={[
          makeSheet({ sheetId: "clientes", status: "COMPLETED" }),
          makeSheet({ sheetId: "usuarios", status: "REJECTED" }),
        ]}
      />,
    );

    expect(screen.getByText("Clientes")).toBeInTheDocument();
    expect(screen.getByText("Completada")).toBeInTheDocument();
    expect(screen.getByText("Usuarios")).toBeInTheDocument();
    expect(screen.getByText("Rechazada")).toBeInTheDocument();
  });

  it("renders per-sheet counters", () => {
    render(
      <ImportSheetProgress
        sheets={[makeSheet({ imported: 7, errors: 2, skipped: 1 })]}
      />,
    );

    expect(screen.getByText(/Creados: 7/)).toBeInTheDocument();
    expect(screen.getByText(/Errores: 2/)).toBeInTheDocument();
    expect(screen.getByText(/Como estaban: 1/)).toBeInTheDocument();
  });

  it("computes a progress percentage from processed/total rows", () => {
    render(
      <ImportSheetProgress
        sheets={[makeSheet({ processedRows: 5, totalRows: 10 })]}
      />,
    );

    expect(screen.getByText("50%")).toBeInTheDocument();
  });

  it("says only why a rejected sheet did nothing", () => {
    render(
      <ImportSheetProgress
        sheets={[
          makeSheet({
            status: "REJECTED",
            imported: 0,
            errors: 0,
            warnings: 0,
            missingRequiredFields: ["documentType"],
          }),
        ]}
      />,
    );

    expect(screen.getByText(/Falta la columna obligatoria/)).toBeInTheDocument();
    expect(screen.queryByText(/^(Creados|Errores|Avisos): /)).toBeNull();
  });

  it("shows a loading placeholder when there are no sheets yet", () => {
    render(<ImportSheetProgress sheets={[]} isLoading />);
    expect(screen.getByText(/Cargando estado/i)).toBeInTheDocument();
  });

  it("keeps a sheet count without news neutral and colors one with news", () => {
    render(
      <ImportSheetProgress
        sheets={[makeSheet({ imported: 0, skipped: 0, errors: 3, warnings: 0 })]}
      />,
    );

    for (const label of ["Creados: 0", "Avisos: 0"]) {
      expect(screen.getByText(label).className).not.toMatch(
        /text-(success|warning|danger|primary)-text/,
      );
    }
    expect(screen.getByText("Errores: 3").className).toContain("text-danger-text");
  });
});
