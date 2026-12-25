import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Sale } from "@/types";
import { formatDateTime } from "@/lib/utils";

const pushMock = vi.fn();
const useSaleMock = vi.fn();
const axiosIsAxiosErrorMock = vi.fn();

vi.mock("axios", () => ({
  default: {
    isAxiosError: (error: unknown) => axiosIsAxiosErrorMock(error),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useParams: () => ({ id: "sale-1" }),
}));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/ui/Button", () => ({
  Button: ({
    children,
    onClick,
    className,
  }: {
    children: ReactNode;
    onClick?: () => void;
    className?: string;
  }) => (
    <button type="button" onClick={onClick} className={className}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/Card", () => ({
  Card: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

vi.mock("@/hooks/useSales", () => ({
  useSale: (id: string) => useSaleMock(id),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: () => "No se pudo cargar el detalle de la venta.",
}));

vi.mock("@/hooks/useReceipt", () => ({
  downloadReceiptPdf: vi.fn(),
  openReceiptPdf: vi.fn(),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
  }),
}));

import SaleDetailPage from "./page";

function makeSale(): Sale {
  return {
    id: "sale-1",
    saleNumber: 101,
    customerId: null,
    subtotal: 100000,
    taxAmount: 0,
    discountAmount: 0,
    total: 100000,
    amountPaid: 100000,
    change: 0,
    status: "COMPLETED",
    userId: "user-1",
    user: {
      id: "user-1",
      name: "Cajero Uno",
      email: "cajero@example.com",
    },
    items: [
      {
        id: "item-1",
        saleId: "sale-1",
        productId: "product-1",
        product: {
          id: "product-1",
          name: "Casco",
          sku: "SKU-1",
          barcode: null,
          description: null,
          costPrice: 50000,
          salePrice: 100000,
          taxRate: 0,
          stock: 10,
          minStock: 1,
          imageUrl: null,
          categoryId: "cat-1",
          active: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        },
        quantity: 1,
        unitPrice: 100000,
        taxRate: 0,
        discountAmount: 0,
        subtotal: 100000,
        total: 100000,
      },
    ],
    payments: [
      {
        id: "pay-1",
        saleId: "sale-1",
        method: "CASH",
        amount: 100000,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
  };
}

describe("Recent-sales drill-down detail outcomes (#15)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    axiosIsAxiosErrorMock.mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders authorized detail view for /sales/{id}", async () => {
    useSaleMock.mockReturnValue({
      data: makeSale(),
      isLoading: false,
      error: null,
    });

    render(<SaleDetailPage />);

    expect(screen.getByText("Detalle de venta")).toBeTruthy();
    expect(screen.getByText("N° 101")).toBeTruthy();
    expect(screen.getByText("Cajero Uno")).toBeTruthy();
  });

  it("shows clean denial UX for unauthorized detail access", async () => {
    const forbiddenError = { response: { status: 403 } };
    axiosIsAxiosErrorMock.mockReturnValue(true);

    useSaleMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: forbiddenError,
    });

    render(<SaleDetailPage />);

    expect(screen.getByText("No se pudo abrir la venta")).toBeTruthy();
    expect(screen.getByText("No tienes permisos para ver esta venta.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Volver" })).toBeTruthy();
  });

  // S1.2: below lg the fixed top bar carries the back chevron, so the in-content
  // copy is hidden there and kept for the desktop rail layout.
  it("leaves the in-content back button to the mobile top bar", () => {
    useSaleMock.mockReturnValue({
      data: makeSale(),
      isLoading: false,
      error: null,
    });

    render(<SaleDetailPage />);

    const back = screen.getByRole("button", { name: "Volver" });
    expect(back).toHaveClass("hidden");
    expect(back).toHaveClass("lg:inline-flex");
  });
});

describe("Sale detail follows the purchase order detail (S38)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    axiosIsAxiosErrorMock.mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
  });

  function renderSale(overrides: Record<string, unknown> = {}) {
    useSaleMock.mockReturnValue({
      data: { ...makeSale(), ...overrides },
      isLoading: false,
      error: null,
    });
    render(<SaleDetailPage />);
  }

  const factOf = (label: string) =>
    within(screen.getByTestId("sale-facts")).getByText(label, { selector: "dt" })
      .nextElementSibling as HTMLElement;

  it("states the facts in one definition list, with N° and a date outside any chip", () => {
    renderSale({ customer: { name: "Ana Gómez" } });

    expect(screen.getByTestId("sale-facts").tagName).toBe("DL");
    expect(factOf("Venta")).toHaveTextContent("N° 101");
    expect(factOf("Estado")).toHaveTextContent("Completada");
    expect(factOf("Fecha")).toHaveTextContent(formatDateTime("2026-01-01T12:00:00.000Z"));
    expect(factOf("Fecha").querySelector('[class*="border"], .tabular-nums')).toBeNull();
    expect(factOf("Cliente")).toHaveTextContent("Ana Gómez");
    expect(factOf("Vendedor")).toHaveTextContent("Cajero Uno");
    expect(factOf("Pago")).toHaveTextContent(/Efectivo: \$\s100\.000/);
    expect(screen.queryByText("#101")).toBeNull();
  });

  it("lists the items in a table with numeric cells and whole names", () => {
    renderSale();

    const table = screen.getByRole("table");
    expect(
      within(table).getAllByRole("columnheader").map((cell) => cell.textContent),
    ).toEqual(["Producto", "Cantidad", "Precio unit.", "Total"]);

    const [, row] = within(table).getAllByRole("row");
    const [name, quantity, unitPrice, total] = within(row).getAllByRole("cell");
    expect(within(name).getByText("Casco").className).not.toContain("truncate");
    for (const cell of [quantity, unitPrice, total]) {
      expect(cell).toHaveClass("text-right", "tabular-nums");
    }
    expect(quantity).toHaveTextContent("1");
    expect(total).toHaveTextContent(/\$\s100\.000/);
  });

  it("reads money that arrives as decimal text", () => {
    const base = makeSale();
    renderSale({
      subtotal: "1200000.00",
      taxAmount: "228000.00",
      discountAmount: "28000.00",
      total: "1400000.00",
      payments: [{ ...base.payments![0], amount: "1400000.00" }],
      items: [{ ...base.items[0], unitPrice: "600000.00", quantity: 2, total: "1400000.00" }],
    });

    const summary = screen.getByRole("heading", { name: "Resumen de la venta" })
      .parentElement as HTMLElement;
    expect(summary).toHaveTextContent(/Subtotal\$\s1\.200\.000/);
    expect(summary).toHaveTextContent(/Impuestos\$\s228\.000/);
    expect(summary).toHaveTextContent(/Descuento-\$\s28\.000/);
    expect(summary).toHaveTextContent(/Total\$\s1\.400\.000/);
    expect(factOf("Pago")).toHaveTextContent(/\$\s1\.400\.000/);
    expect(screen.getByRole("table")).toHaveTextContent(/\$\s600\.000/);
  });

  it("omits a discount of zero written as text", () => {
    renderSale({ discountAmount: "0.00" });

    expect(screen.queryByText("Descuento")).toBeNull();
  });

  it("says once that a sale is financed, in the payment fact", () => {
    renderSale({ financed: true, payments: [] });

    expect(screen.getAllByText("Financiado")).toHaveLength(1);
    expect(factOf("Pago")).toHaveTextContent("Financiado");
    expect(factOf("Pago")).toHaveTextContent("El cobro se registra en el préstamo asociado.");
  });
});
