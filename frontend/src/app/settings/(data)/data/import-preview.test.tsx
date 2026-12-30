import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { ImportProvider } from "@/contexts/ImportContext";
import type {
  ImportExisting,
  ImportStockChoice,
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
    newImages: 0,
    errorCount: 0,
    rejected: false,
    missingRequiredFields: [],
    columns: [],
    notices: [],
    errors: [],
    sample: [],
    existing: null,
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
    existingCount: sheets.reduce((total, sheet) => total + (sheet.existing?.matched ?? 0), 0),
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
    updated: 0,
    unchanged: 0,
    errors: 0,
    warnings: 0,
    notices: [],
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
    updated: 0,
    unchanged: 0,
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

/** The action of the top card; the one at the end says so in its name. */
const importButton = () =>
  screen.getByRole("button", { name: /^(Importar|(Crear|Actualizar|Cargar) [^(]*)$/ });
const END = { name: /\(al final de la revisión\)$/ };
const endButton = () => screen.getByRole("button", END);
const queryEndButton = () => screen.queryByRole("button", END);
/** A line of the action, said at the top and again at the end. */
const actionLine = (text: string | RegExp) => {
  const lines = screen.getAllByText(text);
  expect(lines).toHaveLength(2);
  return lines[0];
};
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
    expect(importButton()).toHaveTextContent("Crear 480 filas");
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

  it("shows which record failed, what the cell said and what to write", async () => {
    apiUpload.mockResolvedValueOnce({
      data: makePreview([
        previewSheet({
          errorCount: 1,
          errors: [{
            row: 63,
            code: "INVALID_PRICE",
            field: "salePrice",
            subject: "Producto con precio dudoso (X-1)",
            value: "25 mil",
            message: "No es un número claro. Escríbelo completo, por ejemplo 25000.",
          }],
        }),
      ]),
    } as never);
    renderPage();
    await review();

    const row = within(sheetRegion("Productos")).getByText("Fila 63").closest("li")!;
    expect(row).toHaveTextContent("Fila 63 · Producto con precio dudoso (X-1)");
    expect(within(row).getByText("Precio venta dice «25 mil»")).toBeInTheDocument();
    expect(row).toHaveTextContent("Escríbelo completo, por ejemplo 25000.");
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

    expect(importButton()).toHaveTextContent("Importar");
    expect(importButton()).toBeDisabled();
    expect(importButton()).toHaveAccessibleDescription(reason);
    // Said once: a dead button is not repeated at the end.
    expect(queryEndButton()).toBeNull();
    expect(screen.queryByTestId("preview-will-create")).toBeNull();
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
    await screen.findAllByText("Creados: 3");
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

    await screen.findAllByText("Creados: 3");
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
    expect(importButton()).toHaveTextContent("Crear 480 filas");
    expect(apiUpload).toHaveBeenCalledTimes(1);
  });

  it("says why a price list matched nothing on the finished import", async () => {
    const message =
      "Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega la columna «Nombre».";
    apiGet.mockResolvedValue({
      data: makeStatus({
        sheets: [
          statusSheet({
            status: "REJECTED",
            missingRequiredFields: ["name"],
            rejectionMessage: message,
          }),
        ],
      }),
    } as never);
    renderPage();
    await review();
    fireEvent.click(importButton());

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/Falta la columna obligatoria/)).toBeNull();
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

    await screen.findAllByText("Creados: 3");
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

const reserved = {
  row: 9,
  code: "STOCK_BELOW_RESERVED",
  message: "En «Sede principal» hay 4 unidades reservadas.",
  field: "stock",
  choices: ["replace" as const],
};
const inactive = {
  row: 7,
  code: "INACTIVE_PRODUCT",
  message: "«Filtro» está desactivado: no se actualiza ni se reactiva.",
  choices: ["keep" as const, "add" as const, "replace" as const],
};
const every: ImportStockChoice[] = ["keep", "add", "replace"];
const main = { id: "s1", name: "Sede principal", isDefault: true };
const warehouse = { id: "s2", name: "Bodega", isDefault: false };

function makeExisting(overrides: Partial<ImportExisting> = {}): ImportExisting {
  return {
    matched: 320,
    withChanges: 300,
    changesByField: {
      keep: { category: 1, salePrice: 270 },
      add: { category: 1, salePrice: 269 },
      replace: { category: 1, salePrice: 270 },
    },
    withStock: 320,
    blocked: [inactive, reserved],
    blockedCount: { keep: 1, add: 1, replace: 2 },
    willUpdate: { keep: 300, add: 315, replace: 310 },
    newCategories: ["Lubricantes"],
    withImage: { total: 0, alreadyHave: 0 },
    sites: [main],
    changes: [
      {
        row: 3,
        name: "Aceite 4T",
        sku: "A-1",
        fields: [
          { field: "salePrice", before: "1000", after: "1500" },
          { field: "taxRate", before: "0", after: "19" },
          { field: "barcode", before: "", after: "770" },
        ],
        stock: { file: 5, current: { s1: 12, s2: 2 } },
        choices: { s1: every, s2: every },
      },
      {
        row: 4,
        name: "Bujía",
        sku: "B-2",
        fields: [],
        stock: { file: 5, current: { s1: 5, s2: 1 } },
        choices: { s1: ["add"], s2: ["add", "replace"] },
      },
      {
        row: 9,
        name: "Reservado",
        sku: "R-1",
        fields: [],
        stock: { file: 1, current: { s1: 8, s2: 0 } },
        choices: { s1: ["add"], s2: ["add", "replace"] },
      },
    ],
    ...overrides,
  };
}

const notUpdated = {
  code: "NOT_UPDATED_FIELDS" as const,
  message: "En 1 producto que ya existe no se cambia lo escrito en «Tipo».",
  count: 1,
  rows: [3],
  items: ["Tipo"],
};

function withExisting(
  existing: Partial<ImportExisting> = {},
  sheet: Partial<ImportPreviewSheet> = {},
  jobId = "job-1",
) {
  return makePreview(
    [
      previewSheet({
        totalRows: 381,
        willCreate: 61,
        notices: [notUpdated],
        existing: makeExisting(existing),
        ...sheet,
      }),
    ],
    { jobId },
  );
}

async function reviewExisting(preview = withExisting()) {
  apiUpload.mockResolvedValueOnce({ data: preview } as never);
  renderPage();
  await review();
}

const radio = (name: string) => screen.getByRole("radio", { name });
const choose = (name: string) => fireEvent.click(radio(name));
const changes = () => screen.queryByRole("table", { name: "Así van a quedar" });
const columns = () =>
  within(changes()!).getAllByRole("columnheader").map((header) => header.textContent);
const changeRows = () => within(changes()!).getAllByRole("row").slice(1);
const changeRow = (name: string) => changeRows().find((item) => item.textContent!.includes(name))!;
/** What a cell says today and what it will say. */
function cell(name: string, column: string) {
  const found = changeRow(name).children[columns().indexOf(column)];
  return [
    found.querySelector("[data-before]")?.textContent,
    found.querySelector("strong")?.textContent,
  ];
}
const failing = () => screen.queryByRole("group", { name: /^Filas que no se actualizarán/ });

describe("products that already exist", () => {
  it("leaves them as they are by default and sends no body", async () => {
    await reviewExisting();

    expect(screen.getByRole("group", { name: "¿Qué hacemos con ellos?" })).toBeInTheDocument();
    expect(radio("Dejarlos como están")).toBeChecked();
    expect(radio("Actualizarlos")).not.toBeChecked();
    // Native radios of one name: the arrow keys move between them.
    expect(radio("Dejarlos como están")).toHaveAttribute(
      "name",
      radio("Actualizarlos").getAttribute("name")!,
    );
    expect(
      screen.getByRole("heading", { name: "Tu archivo trae 320 productos que ya tienes." }),
    ).toBeInTheDocument();
    const summary = actionLine("320 productos ya existen y quedan como están.");
    expect(summary.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId("preview-existing")).toHaveTextContent("320");
    // A counter at zero says nothing.
    expect(screen.queryByTestId("preview-will-not-create")).toBeNull();
    expect(screen.queryByText(/^Cambia el /)).toBeNull();
    expect(importButton()).toHaveTextContent("Crear 61 filas");

    expect(screen.queryByRole("radio", { name: "No tocar el stock" })).toBeNull();
    expect(changes()).toBeNull();
    expect(failing()).toBeNull();
    expect(screen.queryByText(/Lubricantes/)).toBeNull();
    expect(screen.queryByText(/no se cambia lo escrito/)).toBeNull();

    fireEvent.click(importButton());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost.mock.calls[0]).toEqual(["/imports/job-1/confirm"]);
  });

  it.each([
    ["No tocar el stock", "keep", "Crear 61 y actualizar 300", [7]],
    ["Sumarlas", "add", "Crear 61 y actualizar 315", [7]],
    ["Reemplazar", "replace", "Crear 61 y actualizar 310", [7, 9]],
  ])("updates with «%s»", async (label, stock, button, rows) => {
    await reviewExisting();
    choose("Actualizarlos");
    expect(radio("No tocar el stock")).toBeChecked();
    choose(label);

    expect(importButton()).toHaveTextContent(button);
    for (const row of [7, 9]) {
      expect(within(failing()!).queryByText(`Fila ${row}`) !== null).toBe(rows.includes(row));
    }
    expect(screen.getByRole("group", { name: "Se ignora" })).toHaveTextContent(
      "no se cambia lo escrito en «Tipo»",
    );
    expect(screen.getByText(/Lubricantes/)).toBeInTheDocument();
    // Only one site: there is nothing to choose.
    expect(screen.queryByRole("button", { name: "Sede del stock" })).toBeNull();

    fireEvent.click(importButton());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith("/imports/job-1/confirm", {
      products: { existing: "update", stock },
    });
  });

  it("says in a sentence what changes, then asks what to do with the quantities", async () => {
    await reviewExisting();
    choose("Actualizarlos");

    const sentence = /^Cambia el precio de venta de 270 y la categoría de 1\./;
    expect(screen.getByText(sentence)).toHaveTextContent(/El stock no se toca\.$/);
    expect(
      screen.getByRole("group", { name: "¿Y con las cantidades del archivo?" }),
    ).toBeInTheDocument();
    // The same real row in the three options.
    for (const [option, result] of [
      ["No tocar el stock", 12],
      ["Sumarlas", 17],
      ["Reemplazar", 5],
    ]) {
      expect(radio(option as string)).toHaveAccessibleDescription(
        new RegExp(`Aceite 4T: hay 12, el archivo trae 5 → quedan ${result}$`),
      );
    }

    // One row cannot take its quantity: the sentence agrees with the button.
    choose("Sumarlas");
    expect(screen.getByText(/^Cambia el precio de venta de 269/)).toHaveTextContent(
      /Las cantidades del archivo se suman al stock\.$/,
    );
    choose("Reemplazar");
    expect(screen.getByText(sentence)).toHaveTextContent(
      /El stock queda en las cantidades del archivo\.$/,
    );
  });

  it("puts the decision before the rows that fail", async () => {
    await reviewExisting(
      withExisting({}, {
        errorCount: 1,
        errors: [{ row: 31, code: "EMPTY_NAME", field: "name", value: "", message: "Falta." }],
      }),
    );

    const text = sheetRegion("Productos").textContent!;
    expect(text).toContain("Nombre: la celda está vacía");
    expect(text.indexOf("¿Qué hacemos con ellos?")).toBeLessThan(text.indexOf("Fila 31"));
  });

  it("shows a table with a column for each thing the choice changes", async () => {
    await reviewExisting();
    choose("Actualizarlos");

    expect(columns()).toEqual(["Producto", "Precio venta", "Impuesto (%)", "Código de barras"]);
    // Without the stock, a row with only a quantity changes nothing.
    expect(changeRows()).toHaveLength(1);
    expect(within(changes()!).getByRole("rowheader", { name: "Aceite 4T A-1" })).toBeInTheDocument();
    expect(cell("Aceite 4T", "Precio venta")).toEqual([formatCurrency(1000), formatCurrency(1500)]);
    expect(cell("Aceite 4T", "Impuesto (%)")).toEqual(["0 %", "19 %"]);
    expect(cell("Aceite 4T", "Código de barras")).toEqual(["Vacío", "770"]);
    expect(screen.getByText("y 299 productos más con cambios.")).toBeInTheDocument();
    expect(screen.getByText("19 productos no tienen cambios.")).toBeInTheDocument();

    choose("Sumarlas");
    expect(columns()).toEqual([
      "Producto", "Precio venta", "Impuesto (%)", "Código de barras", "Stock",
    ]);
    expect(cell("Aceite 4T", "Stock")).toEqual(["12", "17"]);
    expect(cell("Bujía", "Stock")).toEqual(["5", "10"]);
    expect(cell("Reservado", "Stock")).toEqual(["8", "9"]);
    expect(changeRow("Bujía").children[1]).toHaveTextContent("Sin cambio");
    expect(screen.getByText("y 312 productos más con cambios.")).toBeInTheDocument();
    expect(screen.getByText("4 productos no tienen cambios.")).toBeInTheDocument();

    choose("Reemplazar");
    expect(cell("Aceite 4T", "Stock")).toEqual(["12", "5"]);
    // 5 → 5 changes nothing, and row 9 would fail.
    expect(changeRows()).toHaveLength(1);
  });

  it("reads top to bottom as a decision", async () => {
    await reviewExisting();
    choose("Actualizarlos");

    const text = sheetRegion("Productos").textContent!;
    const order = [
      "Tu archivo trae",
      "¿Qué hacemos con ellos?",
      "¿Y con las cantidades del archivo?",
      "Así van a quedar",
      "Filas que no se actualizarán",
      "no tienen cambios",
    ].map((part) => text.indexOf(part));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("lists the rows the server says change with the choice at the site, 8 then 20", async () => {
    // Row 500 fails when replacing at the main site: past the 100 blocked rows listed.
    const listed = (row: number, s1: ImportStockChoice[]) => ({
      row,
      name: `Producto ${row}`,
      sku: `P-${row}`,
      fields: [{ field: "salePrice", before: "1000", after: "1500" }],
      choices: { s1, s2: every },
    });
    await reviewExisting(
      withExisting({
        sites: [main, warehouse],
        blocked: [],
        changes: [
          listed(500, ["keep", "add"]),
          ...Array.from({ length: 21 }, (_, index) => listed(600 + index, every)),
        ],
      }),
    );
    choose("Actualizarlos");
    expect(changeRows()).toHaveLength(8);
    const more = screen.getByRole("button", { name: "Ver los 20" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(changeRows()).toHaveLength(20);
    expect(screen.getByRole("button", { name: "Ver menos" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByText("Producto 500")).toBeInTheDocument();
    expect(screen.getByText("y 280 productos más con cambios.")).toBeInTheDocument();

    choose("Reemplazar");
    expect(screen.queryByText("Producto 500")).toBeNull();
    expect(changeRows()).toHaveLength(20);
    expect(screen.getByText("Producto 619")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sede del stock" }));
    fireEvent.click(screen.getByRole("option", { name: "Bodega" }));
    expect(screen.getByText("Producto 500")).toBeInTheDocument();
  });

  it("offers the same action at the end of what was read", async () => {
    await reviewExisting();
    choose("Actualizarlos");

    expect(endButton()).toHaveAccessibleName("Crear 61 y actualizar 300 (al final de la revisión)");
    expect(endButton()).toHaveTextContent("Crear 61 y actualizar 300");
    actionLine("Se crearán 61 filas.");
    expect(
      sheetRegion("Productos").compareDocumentPosition(endButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(endButton());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith("/imports/job-1/confirm", {
      products: { existing: "update", stock: "keep" },
    });
  });

  it("shows no counter at zero for a price list", async () => {
    await reviewExisting(withExisting({}, { willCreate: 0, totalRows: 320, notices: [] }));

    expect(screen.queryByTestId("preview-will-create")).toBeNull();
    expect(screen.queryByTestId("preview-will-not-create")).toBeNull();
    expect(within(sheetRegion("Productos")).getByText("320 ya existen")).toBeInTheDocument();
    expect(screen.queryByText(/\b0 (filas|se crearán)/)).toBeNull();
    expect(screen.getByText("Revisión lista.")).toBeInTheDocument();
  });

  it("warns that adding again adds again", async () => {
    await reviewExisting();
    choose("Actualizarlos");
    const warning = /importas este mismo archivo otra vez, las cantidades se suman otra vez/;
    expect(screen.queryByText(warning)).toBeNull();
    choose("Sumarlas");
    expect(screen.getByText(warning)).toBeInTheDocument();
    choose("Reemplazar");
    expect(screen.queryByText(warning)).toBeNull();
  });

  it("does not ask about stock when the file writes none", async () => {
    await reviewExisting(withExisting({ withStock: 0 }));
    choose("Actualizarlos");
    expect(screen.queryByRole("radio", { name: "No tocar el stock" })).toBeNull();
    expect(importButton()).toHaveTextContent("Crear 61 y actualizar 300");
  });

  it("asks for the site only to add or replace with several sites", async () => {
    await reviewExisting(withExisting({ sites: [main, warehouse] }));
    const site = () => screen.queryByRole("button", { name: "Sede del stock" });
    choose("Actualizarlos");
    expect(site()).toBeNull();

    choose("Sumarlas");
    expect(site()).toHaveTextContent("Sede principal");
    expect(importButton()).toHaveTextContent("Crear 61 y actualizar 315");

    fireEvent.click(site()!);
    fireEvent.click(screen.getByRole("option", { name: "Bodega" }));
    // The counts are of the default site: elsewhere, only a ceiling is known.
    expect(importButton()).toHaveTextContent("Crear 61 y actualizar hasta 319");
    expect(screen.getByText(/se calcularon con la sede principal/)).toBeInTheDocument();
    expect(cell("Aceite 4T", "Stock")).toEqual(["2", "7"]);

    fireEvent.click(importButton());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith("/imports/job-1/confirm", {
      products: { existing: "update", stock: "add", locationId: "s2" },
    });
  });

  it("sends the default site when several exist and none was picked", async () => {
    await reviewExisting(withExisting({ sites: [warehouse, main] }));
    choose("Actualizarlos");
    choose("Reemplazar");
    fireEvent.click(importButton());
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith("/imports/job-1/confirm", {
      products: { existing: "update", stock: "replace", locationId: "s1" },
    });
  });

  it("says why nothing would change, and names what an update-only file does", async () => {
    await reviewExisting(withExisting({}, { willCreate: 0, totalRows: 320 }));
    expect(importButton()).toBeDisabled();
    expect(importButton()).toHaveAccessibleDescription(/elige «Actualizarlos»/);

    choose("Actualizarlos");
    expect(importButton()).toBeEnabled();
    expect(importButton()).toHaveTextContent("Actualizar 300 productos");
  });

  it.each([
    [1, 1, "Actualizar 1 producto"],
    [1, 0, "Crear 1 fila"],
    [0, 0, "Importar"],
  ])("counts in singular (%i update, then %i)", async (willUpdate, update, label) => {
    const count = { keep: update, add: update, replace: update };
    await reviewExisting(
      withExisting(
        { matched: 1, blocked: [], blockedCount: { keep: 0, add: 0, replace: 0 }, willUpdate: count },
        { willCreate: willUpdate && !update ? 1 : 0, totalRows: 2 },
      ),
    );
    expect(
      screen.getByRole("heading", { name: "Tu archivo trae 1 producto que ya tienes." }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("1 producto ya existe y queda como está.")[0]).toBeInTheDocument();
    choose("Actualizarlos");
    expect(importButton()).toHaveTextContent(label);
    if (!update && !willUpdate) {
      expect(importButton()).toBeDisabled();
      expect(importButton()).toHaveAccessibleDescription(/No hay nada que cambiar/);
    }
  });

  it("lists at most what was sent of the failing rows and counts the rest", async () => {
    const blocked = Array.from({ length: 100 }, (_, index) => ({ ...inactive, row: index + 2 }));
    await reviewExisting(
      withExisting({ blocked, blockedCount: { keep: 130, add: 130, replace: 130 } }),
    );
    choose("Actualizarlos");
    expect(failing()).toHaveAccessibleName("Filas que no se actualizarán (130)");
    expect(
      within(failing()!).getByText("Se muestran 100 de 130 errores; faltan 30 en esta lista."),
    ).toBeInTheDocument();
  });

  it("keeps the preview and the choice when the server refuses the choice", async () => {
    apiPost.mockRejectedValueOnce(
      httpError(400, "La sede seleccionada no es válida para aplicar el stock"),
    );
    await reviewExisting();
    choose("Actualizarlos");
    choose("Sumarlas");
    fireEvent.click(importButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "La sede seleccionada no es válida para aplicar el stock",
      ),
    );
    expect(screen.getByRole("heading", { name: "Revisión del archivo" })).toBeInTheDocument();
    expect(radio("Sumarlas")).toBeChecked();
    expect(importButton()).toBeEnabled();
  });

  it("keeps the choice across navigation and drops it with another file", async () => {
    await reviewExisting();
    choose("Actualizarlos");
    choose("Sumarlas");
    navigate();
    navigate();
    expect(radio("Sumarlas")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Elegir otro archivo" }));
    apiUpload.mockResolvedValueOnce({ data: withExisting({}, {}, "job-2") } as never);
    await review();
    expect(radio("Dejarlos como están")).toBeChecked();
    choose("Actualizarlos");
    expect(radio("No tocar el stock")).toBeChecked();
  });

  it("counts apart what the import did, hiding the counts that are zero", async () => {
    apiGet.mockResolvedValue({
      data: makeStatus({
        importedCount: 61,
        updated: 300,
        unchanged: 15,
        skippedCount: 4,
        sheets: [
          statusSheet({ imported: 61, updated: 300, unchanged: 15, skipped: 4 }),
          statusSheet({ sheetId: "clientes", imported: 2 }),
        ],
      }),
    } as never);
    await reviewExisting();
    fireEvent.click(importButton());

    await screen.findAllByText("Creados: 61");
    for (const label of ["Actualizados: 300", "Sin cambios: 15", "Como estaban: 4"]) {
      // Once for the whole import and once for its sheet, never for clientes.
      expect(screen.getAllByText(label)).toHaveLength(2);
    }
    expect(screen.queryByText(/(Actualizados|Sin cambios|Como estaban): 0/)).toBeNull();
  });
});

describe("photos of the address column", () => {
  const columns = [{ header: "Imagen", field: "image" }];
  const unchanged = { keep: 0, add: 0, replace: 0 };
  const photosGroup = () =>
    screen.queryByRole("group", { name: "Fotos de los productos que ya existen" });
  const photos = (total: number, alreadyHave: number, extra: Partial<ImportExisting> = {}) =>
    withExisting({ withImage: { total, alreadyHave }, ...extra }, { columns });
  /** A file that changes nothing but photos. */
  const photoOnly = (total: number, alreadyHave: number) =>
    withExisting(
      {
        matched: 3,
        withChanges: 0,
        withStock: 0,
        willUpdate: unchanged,
        blocked: [],
        blockedCount: unchanged,
        changes: [],
        newCategories: [],
        withImage: { total, alreadyHave },
      },
      { columns, willCreate: 0, totalRows: 3, notices: [] },
    );
  const confirmed = async () => {
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    return apiPost.mock.calls[0];
  };

  it("says what the column brings, and that existing products get photos only when updated", async () => {
    await reviewExisting(photos(12, 4));

    const products = sheetRegion("Productos");
    expect(
      within(products).getByText(
        "Las fotos de la columna «Imagen» se cargan después de guardar las filas, sin frenarlas.",
      ),
    ).toBeInTheDocument();
    expect(
      within(products).getByText(
        "12 productos que ya existen traen foto en el archivo; 4 ya tienen una.",
      ),
    ).toBeInTheDocument();
    expect(within(products).getByText("Sus fotos solo se cargan si los actualizas.")).toBeInTheDocument();
    expect(photosGroup()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver columnas del archivo" }));
    // As written in the file and as what it is saved as.
    expect(screen.getAllByRole("cell", { name: "Imagen" })).toHaveLength(2);
  });

  it("counts the photos of the new products", async () => {
    await reviewExisting(withExisting({}, { columns, newImages: 61 }));

    expect(
      within(sheetRegion("Productos")).getByText(
        /^Los productos nuevos traen 61 fotos\. Las fotos de la columna «Imagen» se cargan/,
      ),
    ).toBeInTheDocument();
  });

  it("asks what to do with existing photos and sends only a replacement", async () => {
    await reviewExisting(photos(12, 4));
    choose("Actualizarlos");

    expect(photosGroup()).toBeInTheDocument();
    expect(radio("Solo las que faltan")).toBeChecked();
    actionLine(/se actualizan 300\. Además se cargan 8 fotos\./);
    choose("Reemplazar las que ya tienen");
    actionLine(/Además se cargan 12 fotos\./);
    fireEvent.click(importButton());

    expect(await confirmed()).toEqual([
      "/imports/job-1/confirm",
      { products: { existing: "update", stock: "keep", images: "replace" } },
    ]);
  });

  it("can confirm a file that only adds photos, and says so", async () => {
    await reviewExisting(photoOnly(3, 1));
    expect(importButton()).toBeDisabled();

    choose("Actualizarlos");

    actionLine("3 productos ya existen: sus datos no cambian; se cargan 2 fotos.");
    choose("Reemplazar las que ya tienen");
    expect(screen.getByRole("button", { name: "Cargar 3 fotos" })).toBeEnabled();
    choose("Solo las que faltan");
    fireEvent.click(screen.getByRole("button", { name: "Cargar 2 fotos" }));
    expect(await confirmed()).toEqual([
      "/imports/job-1/confirm",
      { products: { existing: "update", stock: "keep" } },
    ]);
  });

  it("says how to load them when every product already has one", async () => {
    await reviewExisting(photoOnly(2, 2));
    choose("Actualizarlos");

    expect(importButton()).toHaveAccessibleDescription(
      "No hay nada que cambiar: no hay filas para crear y ningún producto cambiaría. Para cambiar sus fotos, elige «Reemplazar las que ya tienen».",
    );
  });

  it("does not ask when none of them has a photo", async () => {
    await reviewExisting(photoOnly(3, 0));
    choose("Actualizarlos");

    expect(photosGroup()).toBeNull();
    expect(screen.getByRole("button", { name: "Cargar 3 fotos" })).toBeEnabled();
  });

  it("lists bad addresses among what is ignored", async () => {
    await reviewExisting(
      makePreview([
        previewSheet({
          columns,
          notices: [
            {
              code: "INVALID_IMAGE_URL",
              message: "1 producto con una dirección de foto no válida: esa foto no se carga.",
              count: 1,
              rows: [4],
              items: [],
            },
          ],
        }),
      ]),
    );

    expect(screen.getByRole("group", { name: "Se ignora" })).toHaveTextContent(
      "dirección de foto no válida",
    );
  });

  const images = (overrides: Partial<NonNullable<ImportFullJobStatus["images"]>> = {}) => ({
    status: "RUNNING" as const,
    total: 40,
    saved: 2,
    skipped: 0,
    failed: 0,
    errors: [],
    ...overrides,
  });
  const finished = images({
    status: "COMPLETED" as never,
    saved: 37,
    skipped: 2,
    failed: 1,
    errors: [{ row: 7, message: "No se pudo copiar la foto desde la dirección." }] as never,
  });
  const rowError = {
    rowIndex: 9,
    sheetId: "productos" as const,
    errorCode: "INVALID_PRICE",
    message: "Precio de venta inválido",
    mappedData: { name: "Pan" },
    editableFields: ["name"],
    retried: false,
    retriedSuccess: false,
  };

  async function importWith(status: ImportFullJobStatus) {
    apiGet.mockResolvedValue({ data: status } as never);
    renderPage();
    await review();
    fireEvent.click(importButton());
    await screen.findByRole("progressbar", { name: "Fotos cargadas" });
  }

  it("shows the photos apart from the rows, then what failed and why", async () => {
    await importWith(makeStatus({ images: images(), errorCount: 1, errors: [rowError] }));

    expect(screen.getByText("La importación terminó. Faltan 38 fotos.")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: "Fotos cargadas" });
    expect(bar).toHaveAttribute("aria-valuenow", "2");
    expect(bar).toHaveAttribute("aria-valuemax", "40");
    expect(screen.getByText("Precio de venta inválido")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reintentar fotos" })).toBeNull();
    // Announced once, without the running count.
    expect(screen.getByTestId("photos-announcement")).toHaveTextContent(
      /^La importación terminó\. Las fotos se están cargando\.$/,
    );
    expect(screen.getByTestId("photos-announcement")).toHaveAttribute("role", "status");

    apiGet.mockResolvedValue({ data: makeStatus({ images: finished }) } as never);
    expect(
      await screen.findByText("Fila 7", undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("No se pudo copiar la foto desde la dirección.")).toBeInTheDocument();
    expect(screen.getByTestId("photos-announcement")).toHaveTextContent(
      "Carga de fotos terminada: 37 guardadas, 2 ya tenían foto, 1 con error.",
    );
    expect(screen.getByRole("heading", { name: "Fotos" })).toHaveFocus();
  });

  it("retries the failed photos and follows them again", async () => {
    await importWith(makeStatus({ images: finished }));
    const again = makeStatus({ images: images({ total: 40, saved: 37, skipped: 2 }) });
    apiPost.mockResolvedValueOnce({ data: again } as never);
    apiGet.mockResolvedValue({ data: again } as never);

    fireEvent.click(screen.getByRole("button", { name: "Reintentar fotos" }));

    expect(await screen.findByText("La importación terminó. Falta 1 foto.")).toBeInTheDocument();
    expect(apiPost).toHaveBeenLastCalledWith("/imports/job-1/retry-images");
    expect(screen.getByRole("heading", { name: "Fotos" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Reintentar fotos" })).toBeNull();
  });

  it("says why the photos could not be retried", async () => {
    await importWith(makeStatus({ images: finished }));
    apiPost.mockRejectedValueOnce(httpError(409, "Las fotos ya se están cargando"));

    fireEvent.click(screen.getByRole("button", { name: "Reintentar fotos" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Las fotos ya se están cargando"));
  });
});
