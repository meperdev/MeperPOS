import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import type { Product } from "@/types";

const useProductsMock = vi.fn();
const refetchMock = vi.fn();
const apiGetMock = vi.hoisted(() => vi.fn());
const toastState = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: apiGetMock },
}));

vi.mock("@/hooks/useProducts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProducts")>()),
  useProducts: () => useProductsMock(),
}));

vi.mock("@/contexts/ToastContext", () => ({ useToast: () => toastState }));

import { PurchaseOrderItemEditor, type PurchaseOrderItemRow } from "./PurchaseOrderItemEditor";

const searchField = () => screen.getByRole("combobox", { name: /buscar producto/i });

function search(result: {
  data?: unknown;
  isError?: boolean;
  isFetching?: boolean;
  isPlaceholderData?: boolean;
}) {
  useProductsMock.mockReturnValue({
    data: undefined,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    refetch: refetchMock,
    ...result,
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("PurchaseOrderItemEditor product search", () => {
  // S20: a failed search says so and offers a retry, never "Sin resultados".
  it("says a failed search failed and retries it", async () => {
    const user = userEvent.setup();
    search({ isError: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.type(searchField(), "leche");

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("No se pudieron cargar los productos.")).toBeTruthy();
    expect(screen.queryByText("Sin resultados para esa búsqueda")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(searchField()).toHaveAttribute("aria-expanded", "false");

    await user.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(refetchMock).toHaveBeenCalledTimes(1);
    expect(searchField()).toHaveValue("leche");
  });

  it("reaches the retry with the keyboard", async () => {
    const user = userEvent.setup();
    search({ isError: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());
    await user.tab();

    expect(screen.getByRole("button", { name: "Reintentar" })).toHaveFocus();
  });

  it("says it is searching, not that nothing matched, while the answer is on its way", async () => {
    const user = userEvent.setup();
    search({ isFetching: true });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());

    expect(screen.getByText("Buscando…")).toBeTruthy();
    expect(screen.queryByText("Sin resultados para esa búsqueda")).toBeNull();
  });

  it("still says there are no results when the search answered empty", async () => {
    const user = userEvent.setup();
    search({ data: { data: [] } });
    render(<PurchaseOrderItemEditor rows={[]} onChange={vi.fn()} />);

    await user.click(searchField());

    expect(screen.getByText("Sin resultados para esa búsqueda")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PurchaseOrderItemEditor table", () => {
  // S12.1 and S12.6: a long name wraps instead of pushing the table sideways,
  // and the figure columns are numeric cells.
  it("wraps product names and marks the figure columns as numeric", () => {
    search({ data: { data: [] } });
    render(
      <PurchaseOrderItemEditor
        rows={[
          {
            tempId: "row-1",
            productId: "prod-1",
            productName: "Producto Uno",
            productSku: "SKU-1",
            qtyOrdered: 2,
            unitCost: 100,
            taxRate: 19,
          },
        ]}
        onChange={vi.fn()}
      />,
    );

    const table = within(screen.getByRole("table"));
    expect(table.getByText("Producto Uno")).not.toHaveClass("truncate");
    for (const name of ["Cant.", "Costo unit.", "IVA %", "Subtotal"]) {
      expect(table.getByRole("columnheader", { name })).toHaveClass("text-right", "tabular-nums");
    }
  });
});

function makeProduct(id: string, name: string, sku: string, barcode: string | null): Product {
  return {
    id,
    name,
    sku,
    barcode,
    description: null,
    costPrice: 1000,
    salePrice: 1500,
    taxRate: 19,
    stock: 10,
    minStock: 1,
    imageUrl: null,
    categoryId: "cat-1",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
  };
}

const RICE = makeProduct("a", "Arroz", "ARR-1", "7701000000001");
const BEANS = makeProduct("b", "Frijol", "FRI-1", "7702000000002");
const OIL = makeProduct("c", "Aceite", "ACE-1", "7703000000003");

const rowOf = (product: Product, qtyOrdered = 1): PurchaseOrderItemRow => ({
  tempId: `row-${product.id}`,
  productId: product.id,
  productName: product.name,
  productSku: product.sku,
  qtyOrdered,
  unitCost: 1000,
  taxRate: 19,
});

const onChangeSpy = vi.fn();

/** The controlled parent: a new `onChange` on every render, as a page may give. */
function Order({ initial = [] }: { initial?: PurchaseOrderItemRow[] }) {
  const [rows, setRows] = useState(initial);
  const [renders, setRenders] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setRenders(renders + 1)}>
        Redibujar {renders}
      </button>
      <PurchaseOrderItemEditor
        rows={rows}
        onChange={(next) => {
          onChangeSpy(next);
          setRows(next);
        }}
      />
    </>
  );
}

/** Name and quantity of every line, in order. */
const orderLines = () =>
  screen.queryByRole("table")
    ? within(screen.getByRole("table"))
        .getAllByRole<HTMLInputElement>("textbox", { name: /^Cantidad de / })
        .map((input) => [input.labels![0].textContent!.replace("Cantidad de ", ""), input.value])
    : [];
const tableField = (name: string) =>
  within(screen.getByRole("table")).getByRole<HTMLInputElement>("textbox", { name });

/**
 * Time between keys is what tells a reader from a person, so the test owns the
 * clock instead of depending on how fast this machine types.
 */
let keyGap = 5;
/** Time that passes before the next key, on top of its gap. */
let pause = 0;
function controlKeyTimes() {
  let clock = 0;
  const times = new WeakMap<Event, number>();
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(function (this: Event) {
    if (!times.has(this)) {
      times.set(this, (clock += keyGap + pause));
      pause = 0;
    }
    return times.get(this)!;
  });
}

let user: ReturnType<typeof userEvent.setup>;

const scan = async (code: string) => {
  keyGap = 5;
  pause = 1000;
  await user.keyboard(`${code}{Enter}`);
};
const typeByHand = async (text: string) => {
  keyGap = 200;
  await user.keyboard(text);
};

/** What the products list answers: everything whose name or code contains the text. */
const listAnswer = (catalogue: Product[], text: string) => ({
  data: {
    data: catalogue.filter((product) =>
      [product.name, product.sku, product.barcode ?? ""].some((value) =>
        value.toLowerCase().includes(text.toLowerCase()),
      ),
    ),
  },
});

/** Holds every lookup until the test releases it. */
function holdLookups() {
  const pending = new Map<string, () => void>();
  apiGetMock.mockImplementation(
    (_url: string, params: { search: string }) =>
      new Promise((resolve) =>
        pending.set(params.search, () => resolve(listAnswer([RICE, BEANS, OIL], params.search))),
      ),
  );
  return async (code: string) => {
    await act(async () => pending.get(code)!());
  };
}

const lookups = () => apiGetMock.mock.calls.map(([, params]) => params.search);

function scannerSetup() {
  apiGetMock.mockReset();
  apiGetMock.mockImplementation(async (_url: string, params: { search: string }) =>
    listAnswer([RICE, BEANS, OIL], params.search),
  );
  search({ data: { data: [] } });
  user = userEvent.setup();
  controlKeyTimes();
}

describe("PurchaseOrderItemEditor Enter in the search field", () => {
  beforeEach(() => {
    scannerSetup();
  });
  afterEach(() => vi.restoreAllMocks());

  // D18: the list still answers the previous text.
  it("D18: adds nothing and keeps the list while it answers another text", async () => {
    search({ data: { data: [RICE] }, isPlaceholderData: true });
    render(<Order />);
    await user.click(searchField());

    await typeByHand("frij{Enter}");

    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(searchField()).toHaveValue("frij");
    expect(toastState.error).not.toHaveBeenCalled();
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it.each([
    ["barcode", "77020000"],
    ["SKU", "ace-1"],
  ])("D18: adds the exact %s match before the first of the list", async (kind, text) => {
    const contains = makeProduct("x", "Primero", `${text}-9`, `${text}99`);
    const exact =
      kind === "barcode"
        ? makeProduct("y", "Exacto", "Z-1", text)
        : makeProduct("y", "Exacto", text.toUpperCase(), null);
    search({ data: { data: [contains, exact] } });
    render(<Order />);
    await user.click(searchField());
    await typeByHand(text);
    // What Enter adds is what the list highlights.
    expect(screen.getByRole("option", { name: /Exacto/ })).toHaveAttribute("aria-selected", "true");

    await typeByHand("{Enter}");

    expect(orderLines()).toEqual([["Exacto", "1"]]);
  });

  it("D18: prefers the barcode match to another product's SKU", async () => {
    const bySku = makeProduct("x", "Por SKU", "5555", null);
    const byBarcode = makeProduct("y", "Por barras", "Z-1", "5555");
    search({ data: { data: [bySku, byBarcode] } });
    render(<Order />);
    await user.click(searchField());

    await typeByHand("5555{Enter}");

    expect(orderLines()).toEqual([["Por barras", "1"]]);
  });

  it("D18: a highlight moved with the arrows wins over the exact match", async () => {
    const exact = makeProduct("x", "Exacto", "5555", null);
    const other = makeProduct("y", "Otro", "55550", null);
    search({ data: { data: [exact, other] } });
    render(<Order />);
    await user.click(searchField());

    await typeByHand("5555{ArrowDown}{Enter}");

    expect(orderLines()).toEqual([["Otro", "1"]]);
  });

  it("adds the first of the list when nothing matches exactly, and focuses its quantity", async () => {
    search({ data: { data: [RICE, BEANS] } });
    render(<Order />);
    await user.click(searchField());

    await typeByHand("770{Enter}");

    expect(orderLines()).toEqual([["Arroz", "1"]]);
    expect(screen.getAllByLabelText("Cantidad de Arroz")).toContain(document.activeElement);
  });

  it.each(["Enter", "a click"])("still says a product is already in the order on %s", async (how) => {
    search({ data: { data: [RICE] } });
    render(<Order initial={[rowOf(RICE, 3)]} />);
    await user.click(searchField());

    if (how === "Enter") await typeByHand("{Enter}");
    else await user.click(screen.getByRole("option", { name: /Arroz/ }));

    expect(toastState.error).toHaveBeenCalledWith("Ese producto ya está en la orden");
    expect(onChangeSpy).not.toHaveBeenCalled();
  });
});

describe("PurchaseOrderItemEditor barcode reader", () => {
  beforeEach(() => {
    scannerSetup();
  });
  afterEach(() => vi.restoreAllMocks());

  it("D19: looks the code up in the active products and adds it from anywhere", async () => {
    render(<Order />);

    await scan(RICE.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "1"]]));
    expect(apiGetMock).toHaveBeenCalledWith(
      "/products",
      { search: RICE.barcode, status: "active", limit: 200 },
      { timeout: 8000 },
    );
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("D19: a scan in the search field adds the product and leaves no code in it", async () => {
    render(<Order />);
    await user.click(searchField());

    await scan(RICE.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "1"]]));
    expect(searchField()).toHaveValue("");
  });

  it.each([
    ["quantity", "Cantidad de Arroz", "3"],
    ["cost", "Costo unitario de Arroz", "1.000"],
  ])("D19: a scan with the focus on a %s keeps it and adds the product", async (_kind, name, value) => {
    render(<Order initial={[rowOf(RICE, 3)]} />);
    const field = tableField(name);
    await user.click(field);

    await scan(BEANS.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "3"], ["Frijol", "1"]]));
    expect(field).toHaveValue(value);
    // The focus does not jump to the scanned line.
    expect(field).toHaveFocus();
    expect(onChangeSpy.mock.lastCall![0][0]).toEqual(rowOf(RICE, 3));
  });

  // The field shows whole pesos, so giving it its text back is not enough.
  it("D19: a scan with the focus on a cost keeps its cents", async () => {
    const row = { ...rowOf(RICE, 3), unitCost: 1234.56 };
    render(<Order initial={[row]} />);
    await user.click(tableField("Costo unitario de Arroz"));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "3"], ["Frijol", "1"]]));
    expect(onChangeSpy.mock.lastCall![0][0]).toEqual(row);
  });

  it("D19: looks scans up one at a time and keeps what changed while waiting", async () => {
    const release = holdLookups();
    render(<Order initial={[rowOf(OIL)]} />);

    await scan(RICE.barcode!);
    await scan(BEANS.barcode!);
    expect(lookups()).toEqual([RICE.barcode]);
    await user.click(screen.getByRole("button", { name: /Redibujar/ }));
    await user.click(
      within(screen.getByRole("table")).getByRole("button", { name: "Aumentar Cantidad de Aceite" }),
    );

    await release(RICE.barcode!);
    await waitFor(() => expect(lookups()).toEqual([RICE.barcode, BEANS.barcode]));
    await release(BEANS.barcode!);

    await waitFor(() =>
      expect(orderLines()).toEqual([["Aceite", "2"], ["Arroz", "1"], ["Frijol", "1"]]),
    );
  });

  it("D19: a repeated scan adds one unit", async () => {
    render(<Order initial={[rowOf(RICE, 3)]} />);

    await scan(RICE.barcode!);
    await scan(RICE.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "5"]]));
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("D19: takes the barcode over another product's SKU", async () => {
    const bySku = makeProduct("x", "Por SKU", "5555", null);
    const byBarcode = makeProduct("y", "Por barras", "Z-1", "5555");
    apiGetMock.mockResolvedValue({ data: { data: [bySku, byBarcode] } });
    render(<Order />);

    await scan("5555");

    await waitFor(() => expect(orderLines()).toEqual([["Por barras", "1"]]));
  });

  it("D19: accepts an exact SKU, ignoring case", async () => {
    render(<Order />);

    await scan("fri-1");

    await waitFor(() => expect(orderLines()).toEqual([["Frijol", "1"]]));
  });

  it("D19: refuses a code that is only part of one, naming it", async () => {
    render(<Order />);

    await scan("77010000");

    await waitFor(() =>
      expect(toastState.error).toHaveBeenCalledWith(
        "No encontramos un producto con el código 77010000.",
      ),
    );
    expect(onChangeSpy).not.toHaveBeenCalled();
  });

  it("D19: a failed lookup names the code and the next scan still lands", async () => {
    apiGetMock.mockRejectedValueOnce(new Error("Network Error"));
    render(<Order />);

    await scan(RICE.barcode!);

    await waitFor(() =>
      expect(toastState.error).toHaveBeenCalledWith(
        `No se pudo procesar el código ${RICE.barcode}.`,
      ),
    );
    expect(onChangeSpy).not.toHaveBeenCalled();

    await scan(BEANS.barcode!);
    await waitFor(() => expect(orderLines()).toEqual([["Frijol", "1"]]));
  });

  it("D19: takes a scan typed inside the dialog that contains it", async () => {
    render(
      <Modal isOpen onClose={vi.fn()} title="Editar OC-12">
        <Order />
      </Modal>,
    );
    await user.click(searchField());

    await scan(RICE.barcode!);

    await waitFor(() => expect(orderLines()).toEqual([["Arroz", "1"]]));
  });

  it("D19: leaves a scan alone in a dialog that does not contain it", async () => {
    render(
      <>
        <Order />
        <Modal isOpen onClose={vi.fn()} title="Otra ventana">
          <input aria-label="Documento" />
        </Modal>
      </>,
    );
    await user.click(screen.getByRole("textbox", { name: "Documento" }));

    await scan(RICE.barcode!);

    expect(screen.getByRole("textbox", { name: "Documento" })).toHaveValue(RICE.barcode);
    expect(apiGetMock).not.toHaveBeenCalled();
    expect(onChangeSpy).not.toHaveBeenCalled();
  });

  it.each(["found", "failed"])("D19: a %s answer after unmount does nothing", async (outcome) => {
    let settle!: () => void;
    apiGetMock.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          settle = () =>
            outcome === "found"
              ? resolve(listAnswer([RICE], RICE.barcode!))
              : reject(new Error("Network Error"));
        }),
    );
    const view = render(<Order />);
    await scan(RICE.barcode!);
    await scan(BEANS.barcode!);

    view.unmount();
    await act(async () => settle());

    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(toastState.error).not.toHaveBeenCalled();
    // The queued scan is dropped, not looked up.
    expect(apiGetMock).toHaveBeenCalledTimes(1);
  });
});
