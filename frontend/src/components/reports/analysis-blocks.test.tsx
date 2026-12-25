import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type {
  AppliedRange,
  CashFlowReport,
  CustomerStatistics,
  FinancialOverview,
  FinancialReport,
  InventorySnapshotReport,
  UserPerformanceReport,
} from "@/types";
import { CashPaymentsBlock } from "./CashPaymentsBlock";
import { CategoriesBlock } from "./CategoriesBlock";
import { CustomersBlock } from "./CustomersBlock";
import { EconomySection } from "./EconomySection";
import { InventoryBlock } from "./InventoryBlock";
import { SellerPerformanceBlock } from "./SellerPerformanceBlock";
import { ProductProfitBlock } from "./ProductProfitBlock";
import { TopProductsBlock } from "./TopProductsBlock";

const range: AppliedRange = {
  startDate: "2026-03-01",
  endDate: "2026-03-15",
  timezone: "America/Bogota",
};

const idle = { isLoading: false, error: null, refetch: () => undefined };

const envelope = <T,>(data: T) => ({ data: { data, appliedRange: range }, ...idle });

const cash = (overrides: Partial<CashFlowReport> = {}): CashFlowReport => ({
  accountingBasis: "PAYMENTS",
  netFlow: "70000.00",
  collections: { total: "130000.00", byPaymentMethod: [] },
  expensePayments: { total: "60000.00", byPaymentMethod: [] },
  appliedRange: range,
  ...overrides,
});

afterEach(cleanup);

