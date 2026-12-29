import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { ImportProvider } from "@/contexts/ImportContext";
import type {
  ImportFullJobStatus,
  ImportPreview,
  ImportPreviewSheet,
  ImportSheetStatus,
} from "@/types";
import ImportDataSettingsPage from "./page";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => toast }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", organizationId: "a" } }),
}));
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    post: vi.fn(),
    postWithFormData: vi.fn(),
    downloadData: vi.fn(),
    exportData: vi.fn(),
  },
}));

const apiGet = vi.mocked(api.get);
const apiPost = vi.mocked(api.post);
const apiUpload = vi.mocked(api.postWithFormData);

function previewSheet(overrides: Partial<ImportPreviewSheet> = {}): ImportPreviewSheet {
  return {
    sheetId: "productos",
    totalRows: 3,
    willCreate: 3,
    errorCount: 0,
    rejected: false,
    missingRequiredFields: [],
    columns: [],
    notices: [],
    errors: [],
    sample: [],
    ...overrides,
  };
}

const richProducts = previewSheet({
  totalRows: 482,
  willCreate: 480,
  errorCount: 2,
  columns: [
    { header: "Nombre", field: "name" },
    { header: "Color", field: null },
  ],
  notices: [
    {
      code: "UNKNOWN_COLUMNS",
      message: "Se ignora una columna que el importador no reconoce: «Color».",
      count: 1,
      rows: [],
      items: ["Color"],
    },
    {
      code: "COST_INFERRED",
      message: "8 productos sin precio de costo: se toma el precio de venta como costo.",
      count: 8,
      rows: [2, 3, 4, 5, 6],
      items: [],
    },
  ],
  errors: [
    { row: 14, code: "INVALID_FIELD", message: "«Nombre» supera el máximo de 200 caracteres", field: "name" },
    { row: 30, code: "DUPLICATE_SKU", message: "SKU duplicado", field: "sku" },
  ],
  sample: [
    {
      row: 2,
      values: { name: "Aceite 4T", type: "PRODUCT", salePrice: "32000", tracksStock: "Sí" },
    },
  ],
});

const rejectedCustomers = previewSheet({
  sheetId: "clientes",
  totalRows: 30,
  willCreate: 0,
  rejected: true,
  rejectionMessage: "Falta la columna obligatoria: «Tipo de Documento».",
  missingRequiredFields: ["documentType"],
  columns: [{ header: "Nombre", field: "name" }],
});

function makePreview(
  sheets: ImportPreviewSheet[] = [richProducts, rejectedCustomers],
  overrides: Partial<ImportPreview> = {},
): ImportPreview {
  const sum = (key: "totalRows" | "willCreate" | "errorCount") =>
    sheets.reduce((total, sheet) => total + sheet[key], 0);
  return {
    jobId: "job-1",
    fileName: "catalogo.xlsx",
    totalRows: sum("totalRows"),
    willCreate: sum("willCreate"),
    errorCount: sum("errorCount"),
    ignoredSheets: [],
    sheets,
    ...overrides,
  };
}

function statusSheet(overrides: Partial<ImportSheetStatus> = {}): ImportSheetStatus {
  return {
    sheetId: "productos",
    status: "COMPLETED",
    totalRows: 3,
    processedRows: 3,
    imported: 3,
    skipped: 0,
    errors: 0,
    warnings: 0,
    notices: [],
    rowErrors: [],
    ...overrides,
  };
}

function makeStatus(overrides: Partial<ImportFullJobStatus> = {}): ImportFullJobStatus {
  return {
    jobId: "job-1",
    status: "COMPLETED",
    totalRows: 3,
    processedRows: 3,
    importedCount: 3,
    skippedCount: 0,
    errorCount: 0,
    warningCount: 0,
    ignoredSheets: [],
    sheets: [statusSheet()],
    errors: [],
    ...overrides,
  };
}

