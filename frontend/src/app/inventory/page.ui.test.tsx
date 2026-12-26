import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

/**
 * T7a (S12, S23): the inventory table, its empty and failed states, and the
 * product dialog. The real Modal and ConfirmDialog are rendered, so the footer
 * slot and the confirmations are observed as a user meets them.
 */
const { state, create, update, reactivate, refetchCategories, refetchSites } = vi.hoisted(() => ({
  state: {
    role: "ADMIN",
    products: [] as Record<string, unknown>[],
    total: undefined as number | undefined,
    sites: [] as Array<{ id: string; name: string }> | undefined,
    sitesFailed: false,
    categoriesFailed: false,
  },
  create: vi.fn(),
  update: vi.fn(),
  reactivate: vi.fn(),
  refetchCategories: vi.fn(),
  refetchSites: vi.fn(),
}));

const useProductsMock = vi.fn();

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useProducts", () => ({
  useProducts: (params?: unknown) => useProductsMock(params),
  useCreateProduct: () => ({ mutateAsync: create, isPending: false }),
  useUpdateProduct: () => ({ mutateAsync: update, isPending: false }),
  useDeactivateProduct: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteProduct: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReactivateProduct: () => ({ mutateAsync: reactivate, isPending: false }),
  useUploadProductImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/useCategories", () => ({
  useCategories: () => ({
    data: state.categoriesFailed ? undefined : { data: [{ id: "cat-1", name: "General" }] },
    isError: state.categoriesFailed,
    refetch: refetchCategories,
  }),
}));
vi.mock("@/hooks/useLocations", () => ({
  useLocations: () => ({
    data: state.sites,
    isError: state.sitesFailed,
    refetch: refetchSites,
  }),
}));
vi.mock("@/hooks/useProductStock", () => ({
  productStockQueryKey: (productId: string) => ["product-stock", productId],
  useProductStockBySite: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useAdjustProductStock: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: state.role } }) }));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({ getApiErrorMessage: () => "Error" }));
vi.mock("@/components/ui/ImageUpload", () => ({ ImageUpload: () => <div /> }));
vi.mock("@/components/ui/Select", () => ({
  Select: ({ label, placeholder, value, options, onChange }: {
    label?: string; placeholder?: string; value?: string;
    options: { value: string; label: string }[]; onChange: (value: string) => void;
  }) => (
    <select aria-label={label || placeholder} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}));

import InventoryPage from "./page";

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: `p-${overrides.name ?? "Panela"}`, name: "Panela", sku: "PAN-1", barcode: "123",
    description: "", type: "PRODUCT", tracksStock: true, costPrice: 1000, salePrice: 2000,
    taxRate: 0, stock: 8, minStock: 2, isLowStock: false, categoryId: "cat-1",
    category: { id: "cat-1", name: "General" }, imageUrl: null, promotionType: null,
    promotionValue: null, active: true, version: 1,
    ...overrides,
  };
}

const twoSites = [{ id: "a", name: "Centro" }, { id: "b", name: "Norte" }];
const rowOf = (name: string) => screen.getByRole("button", { name: `Editar ${name}` }).closest("tr")!;
const openEdit = (name = "Panela") => {
  fireEvent.click(screen.getByRole("button", { name: `Editar ${name}` }));
  return screen.getByRole("dialog", { name: "Editar producto" });
};
const openCreate = () => {
  fireEvent.click(screen.getByRole("button", { name: "Nuevo producto" }));
  return screen.getByRole("dialog", { name: "Nuevo producto" });
};
const scrollingBody = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLElement>("[data-modal-content]")!;
const lastQuery = () => useProductsMock.mock.calls.at(-1)![0] as Record<string, unknown>;
const stockBajo = () => screen.getByRole("button", { name: /^Stock bajo/ });

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, {
    role: "ADMIN", products: [product()], total: undefined, sites: [],
    sitesFailed: false, categoriesFailed: false,
  });
  create.mockResolvedValue({});
  update.mockResolvedValue({});
  reactivate.mockResolvedValue({});
  useProductsMock.mockImplementation(() => ({
    data: {
      data: state.products,
      meta: { total: state.total ?? state.products.length, totalPages: 1, lowStockCount: 1 },
    },
    isLoading: false,
    isFetching: false,
  }));
  window.localStorage.setItem("meperpos:view-mode:inventory", "table");
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem("meperpos:view-mode:inventory");
});

