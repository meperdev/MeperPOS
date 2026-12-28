import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const scanSoundMock = vi.hoisted(() => vi.fn());
const catalogueSearches = vi.hoisted(() => vi.fn());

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
  useProducts: (params: { search?: string }) => {
    catalogueSearches(params.search);
    return {
      data: { data: catalogue.list, meta: { total: catalogue.list.length, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    };
  },
}));
vi.mock("@/lib/scan-sound", () => ({ scanSound: scanSoundMock }));
vi.mock("@/hooks/useCategories", () => ({ useCategories: () => ({ data: { data: [] } }) }));
vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: () => ({ data: { data: [{ id: "customer-1", name: "Ana Perez", documentNumber: "123" }] } }),
}));
vi.mock("@/hooks/useSales", () => ({
  useCreateSale: () => ({ mutateAsync: createSaleMock, isPending: false }),
}));
vi.mock("@/hooks/useLoans", () => ({
  useCreatePosLoan: () => ({ mutateAsync: vi.fn(async () => ({ agreedCustomerTotal: 1000 })), isPending: false }),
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
let client: QueryClient;

const scan = async (code: string) => {
  keyGap = 5;
  // Nobody pulls the trigger within a key gap of the last thing typed.
  pause = 1000;
  await user.keyboard(`${code}{Enter}`);
};
const typeByHand = async (text: string) => {
  keyGap = 200;
  await user.keyboard(`${text}{Enter}`);
};
/** Typed by hand and left in the field, as a `3*` waiting for its scan is. */
const writeByHand = async (text: string) => {
  keyGap = 200;
  await user.keyboard(text);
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
  scanSoundMock.mockClear();
  catalogueSearches.mockClear();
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

const sounds = () => scanSoundMock.mock.calls.map(([kind]) => kind);

describe("POS scan sounds", () => {
  it("S9: sounds added for a reader scan that adds a product, once it is added", async () => {
    const release = holdLookups();
    renderPos();

    await scan(BEANS.barcode!);
    expect(sounds()).toEqual([]);
    await release(BEANS.barcode!);

    expect(sounds()).toEqual(["added"]);
  });

  it.each([
    ["not found", "0000000000000"],
    ["no stock", SOLD_OUT.barcode!],
  ])("S9: sounds refused for a reader scan: %s", async (_case, code) => {
    renderPos();

    await scan(code);

    await waitFor(() => expect(sounds()).toEqual(["refused"]));
  });

  it("S9: sounds refused past the maximum stock", async () => {
    renderPos();
    await user.click(tile(LAST_ONE));

    await scan(LAST_ONE.barcode!);

    await waitFor(() => expect(sounds()).toEqual(["refused"]));
  });

  it("S9: sounds refused when the lookup fails", async () => {
    renderPos();
    apiGetMock.mockRejectedValue(new Error("Network Error"));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(sounds()).toEqual(["refused"]));
  });

  it("S9: sounds refused for a scan over an open dialog", async () => {
    renderPos();
    await user.click(tile(RICE));
    await openPayment();

    await scan(BEANS.barcode!);

    expect(sounds()).toEqual(["refused"]);
  });

  it("S9: sounds refused for a scan while a checkout holds the cart", async () => {
    renderPos();
    await user.click(tile(RICE));
    apiGetMock.mockImplementationOnce(() => new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: "Finalizar venta" }));

    await scan(BEANS.barcode!);

    expect(sounds()).toEqual(["refused"]);
  });

  it("D12: stays silent for codes typed by hand, added or not", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand(BEANS.barcode!);
    await waitFor(() => expect(quantityOf(BEANS)).toBe("1"));
    await user.click(searchField());
    await typeByHand("0000000000000");
    await waitFor(() => expect(screen.getByText("No encontramos un producto con ese código.")).toBeVisible());

    expect(sounds()).toEqual([]);
  });
});

