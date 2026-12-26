import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

const replaceMock = vi.fn();
const useSalesMock = vi.fn();
let currentSearchParams = new URLSearchParams();
let suspendPage = false;
const never = new Promise<never>(() => {});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock }),
  useSearchParams: () => {
    if (suspendPage) throw never;
    return currentSearchParams;
  },
}));
vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useSales", () => ({
  useSales: (params?: unknown) => useSalesMock(params),
}));
vi.mock("@/hooks/useLocations", () => ({
  useLocations: () => ({ data: [] }),
}));
vi.mock("@/hooks/useReceipt", () => ({
  downloadReceiptPdf: vi.fn(),
  openReceiptPdf: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin-1", role: "ADMIN", name: "Admin" } }),
}));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({ getApiErrorMessage: () => "Error" }));

import SalesPage from "./page";
import { formatDateTime } from "@/lib/utils";

const sale = {
  id: "sale-1",
  saleNumber: 180,
  status: "COMPLETED",
  total: 12345678,
  createdAt: "2026-12-23T17:00:00Z",
  customer: { name: "Maximiliano Rodríguez Paz" },
  payments: [{ method: "CASH", amount: 12345678 }],
  items: [],
  financed: false,
  user: { name: "Administrador Prueba PRO" },
  originSite: { id: "site-b", name: "Sucursal Norte" },
};
const date = formatDateTime(sale.createdAt);

function answer(sales: unknown[], extra: Record<string, unknown> = {}) {
  useSalesMock.mockReturnValue({
    data: {
      data: sales,
      meta: { total: sales.length, page: 1, limit: 10, totalPages: sales.length ? 1 : 0 },
    },
    isLoading: false,
    ...extra,
  });
}