describe("Inventory table fits its width (S12, S23.1)", () => {
  it("folds SKU, category and cost below 1400px and keeps the columns above it", () => {
    render(<InventoryPage />);
    const row = rowOf("Panela");

    for (const name of ["SKU", "Categoría", "Costo"]) {
      const header = screen.getByRole("columnheader", { name });
      expect(header).toHaveClass("hidden", "min-[1400px]:table-cell");
      expect(header).toHaveAttribute("scope", "col");
    }
    const [skuFolded, skuColumn] = within(row).getAllByText("PAN-1");
    expect(skuFolded).toHaveClass("shrink-0", "max-w-full", "[overflow-wrap:anywhere]");
    expect(skuFolded).not.toHaveClass("truncate");
    expect(skuFolded.parentElement).toHaveClass("min-[1400px]:hidden", "text-muted-foreground");
    expect(skuFolded.parentElement).toHaveTextContent("PAN-1·General");
    expect(skuColumn.closest("td")).toHaveClass("hidden", "min-[1400px]:table-cell");

    const cost = within(row).getByText(/^Costo/);
    expect(cost).toHaveClass("block", "min-[1400px]:hidden", "text-muted-foreground");
    expect(cost).toHaveTextContent(/1\.000/);
  });

  it("never wraps prices or units, and drops the fixed table width", () => {
    render(<InventoryPage />);
    const row = rowOf("Panela");

    expect(within(row).getByText(/2\.000/).closest("td")).toHaveClass("text-right", "tabular-nums", "whitespace-nowrap");
    expect(within(row).getByText("8 uds.").closest("td")).toHaveClass("text-right", "tabular-nums", "whitespace-nowrap");
    expect(screen.getByRole("table").className).not.toMatch(/min-w-/);
  });

  it("ends the table card at its last row", () => {
    render(<InventoryPage />);

    const card = screen.getByRole("table").parentElement!.parentElement!;
    expect(card).toHaveClass("rounded-xl");
    expect(card).not.toHaveClass("flex-1");
  });

  it("says a status only when it means something while the filter is Activos", () => {
    state.products = [
      product({ name: "Sano" }),
      product({ name: "Bajo", stock: 1, isLowStock: true }),
      product({ name: "Cero", stock: 0, isLowStock: true }),
      product({ name: "Flete", type: "SERVICE", tracksStock: false, stock: 0 }),
    ];
    render(<InventoryPage />);

    expect(within(rowOf("Sano")).queryByText("Activo")).not.toBeInTheDocument();
    expect(within(rowOf("Bajo")).getByText("Stock bajo")).toBeInTheDocument();
    expect(within(rowOf("Cero")).getByText("Agotado")).toBeInTheDocument();
    expect(within(rowOf("Flete")).getAllByText("Servicio")).toHaveLength(1);
  });

  it("says every state when the filter is not Activos", () => {
    state.products = [product({ name: "Sano" }), product({ name: "Viejo", active: false })];
    render(<InventoryPage />);

    fireEvent.change(screen.getByLabelText("Estado"), { target: { value: "all" } });

    expect(within(rowOf("Sano")).getByText("Activo")).toBeInTheDocument();
    expect(within(rowOf("Viejo")).getByText("Inactivo")).toBeInTheDocument();
  });
});