describe("POS quick quantity", () => {
  /** The `3*` is typed by hand in the search field, as the cashier does. */
  const writeInSearch = async (text: string) => {
    await user.click(searchField());
    await writeByHand(text);
  };

  it("S10: adds 3 for `3*` and a scan, and the next scan adds 1", async () => {
    renderPos();
    await writeInSearch("3*");

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("3"));
    expect(lookups()).toEqual([BEANS.barcode]);
    expect(searchField()).toHaveValue("");
    expect(screen.getByText("3 × Frijol agregados al carrito.")).toBeVisible();
    expect(sounds()).toEqual(["added"]);

    await scan(RICE.barcode!);

    await waitFor(() => expect(quantityOf(RICE)).toBe("1"));
    expect(screen.getByText("Arroz agregado al carrito.")).toBeVisible();
  });

  it("D13: uses the waiting `3*` with the focus on a cart button", async () => {
    renderPos();
    await user.click(tile(RICE));
    await writeInSearch("3*");
    await user.click(screen.getByRole("button", { name: "Aumentar cantidad" }));

    await scan(BEANS.barcode!);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("3"));
    expect(quantityOf(RICE)).toBe("2");
  });

  it("S10: adds 3 for `3*code` typed by hand, silently", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand(`3*${BEANS.barcode}`);

    await waitFor(() => expect(quantityOf(BEANS)).toBe("3"));
    expect(lookups()).toEqual([BEANS.barcode]);
    expect(searchField()).toHaveValue("");
    expect(sounds()).toEqual([]);
  });

  it("D13: asks for a code on `3*` and Enter, and keeps the multiplier", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand("3*");

    expect(screen.getByText("Escanea o ingresa un código para buscar un producto.")).toBeVisible();
    expect(searchField()).toHaveValue("3*");
    expect(lookups()).toEqual([]);
  });

  it("D14: adds nothing when fewer are left, counting the cart, and names how many", async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(tile(RICE));
    await writeInSearch("9*");
    const refusal = "Solo quedan 8 de Arroz. No se agregó.";

    await scan(RICE.barcode!);

    await waitFor(() => expect(screen.getByText(refusal)).toBeVisible());
    expect(quantityOf(RICE)).toBe("2");
    expect(toastState.warning).toHaveBeenCalledWith(refusal);
    expect(sounds()).toEqual(["refused"]);
    expect(searchField()).toHaveValue("");
  });

  it("does not leave a waiting `3*` for the next customer after financing", async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(screen.getByRole("button", { name: /sin cliente/i }));
    await user.click(screen.getByRole("button", { name: /ana perez/i }));
    await user.click(searchField());
    await user.keyboard("3*");
    await user.click(screen.getByRole("button", { name: "Financiar" }));
    const dialog = await screen.findByRole("dialog", { name: "Confirmar venta financiada" });

    await user.click(within(dialog).getByRole("button", { name: "Financiar venta" }));

    await waitFor(() => expect(cartNames()).toEqual([]));
    expect(searchField()).toHaveValue("");
  });

  it("D14: adds exactly what is left", async () => {
    renderPos();
    await user.click(tile(RICE));
    await writeInSearch("9*");

    await scan(RICE.barcode!);

    await waitFor(() => expect(quantityOf(RICE)).toBe("10"));
  });

  it.each([
    ["no stock", SOLD_OUT, "Panela no tiene stock disponible."],
    ["all of it in the cart", LAST_ONE, "Aceite ya alcanzó el stock máximo en el carrito."],
  ])("D14: keeps the usual text when nothing is left: %s", async (_case, product, message) => {
    renderPos();
    if (product === LAST_ONE) await user.click(tile(LAST_ONE));
    await writeInSearch("3*");

    await scan(product.barcode!);

    await waitFor(() => expect(screen.getByText(message)).toBeVisible());
  });

  it("D14: answers a hand-typed quantity past the stock inline, without a toast", async () => {
    renderPos();
    await user.click(searchField());

    await typeByHand(`3*${LAST_ONE.barcode}`);

    await waitFor(() => expect(screen.getByText("Solo queda 1 de Aceite. No se agregó.")).toBeVisible());
    expect(cartNames()).toEqual([]);
    expect(toastState.warning).not.toHaveBeenCalled();
    expect(sounds()).toEqual([]);
  });

  it("D13: takes a reader code literally, even one that looks like a multiplier", async () => {
    renderPos();

    await scan("2*4X1");

    await waitFor(() => expect(lookups()).toEqual(["2*4X1"]));
  });

  it("D13: applies the waiting multiplier to a reader code that looks like one", async () => {
    renderPos();
    await writeInSearch("3*");

    await scan("2*4X1");

    await waitFor(() => expect(lookups()).toEqual(["2*4X1"]));
    expect(toastState.error).toHaveBeenCalledWith("No encontramos un producto con el código 2*4X1.");
    expect(searchField()).toHaveValue("");
  });

  it("D13: spends the multiplier on a code too long to be cleared by itself", async () => {
    renderPos();
    await writeInSearch("3*");

    await scan("9".repeat(70));

    await waitFor(() => expect(lookups()).toEqual(["9".repeat(70)]));
    expect(searchField()).toHaveValue("");
  });

  it.each([
    ["3*arroz", "arroz"],
    ["3*", undefined],
    ["0*arroz", "0*arroz"],
  ])("D13: searches the grid for %s without the multiplier", async (typed, searched) => {
    renderPos();
    await writeInSearch("x");
    await waitFor(() => expect(catalogueSearches).toHaveBeenLastCalledWith("x"));
    await user.clear(searchField());

    await writeByHand(typed);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(catalogueSearches).toHaveBeenLastCalledWith(searched);
    expect(searchField()).toHaveValue(typed);
  });

  it("D16: says how to add several units, outside the live region", async () => {
    renderPos();

    const hint = screen.getByText("Escribe 3* antes de escanear para agregar 3 unidades.");

    expect(hint.closest('[role="status"], [aria-live]')).toBeNull();
  });
});

