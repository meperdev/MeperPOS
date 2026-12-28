import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Product } from "@/types";

/**
 * The reader is a keyboard: a fast burst that ends in Enter, typed wherever the
 * focus happens to be. Everything it can collide with is real here (dialogs,
 * fields, buttons and the quick-search mutation), because the bugs live in how
 * they behave together; only the network and the data hooks are doubles.
 */
const apiGetMock = vi.hoisted(() => vi.fn());
const createSaleMock = vi.hoisted(() => vi.fn());
const toastState = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
const catalogue = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: apiGetMock },
}));
vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-a", organizationId: "org-a", role: "CASHIER", isSuperAdmin: false },
    loading: false,
  }),
}));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => toastState }));
vi.mock("@/hooks/usePosSiteContext", () => {
  const data = {
    locations: [{ id: "site-a", name: "Sede principal", isDefault: true, cashRegisters: [] }],
    checkoutLocationId: "site-a",
  };
  return {
    usePosOrganizationScope: () => null,
    usePosSiteContext: () => ({
      data,
      isFetchedAfterMount: true,
      isError: false,
      refetch: async () => ({ data, isError: false }),
    }),
  };
});
vi.mock("@/hooks/useProducts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProducts")>()),
  useProducts: () => ({
    data: { data: catalogue.list, meta: { total: catalogue.list.length, totalPages: 1 } },
    isLoading: false,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/useCategories", () => ({ useCategories: () => ({ data: { data: [] } }) }));
vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: () => ({ data: { data: [{ id: "customer-1", name: "Ana Perez", documentNumber: "123" }] } }),
}));
vi.mock("@/hooks/useSales", () => ({
  useCreateSale: () => ({ mutateAsync: createSaleMock, isPending: false }),
}));
vi.mock("@/hooks/useLoans", () => ({
  useCreatePosLoan: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/useReceipt", () => ({ downloadReceiptPdf: vi.fn(), openReceiptPdf: vi.fn() }));

import POSPage from "./page";

const SEARCH_PLACEHOLDER = "Escanear o buscar por nombre, SKU o código...";

function makeProduct(id: string, name: string, barcode: string, overrides: Partial<Product> = {}): Product {
  return {
    id,
    name,
    sku: `sku-${id}`,
    barcode,
    description: null,
    costPrice: 1000,
    salePrice: 1000,
    taxRate: 0,
    stock: 10,
    minStock: 1,
    imageUrl: null,
    categoryId: "cat-1",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
    ...overrides,
  };
}

const RICE = makeProduct("a", "Arroz", "7701000000001");
const BEANS = makeProduct("b", "Frijol", "7702000000002");
const SOLD_OUT = makeProduct("c", "Panela", "7703000000003", { stock: 0 });
const LAST_ONE = makeProduct("d", "Aceite", "7704000000004", { stock: 1 });
const ALL = [RICE, BEANS, SOLD_OUT, LAST_ONE];

type Answer = { data: unknown };
const answer = (code: string): Answer => ({ data: ALL.find((product) => product.barcode === code) ?? null });

/** Holds every lookup until the test releases it, in whatever order it likes. */
function holdLookups() {
  const pending = new Map<string, () => void>();
  apiGetMock.mockImplementation((url: string, params: { code: string; ids: string }) => {
    if (url !== "/products/quick-search") return catalogueRead(params);
    return new Promise<Answer>((resolve) => pending.set(params.code, () => resolve(answer(params.code))));
  });
  return async (code: string) => {
    await act(async () => pending.get(code)!());
  };
}

const catalogueRead = async (params: { ids: string }): Promise<Answer> => ({
  data: { data: ALL.filter((product) => params.ids.split(",").includes(product.id)) },
});

const lookups = () =>
  apiGetMock.mock.calls.filter(([url]) => url === "/products/quick-search").map(([, params]) => params.code);

/**
 * Time between keys is what tells a reader from a person, so the test owns the
 * clock instead of depending on how fast this machine types.
 */
let keyGap = 5;
function controlKeyTimes() {
  let clock = 0;
  const times = new WeakMap<Event, number>();
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(function (this: Event) {
    if (!times.has(this)) times.set(this, (clock += keyGap));
    return times.get(this)!;
  });
}

let user: ReturnType<typeof userEvent.setup>;
let client: QueryClient;

const scan = async (code: string) => {
  keyGap = 5;
  await user.keyboard(`${code}{Enter}`);
};
const typeByHand = async (text: string) => {
  keyGap = 200;
  await user.keyboard(`${text}{Enter}`);
};

function renderPos() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <POSPage />
    </QueryClientProvider>,
  );
}

const searchField = () => screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
const tile = (product: Product) => screen.getByRole("button", { name: `Agregar al carrito: ${product.name}` });
/** The quantity of a cart line, or "0" when the product has no line. */
function quantityField(product: Product) {
  const bin = screen.queryByRole("button", { name: `Eliminar ${product.name}` });
  return bin ? within(bin.closest<HTMLElement>(".\\@container")!).getByRole<HTMLInputElement>("textbox") : null;
}
const quantityOf = (product: Product) => quantityField(product)?.value ?? "0";
const cartNames = () =>
  screen.queryAllByRole("button", { name: /^Eliminar / }).map((bin) => bin.getAttribute("aria-label"));

async function openPayment() {
  await user.click(screen.getByRole("button", { name: "Finalizar venta" }));
  return screen.findByRole("dialog", { name: "Confirmar pago" }, { timeout: 3000 });
}

beforeEach(() => {
  catalogue.list = ALL;
  apiGetMock.mockReset();
  apiGetMock.mockImplementation(async (url: string, params: { code: string; ids: string }) =>
    url === "/products/quick-search" ? answer(params.code) : catalogueRead(params),
  );
  createSaleMock.mockReset();
  Object.values(toastState).forEach((mock) => mock.mockClear());
  localStorage.clear();
  user = userEvent.setup();
  controlKeyTimes();
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  Reflect.deleteProperty(window, "matchMedia");
  vi.restoreAllMocks();
});

describe("POS scanner, wherever the focus is", () => {
  it("S1: adds the scanned product, not the one whose tile has the focus", async () => {
    renderPos();
    await user.click(tile(RICE));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    expect(quantityOf(RICE)).toBe("1");
    expect(searchField()).toHaveValue("");
  });

  it('S1: adds the scanned product after a tap on a line\'s "+"', async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(screen.getByRole("button", { name: "Aumentar cantidad" }));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    expect(quantityOf(RICE)).toBe("2");
  });

  it("S2: keeps the quantity of the line being edited and adds the scanned product", async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(quantityField(RICE)!);

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    expect(quantityOf(RICE)).toBe("1");
  });

  it("S3: refuses a scan while the cash payment is open and keeps the amount", async () => {
    renderPos();
    await user.click(tile(RICE));
    const payment = await openPayment();
    await user.click(within(payment).getByRole("button", { name: /20\.000/ }));
    const amount = within(payment).getByRole("textbox", { name: "Importe en Efectivo" });
    await user.click(amount);

    await scan(BEANS.barcode!);

    expect(amount).toHaveValue("20.000");
    expect(createSaleMock).not.toHaveBeenCalled();
    expect(lookups()).toEqual([]);
    expect(cartNames()).toEqual(["Eliminar Arroz"]);
    expect(quantityOf(RICE)).toBe("1");
    expect(screen.getByRole("dialog", { name: "Confirmar pago" })).toBeVisible();
    expect(toastState.warning).toHaveBeenCalledWith(
      `No se agregó el código ${BEANS.barcode}. Cierra la ventana y vuelve a escanear.`,
    );
  });

  it("S4: closes the receipt and starts the next cart with the scanned product", async () => {
    createSaleMock.mockResolvedValue({ id: "sale-1", saleNumber: 101, total: 1000, items: [], payments: [] });
    renderPos();
    await user.click(tile(RICE));
    const payment = await openPayment();
    await user.click(within(payment).getByRole("button", { name: /Completar con efectivo/ }));
    await user.click(within(payment).getByRole("button", { name: "Confirmar pago" }));
    await screen.findByRole("dialog", { name: "Venta registrada" });

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    expect(screen.queryByRole("dialog", { name: "Venta registrada" })).toBeNull();
    expect(cartNames()).toEqual(["Eliminar Frijol"]);
    expect(createSaleMock).toHaveBeenCalledTimes(1);
  });

  it("S5: adds two products scanned before the first answer, in scan order", async () => {
    const release = holdLookups();
    renderPos();

    await scan(RICE.barcode!);
    expect(searchField()).toBeEnabled();
    expect(searchField()).toHaveValue("");
    await scan(BEANS.barcode!);

    // One lookup at a time: a slow first answer cannot be overtaken.
    expect(lookups()).toEqual([RICE.barcode]);
    await release(RICE.barcode!);
    expect(lookups()).toEqual([RICE.barcode, BEANS.barcode]);
    await release(BEANS.barcode!);

    expect(cartNames()).toEqual(["Eliminar Arroz", "Eliminar Frijol"]);
    expect(quantityOf(RICE)).toBe("1");
    expect(quantityOf(BEANS)).toBe("1");
  });

  it("S6: says at once that an offline scan failed and never adds it later", async () => {
    renderPos();
    onlineManager.setOnline(false);
    apiGetMock.mockRejectedValue(new Error("Network Error"));

    await scan(BEANS.barcode!);

    await waitFor(() =>
      expect(toastState.error).toHaveBeenCalledWith(`No se pudo procesar el código ${BEANS.barcode}.`),
    );
    expect(searchField()).toBeEnabled();
    expect(searchField()).toHaveValue("");

    apiGetMock.mockResolvedValue(answer(BEANS.barcode!));
    await act(async () => {
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(lookups()).toEqual([BEANS.barcode]);
    expect(cartNames()).toEqual([]);
  });
});

describe("POS scan queue", () => {
  it.each([
    ["not found", "0000000000000", "No encontramos un producto con ese código.", "error", "No encontramos un producto con el código 0000000000000."],
    ["no stock", SOLD_OUT.barcode!, "Panela no tiene stock disponible.", "warning", "Panela no tiene stock disponible."],
  ] as const)("raises a toast for a refused reader scan: %s", async (_case, code, inline, level, message) => {
    renderPos();

    await scan(code);

    await waitFor(() => expect(screen.getByText(inline)).toBeVisible());
    expect(toastState[level]).toHaveBeenCalledWith(message);
    expect(cartNames()).toEqual([]);
  });

  it("raises a toast for a reader scan past the maximum stock", async () => {
    renderPos();
    await user.click(tile(LAST_ONE));

    await scan(LAST_ONE.barcode!);

    await waitFor(() =>
      expect(toastState.warning).toHaveBeenCalledWith("Aceite ya alcanzó el stock máximo en el carrito."),
    );
    expect(quantityOf(LAST_ONE)).toBe("1");
  });

  it("goes on with the next scan after a failed one", async () => {
    const release = holdLookups();
    renderPos();

    await scan("0000000000000");
    await scan(BEANS.barcode!);
    await release("0000000000000");
    await release(BEANS.barcode!);

    expect(toastState.error).toHaveBeenCalledWith("No encontramos un producto con el código 0000000000000.");
    expect(screen.getByText("Frijol agregado al carrito.")).toBeVisible();
    expect(quantityOf(BEANS)).toBe("1");
  });

  it("refuses a scan while a checkout holds the cart", async () => {
    renderPos();
    await user.click(tile(RICE));
    // The price check before the payment dialog holds the cart while it runs.
    apiGetMock.mockImplementationOnce(() => new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "Finalizar venta" }));

    await scan(BEANS.barcode!);

    expect(toastState.warning).toHaveBeenCalledWith(
      `No se agregó el código ${BEANS.barcode}: el carrito está bloqueado.`,
    );
    expect(lookups()).toEqual([]);
    expect(cartNames()).toEqual(["Eliminar Arroz"]);
  });

  // Charged, financed or paused without it, the product would land in the next
  // customer's cart.
  it.each(["Finalizar venta", "Financiar", "Pausar"])("does not let %s leave a scan behind", async (action) => {
    const release = holdLookups();
    renderPos();
    await user.click(tile(RICE));
    // Financing needs a customer.
    await user.click(screen.getByRole("button", { name: /sin cliente/i }));
    await user.click(screen.getByRole("button", { name: /ana perez/i }));
    await scan(BEANS.barcode!);

    await user.click(screen.getByRole("button", { name: action }));

    expect(toastState.info).toHaveBeenCalledWith("Espera a que termine de agregarse el último escaneo");
    expect(screen.queryByRole("dialog")).toBeNull();
    await release(BEANS.barcode!);
    expect(quantityOf(RICE)).toBe("1");
    expect(quantityOf(BEANS)).toBe("1");
  });

  it("drops what is still queued when the cashier leaves the page", async () => {
    const release = holdLookups();
    const view = renderPos();
    await scan(RICE.barcode!);
    await scan(BEANS.barcode!);

    view.unmount();
    await release(RICE.barcode!);

    expect(lookups()).toEqual([RICE.barcode]);
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("keeps the text and the filtered grid of a search typed by hand without a match", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand("arroz integral");

    await waitFor(() => expect(lookups()).toEqual(["arroz integral"]));
    expect(searchField()).toHaveValue("arroz integral");
    expect(screen.queryByRole("status")).toBeNull();
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("answers a code typed by hand inline, without a toast", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand("0000000000000");

    await waitFor(() => expect(screen.getByText("No encontramos un producto con ese código.")).toBeVisible());
    expect(searchField()).toHaveValue("");
    expect(toastState.error).not.toHaveBeenCalled();
  });
});

describe("POS scanner and dialogs", () => {
  it.each([
    ["discount", "Descuento para Arroz", "Agregar descuento"],
    ["paused sales", /^Reanudar/, "Ventas pausadas"],
    ["finance confirmation", "Financiar", "Confirmar venta financiada"],
  ] as const)("refuses a scan while the %s dialog is open", async (_dialog, trigger, name) => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(screen.getByRole("button", { name: /sin cliente/i }));
    await user.click(screen.getByRole("button", { name: /ana perez/i }));
    await user.click(screen.getByRole("button", { name: trigger }));
    await screen.findByRole("dialog", { name });

    await scan(BEANS.barcode!);

    expect(toastState.warning).toHaveBeenCalledWith(
      `No se agregó el código ${BEANS.barcode}. Cierra la ventana y vuelve a escanear.`,
    );
    expect(screen.getByRole("dialog", { name })).toBeVisible();
    expect(lookups()).toEqual([]);
    expect(cartNames()).toEqual(["Eliminar Arroz"]);
  });

  it("leaves a scan in the customer picker where it was typed", async () => {
    renderPos();
    await user.click(screen.getByRole("button", { name: /sin cliente/i }));
    const picker = await screen.findByRole("dialog", { name: "Seleccionar cliente" });
    const search = within(picker).getByPlaceholderText("Buscar cliente por nombre o documento...");
    await user.click(search);

    await scan("1090123456");

    expect(search).toHaveValue("1090123456");
    expect(lookups()).toEqual([]);
    expect(toastState.warning).not.toHaveBeenCalled();
  });

  it("leaves a scan in a dialog of the shell where it was typed", async () => {
    renderPos();
    // Let the page hand the search field its first focus before taking it away.
    await waitFor(() => expect(searchField()).toHaveFocus());
    // The command palette and the alerts live outside the page's own tree.
    const shell = document.body.appendChild(document.createElement("div"));
    shell.setAttribute("role", "dialog");
    const search = shell.appendChild(document.createElement("input"));
    await user.click(search);

    await scan(BEANS.barcode!);

    expect(search).toHaveValue(BEANS.barcode);
    expect(lookups()).toEqual([]);
    shell.remove();
  });

  it("takes a scan with the phone cart open", async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(screen.getByRole("button", { name: /^Ver carrito/ }));
    const drawer = await screen.findByRole("dialog", { name: "Carrito de compras" }, { timeout: 3000 });

    await scan(BEANS.barcode!);

    await waitFor(() => expect(within(drawer).getByText("Frijol")).toBeVisible());
    expect(toastState.warning).not.toHaveBeenCalled();
  });
});

describe("POS scanner focus", () => {
  it("returns the focus to the search field when a scan is taken", async () => {
    renderPos();
    await user.click(tile(RICE));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(searchField()).toHaveFocus());
  });

  it("does not open the keyboard of a touch device after a scan", async () => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    renderPos();
    await user.click(tile(RICE));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(searchField()).not.toHaveFocus();
  });
});