function httpError(status: number, message: string) {
  return { isAxiosError: true, response: { status, data: { message } } };
}

/** Leaving unmounts the page; the provider stays, as in the app. */
function App() {
  const [away, setAway] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setAway((current) => !current)}>
        Cambiar de página
      </button>
      {!away && <ImportDataSettingsPage />}
    </>
  );
}

const navigate = () =>
  fireEvent.click(screen.getByRole("button", { name: "Cambiar de página" }));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ImportProvider>
        <App />
      </ImportProvider>
    </QueryClientProvider>,
  );
}

function chooseFile(name = "catalogo.xlsx") {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["x"], name);
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}

async function review() {
  const file = chooseFile();
  fireEvent.click(screen.getByRole("button", { name: "Revisar archivo" }));
  await screen.findByRole("heading", { name: "Revisión del archivo" });
  return file;
}

const importButton = () => screen.getByRole("button", { name: /^Importar \S+ filas?$/ });
const sheetRegion = (name: string) => screen.getByRole("region", { name });
const fileChoice = () => document.querySelector('input[type="file"]') as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  apiUpload.mockResolvedValue({ data: makePreview() } as never);
  apiPost.mockResolvedValue({ data: { jobId: "job-1", totalRows: 512, sheets: [] } } as never);
  apiGet.mockResolvedValue({ data: makeStatus() } as never);
});

