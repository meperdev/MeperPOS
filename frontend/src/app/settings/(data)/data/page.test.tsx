import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type {
  ImportFullJobStatus,
  ImportSheetStatus,
  ImportSheetRowError,
} from "@/types";

const { exportDataMock } = vi.hoisted(() => ({ exportDataMock: vi.fn() }));

const useImportMock = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: toastSuccess, error: toastError }),
}));

vi.mock("@/contexts/ImportContext", () => ({
  useFullImport: () => useImportMock(),
}));

// The photos card has its own suite; this page only mounts it.
vi.mock("@/components/product-photos/ProductPhotosCard", () => ({
  ProductPhotosCard: () => <p>Fotos de productos</p>,
}));

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: { exportData: exportDataMock },
  };
});

vi.mock("@/components/ui/Select", () => ({
  Select: ({
    value,
    onChange,
    options,
    placeholder,
    label,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
    placeholder?: string;
    label?: string;
  }) => (
    <select
      aria-label={label || placeholder || "Formato de exportación"}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

import ImportDataSettingsPage from "./page";

function makeRow(overrides: Partial<ImportSheetRowError> = {}): ImportSheetRowError {
  return {
    rowIndex: 5,
    sheetId: "clientes",
    errorCode: "INVALID_DOCUMENT",
    message: "Documento invalido",
    mappedData: { name: "Ana Perez", documentNumber: "1010101" },
    editableFields: ["name", "documentNumber"],
    retried: false,
    retriedSuccess: false,
    ...overrides,
  };
}

function makeSheet(overrides: Partial<ImportSheetStatus> = {}): ImportSheetStatus {
  return {
    sheetId: "productos",
    status: "COMPLETED",
    totalRows: 10,
    processedRows: 10,
    imported: 10,
    skipped: 0,
    updated: 0,
    unchanged: 0,
    errors: 0,
    warnings: 0,
    notices: [],
    ...overrides,
  };
}

function makeFullStatus(
  overrides: Partial<ImportFullJobStatus> = {},
): ImportFullJobStatus {
  return {
    jobId: "job-1",
    status: "COMPLETED",
    fileName: "import.xlsx",
    totalRows: 20,
    processedRows: 19,
    importedCount: 18,
    skippedCount: 0,
    updated: 0,
    unchanged: 0,
    errorCount: 1,
    warningCount: 0,
    ignoredSheets: [],
    sheets: [makeSheet(), makeSheet({ sheetId: "clientes", errors: 1 })],
    errors: [makeRow()],
    ...overrides,
  };
}

function makeImportResult(status: ImportFullJobStatus | undefined) {
  return {
    previewImport: { mutate: vi.fn(), isPending: false },
    preview: null,
    confirmImport: { mutate: vi.fn(), isPending: false },
    discardPreview: vi.fn(),
    statusQuery: { data: status, isLoading: false },
    startData: status ? { jobId: status.jobId, totalRows: status.totalRows, detectedColumns: [], columnMapping: {} } : null,
    retryRow: { mutateAsync: vi.fn().mockResolvedValue(status), isPending: false },
    retryImages: { mutate: vi.fn(), isPending: false },
    downloadTemplate: { mutateAsync: vi.fn().mockResolvedValue(undefined), isPending: false },
    reset: vi.fn(),
  };
}

describe("ImportDataSettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the importer with the upload zone and the template button before starting", () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));

    render(<ImportDataSettingsPage />);

    // S45: its own page, titled like its sidebar row.
    expect(
      screen.getByRole("heading", { level: 1, name: "Importar y exportar" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.getByText("Importación multi-hoja")).toBeInTheDocument();
    expect(screen.getByText("Fotos de productos")).toBeInTheDocument();
    expect(screen.getByText(/Arrastra un archivo o haz clic para subir/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Plantilla/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revisar archivo" })).toBeInTheDocument();
  });

  it("requires an .xlsx file before starting", async () => {
    const result = makeImportResult(undefined);
    useImportMock.mockReturnValue(result);

    render(<ImportDataSettingsPage />);

    const file = new File(["xlsx"], "datos.txt", { type: "text/plain" });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    expect(toastError).toHaveBeenCalledWith("Formato no soportado. Usa un archivo .xlsx");
    expect(screen.getByRole("button", { name: "Revisar archivo" })).toBeDisabled();
  });

  it("asks for a preview, not a start, when a valid .xlsx file is submitted", () => {
    const result = makeImportResult(undefined);
    useImportMock.mockReturnValue(result);

    render(<ImportDataSettingsPage />);

    const file = new File(["xlsx"], "import.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar archivo" }));

    expect(result.previewImport.mutate).toHaveBeenCalledOnce();
    expect(result.previewImport.mutate).toHaveBeenCalledWith(file, expect.anything());
    expect(result.confirmImport.mutate).not.toHaveBeenCalled();
  });

  it("renders the per-sheet progress and errors after an import completes", () => {
    useImportMock.mockReturnValue(makeImportResult(makeFullStatus()));

    render(<ImportDataSettingsPage />);

    expect(screen.getAllByText("Productos").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Clientes").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Completada").length).toBeGreaterThan(0);
    expect(screen.getByText(/Errores por hoja/)).toBeInTheDocument();
    expect(screen.getByText("Documento invalido")).toBeInTheDocument();
  });

  it.each([undefined, makeFullStatus({ status: "PROCESSING" })])(
    "allows another import after a 404 with or without an earlier status (%#)",
    (previous) => {
      const result = makeImportResult(previous);
      useImportMock.mockReturnValue({
        ...result,
        startData: { jobId: "job-1", totalRows: 20 },
        jobMissing: true,
        statusQuery: { data: previous, isLoading: false, isError: true },
      });
      render(<ImportDataSettingsPage />);
      expect(screen.getByText("Importación no encontrada")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
      expect(screen.queryByText(/Procesados:|Creados:|Ninguna hoja reconocida/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Nueva importación/i }));
      expect(result.reset).toHaveBeenCalledOnce();
    },
  );

  it("prevents resetting the job during a row retry", () => {
    const result = makeImportResult(makeFullStatus());
    result.retryRow.isPending = true;
    useImportMock.mockReturnValue(result);
    render(<ImportDataSettingsPage />);
    expect(screen.getByRole("button", { name: /Nueva importación/i })).toBeDisabled();
  });

  it("fires the multi-sheet template download", async () => {
    const result = makeImportResult(undefined);
    useImportMock.mockReturnValue(result);

    render(<ImportDataSettingsPage />);

    fireEvent.click(screen.getByRole("button", { name: /Plantilla/i }));
    await waitFor(() => expect(result.downloadTemplate.mutateAsync).toHaveBeenCalledOnce());
  });

  it("renders every export tile only after expanding the export section", () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));

    render(<ImportDataSettingsPage />);

    // Hidden by default: the tile grid is collapsed.
    expect(screen.queryByText("Productos")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    for (const title of [
      "Productos",
      "Ventas",
      "Clientes",
      "Movimientos",
      "Gastos",
      "Económico",
    ]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
  });

  it("toggles the export panel closed from the expanded state", () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));

    render(<ImportDataSettingsPage />);

    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));
    expect(screen.getByRole("button", { name: /Ocultar exportación/ })).toBeInTheDocument();
    expect(screen.getByText("Productos")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Ocultar exportación/ }));
    expect(screen.getByRole("button", { name: /Exportar datos/ })).toBeInTheDocument();
    expect(screen.queryByText("Productos")).not.toBeInTheDocument();
  });

  it("exports the products tile with the right endpoint and default format", async () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));
    exportDataMock.mockResolvedValue(undefined);

    render(<ImportDataSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    const productsTile = screen.getByTestId("export-tile-products");
    fireEvent.click(within(productsTile).getByRole("button", { name: /Exportar/ }));

    await waitFor(() => expect(exportDataMock).toHaveBeenCalledOnce());
    expect(exportDataMock).toHaveBeenCalledWith(
      "/exports/products",
      expect.objectContaining({ type: "products", format: "excel" }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Exportación generada correctamente");
  });

  it("exports the sales tile with the csv format", async () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));
    exportDataMock.mockResolvedValue(undefined);

    render(<ImportDataSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    const salesTile = screen.getByTestId("export-tile-sales");
    fireEvent.change(within(salesTile).getByRole("combobox"), {
      target: { value: "csv" },
    });

    fireEvent.click(within(salesTile).getByRole("button", { name: /Exportar/ }));

    await waitFor(() => expect(exportDataMock).toHaveBeenCalledOnce());
    expect(exportDataMock).toHaveBeenCalledWith(
      "/exports/sales",
      expect.objectContaining({ type: "sales", format: "csv" }),
    );
  });

  it("sends the date range payload for date-bearing tiles", async () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));
    exportDataMock.mockResolvedValue(undefined);

    render(<ImportDataSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    const economicTile = screen.getByTestId("export-tile-economic");
    const [startInput, endInput] = within(economicTile).getAllByLabelText(/Desde|Hasta/);
    fireEvent.change(startInput, { target: { value: "2026-01-01" } });
    fireEvent.change(endInput, { target: { value: "2026-01-31" } });

    fireEvent.click(within(economicTile).getByRole("button", { name: /Exportar/ }));

    await waitFor(() => expect(exportDataMock).toHaveBeenCalledOnce());
    expect(exportDataMock).toHaveBeenCalledWith(
      "/exports/economic",
      expect.objectContaining({
        type: "economic",
        startDate: "2026-01-01",
        endDate: "2026-01-31",
      }),
    );
  });

  it("surfaces the error toast when a tile export fails", async () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));
    exportDataMock.mockRejectedValue(new Error("El servidor falló"));

    render(<ImportDataSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    const productsTile = screen.getByTestId("export-tile-products");
    fireEvent.click(within(productsTile).getByRole("button", { name: /Exportar/ }));

    await waitFor(() => expect(exportDataMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("No se pudo generar la exportación"));
  });

  it("never shows a failed import with the success badge", () => {
    useImportMock.mockReturnValue(
      makeImportResult(makeFullStatus({ status: "FAILED", sheets: [], errors: [] })),
    );

    render(<ImportDataSettingsPage />);

    const badge = screen.getByText("Falló");
    expect(badge.className).toContain("text-danger-text");
    expect(badge.className).not.toContain("text-success-text");
  });

  it("keeps a count without news neutral", () => {
    useImportMock.mockReturnValue(
      makeImportResult(
        makeFullStatus({
          importedCount: 0,
          skippedCount: 0,
          errorCount: 0,
          sheets: [],
          errors: [],
        }),
      ),
    );

    render(<ImportDataSettingsPage />);

    for (const label of ["Creados: 0", "Errores: 0"]) {
      expect(screen.getByText(label).className).not.toMatch(
        /text-(success|warning|danger)-text/,
      );
    }
  });

  it("colors a count that has news", () => {
    useImportMock.mockReturnValue(
      makeImportResult(
        makeFullStatus({
          importedCount: 18,
          skippedCount: 2,
          errorCount: 1,
          sheets: [],
          errors: [],
        }),
      ),
    );

    render(<ImportDataSettingsPage />);

    expect(screen.getByText("Creados: 18").className).toContain("text-success-text");
    expect(screen.getByText("Como estaban: 2").className).toContain("text-warning-text");
    expect(screen.getByText("Errores: 1").className).toContain("text-danger-text");
  });

  it("says the status request failed and retries, without claiming anything about the file", () => {
    const result = makeImportResult(undefined);
    const refetch = vi.fn();
    useImportMock.mockReturnValue({
      ...result,
      startData: { jobId: "job-1", totalRows: 20 },
      statusQuery: { data: undefined, isLoading: false, isError: true, refetch },
    });

    render(<ImportDataSettingsPage />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudo consultar el estado de la importación.",
    );
    expect(screen.queryByText(/Ninguna hoja reconocida/)).toBeNull();
    expect(screen.queryByText("Analizando archivo")).toBeNull();
    expect(screen.queryByText("Procesados: 0")).toBeNull();

    expect(screen.queryByRole("button", { name: /Nueva importación/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(result.reset).not.toHaveBeenCalled();
    expect(result.previewImport.mutate).not.toHaveBeenCalled();
    expect(result.confirmImport.mutate).not.toHaveBeenCalled();
  });

  it("lists the exports as divided rows, not boxes inside the card", () => {
    useImportMock.mockReturnValue(makeImportResult(undefined));

    render(<ImportDataSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Exportar datos/ }));

    const tile = screen.getByTestId("export-tile-products");
    expect(tile.className).not.toMatch(/\b(rounded|bg-|border)/);
    expect(tile.parentElement!.className).toContain("divide-y");
  });
});