describe("POS keyboard payment", () => {
  const press = async (key: string) => {
    keyGap = 200;
    await user.keyboard(`{${key}}`);
  };
  const paymentDialog = () => screen.queryByRole("dialog", { name: "Confirmar pago" });
  const findPayment = () => screen.findByRole("dialog", { name: "Confirmar pago" }, { timeout: 3000 });
  /** Long enough for the price check and the dialog's chunk to have answered. */
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  const priceChecks = () => apiGetMock.mock.calls.filter(([url]) => url === "/products").length;
  const cashAmount = async (dialog: HTMLElement) => {
    const amount = within(dialog).getByRole("textbox", { name: "Importe en Efectivo" });
    await waitFor(() => expect(amount).toHaveFocus());
    return amount;
  };
  const soldSale = { id: "sale-1", saleNumber: 101, total: 1000, items: [], payments: [] };

  it("S11: scans, charges and starts the next sale with the keyboard only", async () => {
    createSaleMock.mockResolvedValue(soldSale);
    renderPos();

    await scan(RICE.barcode!);
    await waitFor(() => expect(quantityOf(RICE)).toBe("1"));
    await press("F2");
    await cashAmount(await findPayment());
    await writeByHand("1000");
    await press("F9");
    await screen.findByRole("dialog", { name: "Venta registrada" });
    await scan(BEANS.barcode!);

    await waitFor(() => expect(cartNames()).toEqual(["Eliminar Frijol"]));
    expect(screen.queryByRole("dialog", { name: "Venta registrada" })).toBeNull();
    expect(createSaleMock).toHaveBeenCalledTimes(1);
    expect(createSaleMock.mock.calls[0][0].payments).toEqual([{ method: "CASH", amount: 1000 }]);
  });

  it("D15: ignores F2 with an empty cart", async () => {
    renderPos();

    await press("F2");
    await settle();

    expect(paymentDialog()).toBeNull();
    expect(priceChecks()).toBe(0);
  });

  it("D15: ignores a repeated F2", async () => {
    renderPos();
    await user.click(tile(RICE));

    fireEvent.keyDown(window, { key: "F2", repeat: true });
    await settle();

    expect(paymentDialog()).toBeNull();
    expect(priceChecks()).toBe(0);
  });

  it("D15: ignores F2 while a dialog is open", async () => {
    renderPos();
    await user.click(tile(RICE));
    await user.click(screen.getByRole("button", { name: /^Reanudar/ }));
    await screen.findByRole("dialog", { name: "Ventas pausadas" });

    await press("F2");
    await settle();

    expect(paymentDialog()).toBeNull();
    expect(priceChecks()).toBe(0);
  });

  it("D15: refuses F2 like the button while a scan is still being looked up", async () => {
    holdLookups();
    renderPos();
    await user.click(tile(RICE));
    await scan(BEANS.barcode!);

    await press("F2");

    expect(toastState.info).toHaveBeenCalledWith("Espera a que termine de agregarse el último escaneo");
    expect(paymentDialog()).toBeNull();
  });

  it("D15: ignores a repeated F9", async () => {
    createSaleMock.mockResolvedValue(soldSale);
    renderPos();
    await user.click(tile(RICE));
    await press("F2");
    const amount = await cashAmount(await findPayment());
    await writeByHand("1000");

    fireEvent.keyDown(amount, { key: "F9", repeat: true });
    await settle();

    expect(createSaleMock).not.toHaveBeenCalled();
    expect(paymentDialog()).toBeVisible();
  });

  it("D15: ignores F9 while the amount does not cover the total", async () => {
    renderPos();
    await user.click(tile(RICE));
    await press("F2");
    await cashAmount(await findPayment());
    await writeByHand("500");

    await press("F9");
    await settle();

    expect(createSaleMock).not.toHaveBeenCalled();
    expect(paymentDialog()).toBeVisible();
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("D15: never confirms with Enter, typed or from a reader", async () => {
    renderPos();
    await user.click(tile(RICE));
    await press("F2");
    const amount = await cashAmount(await findPayment());
    await writeByHand("1000");

    await press("Enter");
    await scan(BEANS.barcode!);
    await settle();

    expect(createSaleMock).not.toHaveBeenCalled();
    expect(amount).toHaveValue("1.000");
    expect(paymentDialog()).toBeVisible();
  });

  it.each([
    ["Finalizar venta", "F2"],
    ["Confirmar pago", "F9"],
  ])("D16: shows the key on %s without renaming it", async (name, key) => {
    renderPos();
    await user.click(tile(RICE));
    if (name === "Confirmar pago") await openPayment();

    // An exact accessible name: the key printed on the button is not part of it.
    const button = screen.getByRole("button", { name });

    expect(button).toHaveAttribute("aria-keyshortcuts", key);
    expect(button.querySelector("kbd")).toHaveTextContent(key);
    expect(button.querySelector("kbd")).toHaveAttribute("aria-hidden", "true");
  });
});