describe("import preview", () => {
  it("previews the file and starts nothing before the person confirms", async () => {
    renderPage();
    expect(screen.getByText(/Al revisar el archivo no se guarda nada/)).toBeInTheDocument();
    const file = await review();

    expect(apiUpload).toHaveBeenCalledTimes(1);
    const [url, body] = apiUpload.mock.calls[0];
    expect(url).toBe("/imports/full/preview");
    expect((body as FormData).get("file")).toBe(file);
    expect(apiPost).not.toHaveBeenCalled();
    expect(apiGet).not.toHaveBeenCalled();

    const heading = screen.getByRole("heading", { name: "Revisión del archivo" });
    expect(heading).toHaveFocus();
    expect(screen.getByText("catalogo.xlsx")).toBeInTheDocument();
    expect(screen.getByTestId("preview-will-create")).toHaveTextContent("480");
    expect(screen.getByTestId("preview-will-not-create")).toHaveTextContent("32");
    expect(screen.getByText(/El importador asume datos en: Productos/)).toBeInTheDocument();
    expect(screen.getByText(/puedes corregirlas en el archivo/i)).toHaveTextContent(
      /una por una después de importar/,
    );
    expect(importButton()).toHaveTextContent("Importar 480 filas");
    expect(screen.getByText("Revisión lista: 480 filas se crearán.")).toBeInTheDocument();
    expect(screen.queryByTestId("import-dropzone")).toBeNull();
  });

  it("shows that the file is being analyzed", async () => {
    let finish!: () => void;
    apiUpload.mockImplementationOnce(
      () => new Promise((resolve) => { finish = () => resolve({ data: makePreview() } as never); }),
    );
    renderPage();
    chooseFile();
    fireEvent.click(screen.getByRole("button", { name: "Revisar archivo" }));

    expect(await screen.findByText("Analizando el archivo…")).toBeInTheDocument();
    expect(screen.queryByTestId("import-dropzone")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revisar archivo" })).toBeNull();

    await act(async () => finish());
    expect(screen.queryByText("Analizando el archivo…")).toBeNull();
    expect(importButton()).toBeInTheDocument();
  });

  it("keeps the file and says why when it cannot be reviewed", async () => {
    apiUpload.mockRejectedValueOnce(httpError(422, "El archivo no contiene filas para importar"));
    renderPage();
    chooseFile();
    fireEvent.click(screen.getByRole("button", { name: "Revisar archivo" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("El archivo no contiene filas para importar"),
    );
    expect(screen.getByRole("button", { name: "Revisar archivo" })).toBeEnabled();
    expect(screen.getByText("catalogo.xlsx")).toBeInTheDocument();
  });

  it("orders each sheet: result, notices of both kinds, errors, sample and columns", async () => {
    renderPage();
    await review();

    const sheet = sheetRegion("Productos");
    expect(within(sheet).getByText("480 se crearán, 2 con error")).toBeInTheDocument();

    const assumed = within(sheet).getByRole("group", { name: "Se asume" });
    expect(assumed).toHaveTextContent("se toma el precio de venta como costo");
    expect(assumed).toHaveTextContent("Filas 2, 3, 4, 5, 6 y 3 más");
    expect(assumed).not.toHaveTextContent("Color");
    const ignored = within(sheet).getByRole("group", { name: "Se ignora" });
    expect(ignored).toHaveTextContent("«Color»");

    const row = within(sheet).getByText("Fila 14").closest("li")!;
    expect(row).toHaveTextContent("Dato no válido");
    expect(row).toHaveTextContent("Nombre");
    expect(row).toHaveTextContent("supera el máximo de 200 caracteres");

    const text = sheet.textContent!;
    expect(text.indexOf("480 se crearán")).toBeLessThan(text.indexOf("Se asume"));
    expect(text.indexOf("Se ignora")).toBeLessThan(text.indexOf("Fila 14"));

    const sampleToggle = within(sheet).getByRole("button", { name: "Ver datos de ejemplo" });
    expect(sampleToggle).toHaveAttribute("aria-expanded", "false");
    expect(within(sheet).queryByRole("table")).toBeNull();
    fireEvent.click(sampleToggle);
    expect(sampleToggle).toHaveAttribute("aria-expanded", "true");
    const sample = within(sheet).getByRole("table", { name: "Datos de ejemplo de Productos" });
    expect(within(sample).getByRole("columnheader", { name: "Precio venta" })).toBeInTheDocument();
    expect(within(sample).getByRole("columnheader", { name: "Tipo" })).toBeInTheDocument();
    expect(within(sample).getByRole("cell", { name: "Producto" })).toBeInTheDocument();
    expect(sample.textContent).toContain(formatCurrency(32000));
    expect(within(sample).getByRole("cell", { name: "Sí" })).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Ver columnas del archivo" }));
    const columns = within(sheet).getByRole("table", { name: "Columnas de Productos" });
    expect(within(columns).getByRole("row", { name: "Nombre Nombre" })).toBeInTheDocument();
    expect(within(columns).getByRole("row", { name: "Color Se ignora" })).toBeInTheDocument();
  });

  it("shows the columns of a disabled module as ignored, not assumed", async () => {
    apiUpload.mockResolvedValueOnce({
      data: makePreview([
        previewSheet({
          sheetId: "clientes",
          notices: [{
            code: "DISABLED_COLUMNS",
            message: "El módulo de vehículos está desactivado: se ignora la columna «Placa».",
            count: 1,
            rows: [],
            items: ["Placa"],
          }],
        }),
      ]),
    } as never);
    renderPage();
    await review();

    const sheet = sheetRegion("Clientes");
    expect(within(sheet).getByRole("group", { name: "Se ignora" })).toHaveTextContent(
      "se ignora la columna «Placa»",
    );
    expect(within(sheet).queryByRole("group", { name: "Se asume" })).toBeNull();
    expect(screen.queryByText(/El importador asume datos en/)).toBeNull();
  });

  it("does not take the focus when the page is first opened", () => {
    renderPage();
    expect(fileChoice()).not.toHaveFocus();
  });

  it("says why a whole sheet is rejected", async () => {
    renderPage();
    await review();

    const sheet = sheetRegion("Clientes");
    expect(within(sheet).getByText("Rechazada")).toBeInTheDocument();
    expect(within(sheet).getByText("No se creará ninguna de sus 30 filas")).toBeInTheDocument();
    expect(
      within(sheet).getByText("Falta la columna obligatoria: «Tipo de Documento»."),
    ).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Ver datos de ejemplo" })).toBeNull();
  });

  it("keeps a sheet with nothing to say short and names ignored sheets", async () => {
    apiUpload.mockResolvedValueOnce({
      data: makePreview([previewSheet({ sheetId: "proveedores" })], {
        ignoredSheets: ["Notas", "Hoja vieja"],
      }),
    } as never);
    renderPage();
    await review();

    const sheet = sheetRegion("Proveedores");
    expect(within(sheet).getByText("3 se crearán")).toBeInTheDocument();
    expect(within(sheet).queryByRole("group")).toBeNull();
    expect(within(sheet).queryByRole("list")).toBeNull();
    expect(
      screen.getByText("Se ignoran hojas que el importador no reconoce: «Notas», «Hoja vieja»."),
    ).toBeInTheDocument();
  });

  it("says how many errors the server did not send", async () => {
    const errors = Array.from({ length: 100 }, (_, index) => ({
      row: index + 2,
      code: "INVALID_PRICE",
      message: "Precio de venta inválido",
    }));
    apiUpload.mockResolvedValueOnce({
      data: makePreview([previewSheet({ totalRows: 243, errorCount: 240, errors })]),
    } as never);
    renderPage();
    await review();

    expect(
      screen.getByText("Se muestran 100 de 240 errores; faltan 140 en esta lista."),
    ).toBeInTheDocument();
  });

  it.each([
    [{ totalRows: 30, rejected: true, rejectionMessage: "Falta la columna." }, /todas las hojas fueron rechazadas/],
    [{ totalRows: 2, errorCount: 2 }, /ninguna fila se puede crear/i],
  ])("disables the import and says why with nothing to create (%#)", async (sheet, reason) => {
    apiUpload.mockResolvedValueOnce({
      data: makePreview([previewSheet({ ...sheet, willCreate: 0 })]),
    } as never);
    renderPage();
    await review();

    expect(importButton()).toHaveTextContent("Importar 0 filas");
    expect(importButton()).toBeDisabled();
    expect(importButton()).toHaveAccessibleDescription(reason);
    fireEvent.click(importButton());
    expect(apiPost).not.toHaveBeenCalled();
  });

  it("confirms once and follows the job", async () => {
    let finish!: () => void;
    apiPost.mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = () => resolve({ data: { jobId: "job-1", totalRows: 512, sheets: [] } } as never);
      }),
    );
    renderPage();
    await review();
    fireEvent.click(importButton());

    await waitFor(() => expect(importButton()).toBeDisabled());
    expect(screen.getByRole("button", { name: "Elegir otro archivo" })).toBeDisabled();
    fireEvent.click(importButton());
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiPost).toHaveBeenCalledWith("/imports/job-1/confirm");

    await act(async () => finish());
    await screen.findAllByText("Importados: 3");
    expect(apiGet).toHaveBeenCalledWith("/imports/job-1/status");
    expect(toast.success).toHaveBeenCalledWith("Importación iniciada correctamente");
    expect(screen.queryByRole("heading", { name: "Revisión del archivo" })).toBeNull();
  });

  it("goes back to the file choice without confirming", async () => {
    renderPage();
    await review();
    fireEvent.click(screen.getByRole("button", { name: "Elegir otro archivo" }));

    expect(screen.queryByRole("heading", { name: "Revisión del archivo" })).toBeNull();
    expect(screen.getByTestId("import-dropzone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revisar archivo" })).toBeDisabled();
    // Focusable: a `hidden` input cannot be reached with the keyboard.
    expect(fileChoice()).not.toHaveClass("hidden");
    expect(fileChoice()).toHaveFocus();
    expect(apiPost).not.toHaveBeenCalled();
    navigate();
    navigate();
    expect(screen.queryByRole("heading", { name: "Revisión del archivo" })).toBeNull();
  });

  it("asks for the file again when the preview expired", async () => {
    apiPost.mockRejectedValueOnce(httpError(404, "No se encontró la importación solicitada"));
    renderPage();
    await review();
    fireEvent.click(importButton());

    await screen.findByTestId("import-dropzone");
    expect(toast.error).toHaveBeenCalledWith(
      "La revisión venció. Elige el archivo de nuevo.",
    );
    expect(screen.queryByRole("heading", { name: "Revisión del archivo" })).toBeNull();
    expect(screen.getByRole("button", { name: "Revisar archivo" })).toBeDisabled();
    expect(fileChoice()).toHaveFocus();
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("moves to the status of a job that was already confirmed", async () => {
    apiPost.mockRejectedValueOnce(httpError(409, "La importación ya fue confirmada"));
    renderPage();
    await review();
    fireEvent.click(importButton());

    await screen.findAllByText("Importados: 3");
    expect(apiGet).toHaveBeenCalledWith("/imports/job-1/status");
    expect(screen.queryByRole("heading", { name: "Revisión del archivo" })).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps the preview when confirming fails for another reason", async () => {
    apiPost.mockRejectedValueOnce(httpError(500, "Error interno"));
    renderPage();
    await review();
    fireEvent.click(importButton());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Error interno"));
    expect(importButton()).toBeEnabled();
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("keeps the preview while the person moves around the app", async () => {
    let finish!: () => void;
    apiUpload.mockImplementationOnce(
      () => new Promise((resolve) => { finish = () => resolve({ data: makePreview() } as never); }),
    );
    renderPage();
    chooseFile();
    fireEvent.click(screen.getByRole("button", { name: "Revisar archivo" }));
    await screen.findByText("Analizando el archivo…");
    navigate();
    await act(async () => finish());
    navigate();

    expect(screen.getByRole("heading", { name: "Revisión del archivo" })).toBeInTheDocument();
    expect(importButton()).toHaveTextContent("Importar 480 filas");
    expect(apiUpload).toHaveBeenCalledTimes(1);
  });

  it("shows the notices and rejection reasons on the finished import", async () => {
    apiGet.mockResolvedValue({
      data: makeStatus({
        ignoredSheets: ["Notas"],
        sheets: [
          statusSheet({
            warnings: 1,
            notices: [{
              code: "SKU_GENERATED",
              message: "1 producto sin SKU: se le genera uno automático.",
              count: 1,
              rows: [7],
              items: [],
            }],
          }),
          statusSheet({
            sheetId: "clientes",
            status: "REJECTED",
            missingRequiredFields: ["documentType", "documentNumber"],
          }),
          statusSheet({
            sheetId: "proveedores",
            status: "REJECTED",
            planLimitRejected: true,
            planLimitMessage: "Supera el límite del plan (50/50)",
          }),
          statusSheet({
            sheetId: "usuarios",
            status: "REJECTED",
            roleRejected: true,
            roleRejectedMessage: "Solo un administrador puede importar la hoja Usuarios",
          }),
        ],
      }),
    } as never);
    renderPage();
    await review();
    fireEvent.click(importButton());

    await screen.findAllByText("Importados: 3");
    const assumed = screen.getByRole("group", { name: "Se asume" });
    expect(assumed).toHaveTextContent("1 producto sin SKU");
    expect(assumed).toHaveTextContent("Fila 7");
    expect(
      screen.getByText("Faltan las columnas obligatorias: «Tipo de documento», «N° documento»."),
    ).toBeInTheDocument();
    expect(screen.getByText("Supera el límite del plan (50/50)")).toBeInTheDocument();
    expect(screen.getByText("Solo un administrador puede importar la hoja Usuarios")).toBeInTheDocument();
    expect(
      screen.getByText("Se ignora una hoja que el importador no reconoce: «Notas»."),
    ).toBeInTheDocument();
  });
});