describe("Inventory results (S12.5, S23.2)", () => {
  it("offers to clear a search and filters that found nothing", () => {
    state.products = [];
    render(<InventoryPage />);
    const search = screen.getByPlaceholderText("Buscar por nombre, SKU...");

    fireEvent.change(search, { target: { value: "zzz" } });
    fireEvent.change(screen.getByLabelText("Todas las categorías"), { target: { value: "cat-1" } });
    fireEvent.change(screen.getByLabelText("Estado"), { target: { value: "all" } });
    fireEvent.click(stockBajo());

    expect(screen.getByText("No se encontraron productos")).toBeInTheDocument();
    expect(screen.queryByText("No hay productos aún")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    expect(search).toHaveValue("");
    expect(lastQuery()).toEqual(expect.objectContaining({
      page: 1, search: undefined, categoryId: undefined, status: "active", lowStock: undefined,
    }));
    expect(screen.getByText("No hay productos aún")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Limpiar filtros" })).not.toBeInTheDocument();
  });

  it("treats a search alone as a filtered result, not an empty inventory", () => {
    state.products = [];
    render(<InventoryPage />);

    fireEvent.change(screen.getByPlaceholderText("Buscar por nombre, SKU..."), { target: { value: "zzz" } });

    expect(screen.queryByText("No hay productos aún")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Limpiar filtros" })).toBeInTheDocument();
  });

  it("counts the total of the results, not the rows of the page", () => {
    state.total = 37;
    render(<InventoryPage />);

    fireEvent.change(screen.getByPlaceholderText("Buscar por nombre, SKU..."), { target: { value: "pan" } });

    expect(screen.getByText((_, node) => node?.tagName === "SPAN" && node.textContent === "37 resultados")).toBeInTheDocument();
  });
});

describe("Inventory product dialog (S23.3, S23.4)", () => {
  it("explains that a new product gets its stock per site after it is created", () => {
    state.sites = twoSites;
    render(<InventoryPage />);
    const dialog = openCreate();

    expect(dialog).toHaveTextContent("El stock se asigna por sede después de crear el producto.");
    expect(dialog).not.toHaveTextContent("«Existencias por sede»");
    expect(within(dialog).getByRole("textbox", { name: "Stock" })).toBeDisabled();
  });

  it("keeps the footer out of the scrolling fields and still saves from it", async () => {
    render(<InventoryPage />);
    const dialog = openEdit();

    for (const name of ["Actualizar", "Cancelar", "Eliminar definitivo"]) {
      expect(scrollingBody(dialog)).not.toContainElement(within(dialog).getByRole("button", { name }));
    }
    fireEvent.click(within(dialog).getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  });

  it("keeps the irreversible action quiet and last beside the save", () => {
    render(<InventoryPage />);
    const dialog = openEdit();

    const remove = within(dialog).getByRole("button", { name: "Eliminar definitivo" });
    expect(remove).toHaveClass("text-danger-text", "max-sm:order-last");
    expect(remove.className).not.toMatch(/bg-danger(?!\/)/);
  });

  it("keeps the read-only footer out of the scrolling fields", () => {
    state.role = "CASHIER";
    state.products = [product({ active: false })];
    render(<InventoryPage />);
    fireEvent.click(screen.getByRole("button", { name: "Ver Panela" }));
    const dialog = screen.getByRole("dialog", { name: "Detalle del producto" });

    expect(scrollingBody(dialog)).not.toContainElement(within(dialog).getByText("Solo lectura"));
    expect(scrollingBody(dialog)).not.toContainElement(within(dialog).getByText("Cerrar"));
    expect(within(dialog).queryByRole("button", { name: "Reactivar producto" })).not.toBeInTheDocument();
  });

  it("reactivates an inactive product from the dialog, after the same confirmation", async () => {
    state.products = [product({ active: false })];
    render(<InventoryPage />);
    const dialog = openEdit();

    expect(within(dialog).queryByText("Reactivar desde la tarjeta")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Actualizar" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reactivar producto" }));
    expect(reactivate).not.toHaveBeenCalled();
    const confirmation = screen.getByRole("dialog", { name: "Reactivar producto" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Reactivar" }));

    await waitFor(() => expect(reactivate).toHaveBeenCalledWith("p-Panela"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(update).not.toHaveBeenCalled();
  });

  it("does not save an inactive product when its form is submitted", () => {
    state.products = [product({ active: false })];
    render(<InventoryPage />);
    const dialog = openEdit();

    fireEvent.submit(dialog.querySelector("form")!);

    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    [2000, "text-muted-foreground", "text-success-text"],
    [500, "text-danger-text", "text-success-text"],
  ])("colors the profit only when a sale price of %s loses money", (salePrice, has, lacks) => {
    state.products = [product({ salePrice })];
    render(<InventoryPage />);
    const dialog = openEdit();
    const badge = within(dialog).getByText(/Utilidad/).parentElement!;
    // A quiet line under the three price fields, part of the prices.
    const prices = within(dialog).getByRole("group", { name: /precios/i });
    expect(prices).toContainElement(badge);
    expect(badge.previousElementSibling).toContainElement(within(prices).getByLabelText(/^Precio de venta/));

    expect(badge.className).toContain(has);
    expect(badge.className).not.toContain(lacks);
    if (salePrice > 1000) expect(badge.className).not.toContain("danger");
  });

  it("writes its labels and confirmations in sentence case", () => {
    render(<InventoryPage />);
    expect(within(openEdit()).getByLabelText("Código de barras")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    fireEvent.click(screen.getByRole("button", { name: "Desactivar producto Panela" }));
    expect(screen.getByRole("dialog", { name: "Desactivar producto" })).toBeInTheDocument();
  });
});

describe("Inventory failed requests (S23.5)", () => {
  it("says the categories failed, with retry, instead of offering an empty select", () => {
    state.categoriesFailed = true;
    render(<InventoryPage />);

    expect(screen.queryByLabelText("Todas las categorías")).not.toBeInTheDocument();
    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent("No se pudieron cargar las categorías.");
    fireEvent.click(within(notice).getByRole("button", { name: "Reintentar" }));
    expect(refetchCategories).toHaveBeenCalledTimes(1);

    const dialog = openEdit();
    expect(within(dialog).queryByLabelText("Categoría")).not.toBeInTheDocument();
    fireEvent.click(within(within(dialog).getByRole("alert")).getByRole("button", { name: "Reintentar" }));
    expect(refetchCategories).toHaveBeenCalledTimes(2);
  });

  it("still names the category in the read-only dialog when the categories failed", () => {
    state.role = "CASHIER";
    state.categoriesFailed = true;
    render(<InventoryPage />);
    fireEvent.click(screen.getByRole("button", { name: "Ver Panela" }));
    const dialog = screen.getByRole("dialog", { name: "Detalle del producto" });

    expect(within(dialog).getByLabelText("Categoría")).toHaveDisplayValue("General");
  });

  it("locks the stock while the sites are loading", () => {
    state.sites = undefined;
    render(<InventoryPage />);
    const dialog = openEdit();

    expect(within(dialog).getByRole("textbox", { name: "Stock" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Aumentar Stock" })).toBeDisabled();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says the sites failed, with retry, and saves without sending a stock total", async () => {
    state.sites = undefined;
    state.sitesFailed = true;
    render(<InventoryPage />);

    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent("No se pudieron cargar las sedes.");
    fireEvent.click(within(notice).getByRole("button", { name: "Reintentar" }));
    expect(refetchSites).toHaveBeenCalledTimes(1);

    const dialog = openEdit();
    expect(within(dialog).getByRole("textbox", { name: "Stock" })).toBeDisabled();
    const inDialog = within(dialog).getByRole("alert");
    expect(inDialog).toHaveTextContent("el stock queda bloqueado");
    fireEvent.click(within(inDialog).getByRole("button", { name: "Reintentar" }));
    expect(refetchSites).toHaveBeenCalledTimes(2);

    fireEvent.click(within(dialog).getByRole("button", { name: "Actualizar" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0].data).not.toHaveProperty("stock");
  });
});

describe("Inventory low stock filter (S23.6)", () => {
  it("uses the warning tone and keeps its words on a phone", () => {
    state.products = [product({ stock: 1, isLowStock: true })];
    render(<InventoryPage />);

    expect(within(stockBajo()).getByText("Stock bajo")).not.toHaveClass("hidden");
    expect(within(stockBajo()).getByText("1").className).toContain("text-warning-text");

    fireEvent.click(stockBajo());

    expect(stockBajo().className).toContain("text-warning-text");
    expect(stockBajo().className).not.toContain("danger");
    expect(screen.getByText("stock bajo")).toHaveClass("text-warning-text");
  });
});

describe("A product that arrives without its cost (S51)", () => {
  const costless = () => {
    const sent: Record<string, unknown> = product();
    delete sent.costPrice;
    return sent;
  };

  // The absence decides, not the role: the server is what leaves the field out.
  it.each(["CASHIER", "ADMIN"])("has no cost column nor folded cost for %s", (role) => {
    state.role = role;
    state.products = [costless()];
    render(<InventoryPage />);

    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).not.toContain("Costo");
    const table = screen.getByRole("table");
    expect(table).not.toHaveTextContent(/Costo/);
    expect(table).not.toHaveTextContent(/\$\s*0(?!\d|\.)/);
    const row = table.querySelector("tbody tr")!;
    expect(row.querySelectorAll("td")).toHaveLength(screen.getAllByRole("columnheader").length);
    expect(row).toHaveTextContent(/2\.000/);
  });

  it("opens read-only with no cost, profit nor margin, and no hole among the prices", () => {
    state.role = "CASHIER";
    state.products = [costless()];
    render(<InventoryPage />);

    fireEvent.click(screen.getByRole("button", { name: "Ver Panela" }));
    const prices = within(screen.getByRole("dialog")).getByRole("group", { name: "Precios" });

    expect(within(prices).queryByLabelText(/Precio de costo/)).not.toBeInTheDocument();
    expect(prices).not.toHaveTextContent(/Utilidad|%\s*$|100%/);
    const fields = within(prices).getByLabelText(/Precio de venta/).closest(".grid")!;
    expect(fields).toHaveClass("sm:grid-cols-2");
    expect(fields).not.toHaveClass("sm:grid-cols-3");
  });

  it("saves an edit without inventing a cost of zero", async () => {
    state.products = [costless()];
    render(<InventoryPage />);
    const dialog = openEdit();

    fireEvent.click(within(dialog).getByRole("button", { name: /^(Guardar|Actualizar)/ }));

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0].data.costPrice).toBeUndefined();
  });
});