describe("Caja y pagos", () => {
  it("merges cash and payment methods into one section with two halves", () => {
    render(
      <CashPaymentsBlock
        cash={{ data: cash(), ...idle }}
        payments={envelope([
          { paymentMethod: "CASH", total: 120000, subtotal: 100000, count: 3 },
        ])}
      />,
    );

    // One card, one heading: the two halves are not sections of their own.
    expect(screen.getAllByRole("heading", { name: "Caja y pagos" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Métodos de pago" })).toBeNull();

    const section = screen.getByRole("heading", { name: "Caja y pagos" }).closest("section")!;
    expect(within(section).getByText("Plata que entró")).toBeInTheDocument();
    expect(within(section).getByText("Plata que salió")).toBeInTheDocument();
    expect(within(section).getByText("Métodos de pago")).toBeInTheDocument();
    expect(within(section).getByText("Efectivo")).toBeInTheDocument();
  });

  it("shows the net flow the server sent and never re-subtracts it", () => {
    const { unmount } = render(
      <CashPaymentsBlock
        cash={{ data: cash(), ...idle }}
        payments={envelope([])}
      />,
    );

    expect(screen.getByText("Flujo neto de caja").closest("div")).toHaveTextContent("70.000");
    unmount();

    // An older response without `netFlow` drops the row instead of guessing.
    render(
      <CashPaymentsBlock
        cash={{ data: cash({ netFlow: undefined }), ...idle }}
        payments={envelope([])}
      />,
    );
    expect(screen.queryByText("Flujo neto de caja")).toBeNull();
  });

  it("keeps each half in its own state when only one request fails", () => {
    render(
      <CashPaymentsBlock
        cash={{ data: undefined, isLoading: false, error: new Error("network"), refetch: () => undefined }}
        payments={envelope([
          { paymentMethod: "CARD", total: 120000, subtotal: 100000, count: 3 },
        ])}
      />,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Tarjeta")).toBeInTheDocument();
    expect(screen.getByText("3 pagos")).toBeInTheDocument();
  });

  it("hides the payment methods that collected nothing", () => {
    render(
      <CashPaymentsBlock
        cash={{ data: cash(), ...idle }}
        payments={envelope([
          { paymentMethod: "CASH", total: 0, subtotal: 0, count: 0 },
          { paymentMethod: "CARD", total: 120000, subtotal: 100000, count: 3 },
        ])}
      />,
    );

    expect(screen.getByText("Tarjeta")).toBeInTheDocument();
    expect(screen.queryByText("Efectivo")).toBeNull();
  });

  it("collapses a period without payments into one line inside the same card", () => {
    render(
      <CashPaymentsBlock
        cash={{ data: cash(), ...idle }}
        payments={envelope([{ paymentMethod: "CASH", total: 0, subtotal: 0, count: 0 }])}
      />,
    );

    expect(screen.getByText("Sin pagos registrados en el período.")).toBeInTheDocument();
  });
});

describe("Productos más vendidos", () => {
  it("keeps the ranked list and the empty line it had before the layout change", () => {
    render(
      <TopProductsBlock
        query={envelope([
          { productId: "p-1", productName: "Casco", quantity: 4, total: 100000, stock: 8 },
        ])}
      />,
    );

    expect(screen.getByText("Casco")).toBeInTheDocument();
    expect(screen.getByText("4 vendidos")).toBeInTheDocument();
    cleanup();

    render(<TopProductsBlock query={envelope([])} />);
    expect(screen.getByText("Sin productos vendidos en el período.")).toBeInTheDocument();
  });
});

describe("Inventario actual", () => {
  const inventory = (): InventorySnapshotReport => ({
    isCurrentSnapshot: true,
    valuationBasis: "CURRENT_STOCK_AT_CURRENT_COST",
    current: {
      stockQuantity: 1155,
      stockValue: "4520400.00",
      retailValue: "7379800.00",
      potentialProfit: "2859400.00",
    },
    movements: { totalQuantity: 0, byType: {} },
    appliedRange: range,
  });

  it("puts its four figures on one strip instead of two half-width rows", () => {
    const { container } = render(<InventoryBlock query={{ data: inventory(), ...idle }} />);
    const strip = container.querySelector("[data-stat-strip='inventory']")!;

    expect(strip.children).toHaveLength(4);
    expect(strip.className).toContain("sm:grid-cols-4");
    for (const label of [
      "Lo que costó tu inventario",
      "Lo que vale si vendes todo",
      "Ganancia posible",
      "Unidades en stock",
    ]) {
      expect(within(strip as HTMLElement).getByText(label)).toBeInTheDocument();
    }
  });
});

describe("Categorías", () => {
  it("draws one 100% bar and its legend without an Otras slice while everything fits", () => {
    render(
      <CategoriesBlock
        query={envelope([
          { category: "Cascos", total: 75, quantity: 3 },
          { category: "Repuestos", total: 25, quantity: 2 },
        ])}
      />,
    );

    expect(
      screen.getByRole("img", { name: /Mezcla de ventas por categoría/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Cascos")).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
    expect(screen.queryByText("Otras")).toBeNull();
  });

  it("groups the sixth category onwards as Otras", () => {
    render(
      <CategoriesBlock
        query={envelope([
          { category: "Repuestos", total: 400, quantity: 4 },
          { category: "Accesorios", total: 300, quantity: 3 },
          { category: "Cascos", total: 100, quantity: 1 },
          { category: "Aceites", total: 90, quantity: 2 },
          { category: "Llantas", total: 60, quantity: 1 },
          { category: "Baterías", total: 30, quantity: 1 },
          { category: "Varios", total: 20, quantity: 1 },
        ])}
      />,
    );

    expect(screen.getByText("Otras")).toBeInTheDocument();
    expect(screen.getByText("5%")).toBeInTheDocument();
    expect(screen.queryByText("Baterías")).toBeNull();
  });

  it("sets the legend in two columns on wide screens", () => {
    const { container } = render(
      <CategoriesBlock
        query={envelope([
          { category: "Cascos", total: 400, quantity: 3 },
          { category: "Repuestos", total: 300, quantity: 2 },
          { category: "Aceites", total: 200, quantity: 1 },
          { category: "Llantas", total: 100, quantity: 1 },
        ])}
      />,
    );
    const legend = container.querySelector("[data-category-legend]")!;

    expect(legend.children).toHaveLength(4);
    expect(legend.className).toContain("lg:grid-cols-2");
  });

  it("collapses an empty category mix into one line", () => {
    render(<CategoriesBlock query={envelope([])} />);

    expect(screen.getByText("Sin ventas por categoría en el período.")).toBeInTheDocument();
  });
});

describe("Mejores clientes", () => {
  const customer = (index: number) => ({
    customerId: `c-${index}`,
    customerName: `Cliente ${index}`,
    totalSales: index,
    totalRevenue: 50000 * index,
  });

  it("renders one row as a sentence instead of a table card", () => {
    render(
      <CustomersBlock
        query={{
          data: { totalCustomers: 1, activeCustomers: 1, topCustomers: [customer(2)], appliedRange: range },
          ...idle,
        }}
      />,
    );

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(/Cliente 2 compró 2 veces/)).toBeInTheDocument();
  });

  it("keeps the customer table to five rows", () => {
    const topCustomers = [1, 2, 3, 4, 5, 6, 7].map(customer);
    render(
      <CustomersBlock
        query={{
          data: { totalCustomers: 7, activeCustomers: 7, topCustomers, appliedRange: range },
          ...idle,
        }}
      />,
    );

    const table = within(screen.getByRole("table"));
    expect(table.getAllByText(/^Cliente \d$/)).toHaveLength(5);
    expect(table.queryByText("Cliente 7")).toBeNull();
  });

  it("says plainly when nobody bought on account", () => {
    const data: CustomerStatistics = {
      totalCustomers: 0,
      activeCustomers: 0,
      topCustomers: [],
      appliedRange: range,
    };
    render(<CustomersBlock query={{ data, ...idle }} />);

    expect(
      screen.getByText("Sin compras registradas con cliente en el período."),
    ).toBeInTheDocument();
  });
});

describe("Ventas por vendedor", () => {
  const seller = (index: number) => ({
    userId: `u-${index}`,
    userName: `Vendedor ${index}`,
    salesCount: 3,
    revenue: 180000 * index,
    avgTicket: 60000,
    uniqueCustomers: 2,
  });

  it("shows the ticket the server computed for each seller", () => {
    const data: UserPerformanceReport = { data: [seller(1)], appliedRange: range };
    render(<SellerPerformanceBlock query={{ data, ...idle }} />);

    const row = screen.getByText("Vendedor 1").closest("tr");
    expect(row).not.toBeNull();
    expect(within(row!).getByText(/^\$\s*60\.000$/)).toBeInTheDocument();
    expect(within(row!).getByText("3")).toBeInTheDocument();
  });

  it("stops the ranking at five sellers", () => {
    const data: UserPerformanceReport = {
      data: [1, 2, 3, 4, 5, 6].map(seller),
      appliedRange: range,
    };
    render(<SellerPerformanceBlock query={{ data, ...idle }} />);

    expect(screen.getAllByText(/^Vendedor \d$/)).toHaveLength(5);
    expect(screen.getByText("1 vendedor más con ventas en el período.")).toBeInTheDocument();
  });

  it("collapses a period without sellers into one line", () => {
    render(
      <SellerPerformanceBlock query={{ data: { data: [], appliedRange: range }, ...idle }} />,
    );

    expect(screen.getByText("Sin ventas por vendedor en el período.")).toBeInTheDocument();
  });
});

describe("Ganancia por producto", () => {
  it("ranks the five products with the biggest gross profit", () => {
    render(
      <ProductProfitBlock
        products={[
          { productId: "a", productName: "Casco", categoryName: "Repuestos", quantity: 2, netRevenue: "100.00", cogs: "50.00", grossProfit: "10.00", marginPercentage: 10 },
          { productId: "b", productName: "Llanta", categoryName: "Repuestos", quantity: 1, netRevenue: "300.00", cogs: "120.00", grossProfit: "180.00", marginPercentage: 60 },
        ]}
      />,
    );

    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Llanta")).toBeInTheDocument();
    expect(within(rows[0]).getByText("60,0%")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Casco")).toBeInTheDocument();
  });

  it("collapses a period without margins into one line", () => {
    render(<ProductProfitBlock products={[]} />);

    expect(screen.getByText("Sin ganancia por producto en el período.")).toBeInTheDocument();
  });
});

describe("Economía", () => {
  const report = (overrides: Partial<FinancialReport> = {}): FinancialReport => ({
    netIncome: "100000.00",
    attributableRevenue: "95000.00",
    tax: "0.00",
    cogs: "40000.00",
    grossProfit: "55000.00",
    grossMarginPercentage: 45.3,
    operatingExpenses: "9000.00",
    netProfit: "46000.00",
    netMarginPercentage: 24.5,
    products: [],
    dataQuality: { snapshotBackedItems: 3, excludedItems: 0, excludedQuantity: 0 },
    ...overrides,
  });
  const overview: FinancialOverview = {
    current: report(),
    previous: report({ netIncome: "80000.00", netProfit: "30000.00", operatingExpenses: "12000.00" }),
    deltas: {
      netIncome: { absolute: "20000.00", percentage: 25 },
      operatingExpenses: { absolute: "-3000.00", percentage: -25 },
    },
    appliedRange: range,
    comparisonRange: range,
  };
  const renderEconomy = (data: FinancialOverview = overview) => {
    render(<EconomySection query={{ data, ...idle }} />);
    return screen.getByRole("heading", { name: "Economía" }).closest("section")!;
  };

  it("never paints a fall in expenses red nor a rise green", () => {
    for (const percentage of [-25, 25]) {
      renderEconomy({
        ...overview,
        deltas: { operatingExpenses: { absolute: "0.00", percentage } },
      });
      const pill = screen.getByText(`${percentage > 0 ? "+" : ""}${percentage},0%`);
      expect(pill.className).not.toMatch(/success|danger/);
      cleanup();
    }

    renderEconomy();
    expect(screen.getByText("+25,0%").className).toContain("text-success-text");
  });

  it("writes the margins with es-CO decimals", () => {
    renderEconomy();

    expect(screen.getByText("45,3% de margen sobre ventas")).toBeInTheDocument();
    expect(screen.getByText("24,5% de margen neto")).toBeInTheDocument();
  });

  it("divides its inner groups instead of boxing them inside the card", () => {
    const section = renderEconomy();

    // The shared KPI cards are flattened into divided columns.
    const columns = screen.getByText("Lo que entró por ventas").closest("[data-kpi-columns]")!;
    expect(columns).toHaveClass(
      "gap-px",
      "[&>div]:border-0",
      "[&>div]:rounded-none",
      "[&>div]:shadow-none",
    );
    const boxes = Array.from(section.querySelectorAll("*")).filter(
      (node) =>
        node.parentElement !== columns && /(^| )rounded-(lg|xl)( |$)/.test(node.getAttribute("class") ?? ""),
    );
    expect(boxes).toEqual([]);
  });

  it("keeps the costs in neutral ink and colours only the result", () => {
    renderEconomy();

    for (const label of ["(-) Costo de productos", "(-) Gastos"]) {
      expect(screen.getByText(label).parentElement!.outerHTML).not.toMatch(/danger|success/);
    }
    const result = screen.getAllByText("Ganancia real").at(-1)!.parentElement!;
    expect(result.outerHTML).toContain("text-success-text");
  });

  it("leaves the compared figures readable by a screen reader", () => {
    renderEconomy();

    for (const figure of [/80\.000/, /30\.000/, /12\.000/]) {
      expect(screen.getByText(figure).closest("[role='img']")).toBeNull();
    }
    expect(screen.queryByText(/Granularidad/)).toBeNull();
  });
});

describe("Inventario y caja sin cajas anidadas", () => {
  it("separates the figures with lines, without a frame of their own", () => {
    render(
      <CashPaymentsBlock cash={{ data: cash(), ...idle }} payments={envelope([])} />,
    );
    const strip = screen.getByText("Plata que entró").closest(".gap-px")!;
    expect(strip).not.toHaveClass("border");
    expect(strip).not.toHaveClass("rounded-lg");
    cleanup();

    const { container } = render(
      <InventoryBlock
        query={{
          data: {
            isCurrentSnapshot: true,
            valuationBasis: "CURRENT_STOCK_AT_CURRENT_COST",
            current: { stockQuantity: 1, stockValue: "1.00", retailValue: "2.00", potentialProfit: "1.00" },
            movements: { totalQuantity: 0, byType: {} },
            appliedRange: range,
          },
          ...idle,
        }}
      />,
    );
    const inventory = container.querySelector("[data-stat-strip='inventory']")!;
    expect(inventory).not.toHaveClass("border");
    expect(inventory).not.toHaveClass("rounded-lg");
  });
});

describe("Tablas sin desplazamiento lateral", () => {
  const name = "Nombre muy largo que no cabe en la columna de un teléfono";

  function expectFits() {
    const table = screen.getByRole("table");
    expect(table.className).not.toMatch(/min-w-/);
    const label = screen.getByTitle(name);
    expect(label).toHaveClass("truncate");
    expect(label.closest("td")).toHaveClass("w-full", "max-w-0");
  }

  it("folds units and margin under the product name on a phone", () => {
    render(
      <ProductProfitBlock
        products={[
          { productId: "a", productName: name, categoryName: "R", quantity: 7, netRevenue: "1.00", cogs: "0.00", grossProfit: "118990600.00", marginPercentage: 60 },
        ]}
      />,
    );

    expectFits();
    for (const header of ["Unidades", "Margen"]) {
      expect(screen.getByRole("columnheader", { name: header })).toHaveClass("hidden", "sm:table-cell");
    }
    expect(screen.getByText("7 unidades · Margen 60,0%")).toHaveClass("sm:hidden");
    expect(screen.getByText(/118\.990\.600/)).toHaveClass("whitespace-nowrap");
  });

  it("truncates a long customer name instead of widening the table", () => {
    render(
      <CustomersBlock
        query={{
          data: {
            totalCustomers: 2,
            activeCustomers: 2,
            topCustomers: [
              { customerId: "a", customerName: name, totalSales: 1, totalRevenue: 118990600 },
              { customerId: "b", customerName: "Ana", totalSales: 1, totalRevenue: 1 },
            ],
            appliedRange: range,
          },
          ...idle,
        }}
      />,
    );

    expectFits();
    expect(screen.getByText(/118\.990\.600/)).toHaveClass("whitespace-nowrap");
  });

  it("folds sales and ticket under the seller name on a phone", () => {
    render(
      <SellerPerformanceBlock
        query={{
          data: {
            data: [{ userId: "u", userName: name, salesCount: 1, revenue: 118990600, avgTicket: 60000, uniqueCustomers: 1 }],
            appliedRange: range,
          },
          ...idle,
        }}
      />,
    );

    expectFits();
    for (const header of ["Ventas", "Ticket promedio"]) {
      expect(screen.getByRole("columnheader", { name: header })).toHaveClass("hidden", "sm:table-cell");
    }
    expect(screen.getByText("1 venta").parentElement).toHaveClass("sm:hidden");
    expect(screen.getByText(/^Ticket .*60\.000$/)).toHaveClass("whitespace-nowrap");
    expect(screen.getByText(/118\.990\.600/)).toHaveClass("whitespace-nowrap");
  });
});

describe("Ganancia por producto cuando la consulta falla", () => {
  it("says the request failed and offers a retry instead of an empty period", () => {
    const onRetry = vi.fn();
    render(<ProductProfitBlock products={[]} error={new Error("network")} onRetry={onRetry} />);

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Sin ganancia por producto en el período.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Reintentar/ }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("Resaltado desde la leyenda", () => {
  function expectHighlight(barName: RegExp, rowText: string, position: number) {
    const segments = () => Array.from(screen.getByRole("img", { name: barName }).children);
    const row = screen.getByText(rowText).closest("li")!;
    expect(row).toHaveAttribute("tabindex", "0");

    for (const [enter, leave] of [
      [fireEvent.mouseEnter, fireEvent.mouseLeave],
      [fireEvent.focus, fireEvent.blur],
    ]) {
      enter(row);
      segments().forEach((segment, index) => {
        expect(segment.classList.contains("opacity-30")).toBe(index !== position);
      });
      leave(row);
      for (const segment of segments()) expect(segment).not.toHaveClass("opacity-30");
    }
  }

  it("highlights the category of the hovered or focused row", () => {
    render(
      <CategoriesBlock
        query={envelope([
          { category: "Cascos", total: 75, quantity: 3 },
          { category: "Repuestos", total: 25, quantity: 2 },
        ])}
      />,
    );

    expectHighlight(/por categoría/, "Repuestos", 1);
  });

  it("highlights the payment method of the hovered or focused row", () => {
    render(
      <CashPaymentsBlock
        cash={{ data: cash(), ...idle }}
        payments={envelope([
          { paymentMethod: "CASH", total: 75, subtotal: 75, count: 1 },
          { paymentMethod: "CARD", total: 25, subtotal: 25, count: 1 },
        ])}
      />,
    );

    expectHighlight(/por método de pago/, "Tarjeta", 1);
  });
});