/** A viewport that answers `min-width` queries, so 1400px can be told apart. */
function stubViewport(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function useView(mode: "grid" | "table") {
  window.localStorage.setItem("meperpos:view-mode:sales", mode);
}

beforeEach(() => {
  vi.clearAllMocks();
  currentSearchParams = new URLSearchParams();
  suspendPage = false;
  stubViewport(1440);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  answer([sale]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const table = () => screen.getByRole("table");
const header = (name: string) => within(table()).getByRole("columnheader", { name });
const bodyCells = () => Array.from(table().querySelectorAll("tbody tr td")) as HTMLElement[];
/** The body cell under a column header. */
function cell(name: string) {
  const headers = within(table()).getAllByRole("columnheader");
  return bodyCells()[headers.indexOf(header(name))];
}

describe("Sales table folds its columns below xl (S13, S12.1)", () => {
  beforeEach(() => useView("table"));

  it("keeps every column from 1400px, and hides date, seller, site and method below it", () => {
    render(<SalesPage />);

    expect(within(table()).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "N°", "Fecha", "Cliente", "Vendedor", "Sede", "Método", "Estado", "Total", "Acciones",
    ]);
    for (const name of ["Fecha", "Vendedor", "Sede", "Método"]) {
      expect(header(name)).toHaveClass("hidden", "min-[1400px]:table-cell");
      expect(cell(name)).toHaveClass("hidden", "min-[1400px]:table-cell");
    }
    for (const name of ["N°", "Cliente", "Estado", "Total", "Acciones"]) {
      expect(header(name)).not.toHaveClass("hidden");
      expect(cell(name)).not.toHaveClass("hidden");
    }
  });

  it("folds the date under the number as a muted line in proportional figures", () => {
    render(<SalesPage />);

    const line = within(cell("N°")).getByText(date);
    expect(line).toHaveClass("min-[1400px]:hidden", "text-muted-foreground");
    expect(line).not.toHaveClass("tabular-nums");
    expect(cell("N°")).toHaveClass("whitespace-nowrap");
    expect(cell("N°")).not.toHaveClass("tabular-nums");
    expect(cell("Fecha")).not.toHaveClass("tabular-nums");
  });

  it("folds the method under the total as a muted line", () => {
    render(<SalesPage />);

    const line = within(cell("Total")).getAllByText("Efectivo")[0].parentElement!;
    expect(line).toHaveClass("flex", "justify-end", "min-[1400px]:hidden", "text-muted-foreground");
  });

  it("keeps the financed tone on the folded line", () => {
    answer([{ ...sale, payments: [], financed: true }]);
    render(<SalesPage />);

    const line = within(cell("Total")).getAllByText("Financiado")[0].parentElement!;
    expect(line).toHaveClass("min-[1400px]:hidden", "text-info-text");
  });

  it("lays the method out as a block of its cell, so it shares the row's center", () => {
    render(<SalesPage />);

    const badge = within(cell("Método")).getAllByText("Efectivo")[0].parentElement!;
    expect(badge).toHaveClass("flex");
    expect(badge).not.toHaveClass("inline-flex");
  });

  it("aligns money as a numeric column that never wraps (S12.2, S12.6)", () => {
    render(<SalesPage />);

    expect(header("Total")).toHaveClass("text-right", "tabular-nums");
    expect(cell("Total")).toHaveClass("text-right", "tabular-nums", "whitespace-nowrap");
  });

  it("keeps truncated names readable from their title", () => {
    render(<SalesPage />);

    for (const [column, value] of [
      ["Cliente", "Maximiliano Rodríguez Paz"],
      ["Vendedor", "Administrador Prueba PRO"],
      ["Sede", "Sucursal Norte"],
    ]) {
      expect(cell(column)).toHaveClass("truncate");
      expect(within(cell(column)).getByText(value)).toHaveAttribute("title", value);
    }
  });

  it("ends the table card at its last row (S12.3)", () => {
    render(<SalesPage />);

    const card = table().parentElement!.parentElement!;
    expect(card).toHaveClass("rounded-xl");
    expect(card).not.toHaveClass("flex-1");
  });

  it.each([
    [1024, 5],
    [1440, 9],
  ])("spans the empty row over the columns shown at %ipx", (width, columns) => {
    stubViewport(width);
    answer([]);
    render(<SalesPage />);

    expect(bodyCells()[0]).toHaveAttribute("colspan", String(columns));
  });
});

describe("Sales cards (S13)", () => {
  beforeEach(() => useView("grid"));

  const card = () => screen.getByRole("button", { name: "Ver detalle de venta 180" });

  it("leads with number, customer and total, then the quiet lines", () => {
    render(<SalesPage />);

    const text = card().textContent!;
    const order = [
      "#180",
      "Maximiliano Rodríguez Paz",
      "12.345.678",
      date,
      "Administrador Prueba PRO",
      "Sucursal Norte",
      "Efectivo",
    ].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const label of ["Cliente", "Sede", "Fecha", "Vendedor", "Método de pago", "Total"]) {
      expect(within(card()).queryByText(label)).toBeNull();
    }
  });

  it("keeps each quiet line to one line, in muted ink", () => {
    render(<SalesPage />);

    for (const value of [date, "Administrador Prueba PRO", "Sucursal Norte"]) {
      const line = within(card()).getByText(value);
      expect(line).toHaveClass("truncate", "text-muted-foreground");
      expect(line).not.toHaveClass("tabular-nums");
      expect(line).toHaveAttribute("title", value);
    }
    expect(within(card()).getByText("Efectivo").parentElement).toHaveClass("text-muted-foreground");
  });

  it("names a missing customer and leaves out a missing site", () => {
    answer([{ ...sale, customer: null, originSite: null }]);
    render(<SalesPage />);

    expect(within(card()).getByText("Sin cliente")).toBeTruthy();
    expect(within(card()).queryByText("Sin sede")).toBeNull();
  });
});

describe("Sales empty result under a filter (S12.5)", () => {
  beforeEach(() => {
    useView("grid");
    answer([]);
  });

  it("only calls an unfiltered empty list unregistered", () => {
    render(<SalesPage />);

    expect(screen.getByText("No hay ventas registradas")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Limpiar filtros" })).toBeNull();
  });

  it("says so under a search and period, and clears them", async () => {
    render(<SalesPage />);
    await userEvent.type(screen.getByPlaceholderText("Buscar por N° o cliente..."), "zz");
    await userEvent.click(screen.getByRole("button", { name: "Hoy" }));

    expect(screen.getByText("Sin resultados para los filtros aplicados")).toBeTruthy();
    expect(screen.queryByText("No hay ventas registradas")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    const query = useSalesMock.mock.lastCall![0] as Record<string, unknown>;
    expect(query).toMatchObject({ page: 1 });
    for (const key of ["search", "status", "startDate", "endDate", "locationId", "customerId"]) {
      expect(query[key]).toBeUndefined();
    }
    expect(screen.getByText("No hay ventas registradas")).toBeTruthy();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("clears a status filter", async () => {
    render(<SalesPage />);
    await userEvent.click(screen.getByRole("button", { name: "Todos los estados" }));
    await userEvent.click(await screen.findByRole("option", { name: "Cancelada" }));

    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    expect((useSalesMock.mock.lastCall![0] as Record<string, unknown>).status).toBeUndefined();
  });

  it("leaves the customer history link when clearing", async () => {
    currentSearchParams = new URLSearchParams([["customerId", "customer-1"]]);
    render(<SalesPage />);

    await userEvent.click(screen.getByRole("button", { name: "Limpiar filtros" }));

    expect(replaceMock).toHaveBeenCalledWith("/sales");
  });
});

describe("Sales table skeleton matches the columns", () => {
  const headerBars = () => screen.getByRole("status").children[1].children.length;

  beforeEach(() => useView("table"));

  it.each([
    [1024, 5],
    [1440, 9],
  ])("while the sales load at %ipx", (width, columns) => {
    vi.useFakeTimers();
    stubViewport(width);
    useSalesMock.mockReturnValue({ data: undefined, isLoading: true });
    render(<SalesPage />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(headerBars()).toBe(columns);
  });

  it.each([
    [1024, 5],
    [1440, 9],
  ])("in the route fallback at %ipx", (width, columns) => {
    stubViewport(width);
    suspendPage = true;
    render(<SalesPage />);

    expect(headerBars()).toBe(columns);
  });
});

describe("Sales default view", () => {
  it("opens as a table when nothing was chosen before", () => {
    render(<SalesPage />);

    expect(table()).toBeTruthy();
  });

  it("keeps the cards for whoever chose them", () => {
    useView("grid");
    render(<SalesPage />);

    expect(screen.queryByRole("table")).toBeNull();
  });

  it("loads with the shape of the view it will open in", () => {
    suspendPage = true;
    const placeholder = () => {
      const { container, unmount } = render(<SalesPage />);
      const html = container.innerHTML;
      unmount();
      return html;
    };

    const byDefault = placeholder();
    useView("table");
    expect(byDefault).toBe(placeholder());
    useView("grid");
    expect(byDefault).not.toBe(placeholder());
  });
});
