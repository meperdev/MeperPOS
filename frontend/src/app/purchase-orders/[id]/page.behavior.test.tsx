import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { PurchaseOrder } from "@/types";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let searchParams = new URLSearchParams();
const usePurchaseOrderMock = vi.fn();
const downloadPurchaseOrderPdfMock = vi.fn();
const axiosIsAxiosErrorMock = vi.fn();

vi.mock("axios", () => ({
  default: {
    isAxiosError: (error: unknown) => axiosIsAxiosErrorMock(error),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
  useParams: () => ({ id: "po-1" }),
  useSearchParams: () => searchParams,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: ReactNode;
    href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/layout/DashboardLayout", () => ({
  DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@/components/ui/Button", () => ({
  Button: ({
    children,
    onClick,
    disabled,
    variant = "primary",
    className,
  }: {
    children: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    variant?: string;
    className?: string;
  }) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-variant={variant}
      className={className}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/components/purchase-orders/PurchaseOrderStatusBadge", () => ({
  PurchaseOrderStatusBadge: ({
    status,
    sent,
    overdue,
  }: {
    status: string;
    sent?: boolean;
    overdue?: boolean;
  }) => (
    <span data-testid="status-badge">
      {[status, sent ? "sent" : null, overdue ? "overdue" : null]
        .filter(Boolean)
        .join(" ")}
    </span>
  ),
}));

vi.mock("@/components/purchase-orders/ConfirmSendModal", () => ({
  ConfirmSendModal: () => <div>confirm send modal</div>,
}));

vi.mock("@/components/purchase-orders/RepeatOrderModal", () => ({
  RepeatOrderModal: () => <div>repeat order modal</div>,
}));

vi.mock("@/components/purchase-orders/ReceiveItemsModal", () => ({
  ReceiveItemsModal: () => <div>receive modal</div>,
}));

vi.mock("@/components/purchase-orders/CancelPurchaseOrderModal", () => ({
  CancelPurchaseOrderModal: () => <div>cancel modal</div>,
}));

vi.mock("@/components/purchase-orders/EditDraftModal", () => ({
  EditDraftModal: ({ onClose }: { onClose: () => void }) => (
    <div>
      edit modal
      <button type="button" onClick={onClose}>
        close edit
      </button>
    </div>
  ),
}));

vi.mock("@/hooks/usePurchaseOrders", () => ({
  usePurchaseOrder: (id: string) => usePurchaseOrderMock(id),
  downloadPurchaseOrderPdf: (order: unknown) =>
    downloadPurchaseOrderPdfMock(order),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", role: "ADMIN", name: "Admin", email: "admin@example.com" },
  }),
}));

vi.mock("@/lib/api", () => ({
  getApiErrorMessage: () => "No se pudo cargar la orden de compra.",
}));

import PurchaseOrderDetailPage from "./page";

function makeOrder(overrides: Partial<PurchaseOrder> = {}): PurchaseOrder {
  return {
    id: "po-1",
    orderNumber: 12,
    supplierId: "supplier-1",
    supplier: {
      id: "supplier-1",
      name: "Proveedor Andino",
      documentNumber: "900123456",
      active: true,
      createdAt: "2026-04-19T00:00:00.000Z",
      updatedAt: "2026-04-19T00:00:00.000Z",
    },
    createdById: "user-1",
    createdBy: { id: "user-1", name: "Admin" },
    status: "PENDING",
    subtotal: 500,
    taxAmount: 95,
    total: 595,
    notes: "Urgente",
    confirmedAt: "2026-04-19T10:00:00.000Z",
    receivedAt: null,
    cancelledAt: null,
    cancelReason: null,
    createdAt: "2026-04-19T09:00:00.000Z",
    updatedAt: "2026-04-19T09:00:00.000Z",
    items: [
      {
        id: "poi-1",
        purchaseOrderId: "po-1",
        productId: "prod-1",
        product: { id: "prod-1", name: "Producto Uno", sku: "SKU-1" },
        qtyOrdered: 5,
        qtyReceived: 2,
        unitCost: 100,
        taxRate: 19,
        subtotal: 500,
        taxAmount: 95,
      },
    ],
    ...overrides,
  };
}

describe("Purchase order detail page behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    axiosIsAxiosErrorMock.mockReturnValue(false);
    downloadPurchaseOrderPdfMock.mockResolvedValue(undefined);
    searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  it("adds the tax to a line that arrives as decimal text, as the API sends it", () => {
    // Prisma serializes Decimal columns as strings: adding them joined the
    // digits, and a line of $ 91.200 without tax read $ 912.000.
    const order = makeOrder();
    const decimals = { subtotal: "91200", taxAmount: "17328" } as unknown as { subtotal: number; taxAmount: number };
    usePurchaseOrderMock.mockReturnValue({
      data: { ...order, items: [{ ...order.items![0], ...decimals }] },
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    // The table and the narrow list both print the line.
    expect(screen.getAllByText(/^\$\s108\.528$/)).toHaveLength(2);
  });

  it("hides cancellation for partially received orders", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({ status: "PARTIAL_RECEIVED" }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.queryByRole("button", { name: /Cancelar OC/i })).toBeNull();
    expect(screen.getByRole("button", { name: /Recibir pendientes/i })).toBeTruthy();
  });

  it("opens confirm and send in one place for a draft", async () => {
    const user = userEvent.setup();
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({ status: "DRAFT", confirmedAt: null }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.queryByText("confirm send modal")).toBeNull();
    expect(screen.queryByRole("button", { name: /Descargar PDF/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Confirmar y enviar/i }));

    expect(screen.getByText("confirm send modal")).toBeTruthy();
  });

  it("offers Enviar on a confirmed order that was not sent", async () => {
    const user = userEvent.setup();
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({ sentAt: null }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.queryByRole("button", { name: /Confirmar y enviar/i })).toBeNull();
    expect(screen.getByTestId("status-badge").textContent).toBe("PENDING");
    await user.click(screen.getByRole("button", { name: /Enviar al proveedor/i }));

    expect(screen.getByText("confirm send modal")).toBeTruthy();
  });

  it("shows a sent order as sent and downloads its PDF again", async () => {
    const user = userEvent.setup();
    const order = makeOrder({ sentAt: "2026-04-19T11:00:00.000Z", sentVia: "PDF" });
    usePurchaseOrderMock.mockReturnValue({
      data: order,
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByTestId("status-badge").textContent).toBe("PENDING sent");
    expect(screen.getByText("Enviada al proveedor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Enviar al proveedor/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: /Descargar PDF/i }));

    expect(downloadPurchaseOrderPdfMock).toHaveBeenCalledWith(order);
  });

  it("shows the expected delivery day as stored and flags an overdue order", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({
        expectedDeliveryDate: "2026-04-25T00:00:00.000Z",
        overdue: true,
      }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByText("Entrega esperada")).toBeTruthy();
    expect(screen.getByText("25 de abril de 2026")).toBeTruthy();
    expect(screen.getByTestId("status-badge").textContent).toBe("PENDING overdue");
  });

  it("offers Repetir pedido on any order, including a cancelled one", async () => {
    const user = userEvent.setup();
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({ status: "CANCELLED", cancelledAt: "2026-04-20T00:00:00.000Z" }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    await user.click(screen.getByRole("button", { name: /Repetir pedido/i }));

    expect(screen.getByText("repeat order modal")).toBeTruthy();
  });

  it("opens a repeated draft with the editor, and drops the flag on close", async () => {
    const user = userEvent.setup();
    searchParams = new URLSearchParams("edit=1");
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({ status: "DRAFT", confirmedAt: null }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByText("edit modal")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "close edit" }));

    expect(screen.queryByText("edit modal")).toBeNull();
    expect(replaceMock).toHaveBeenCalledWith("/purchase-orders/po-1");
  });

  it("ignores the editor flag on an order that is no longer a draft", () => {
    searchParams = new URLSearchParams("edit=1");
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.queryByText("edit modal")).toBeNull();
  });

  // S20: one primary action per state, the one that moves the order forward.
  // Every action stays where it was; only its weight changes.
  const SENT = "2026-04-19T11:00:00.000Z";
  it.each([
    ["a draft", { status: "DRAFT", confirmedAt: null }, "Confirmar y enviar",
      ["Editar", "Confirmar y enviar", "Repetir pedido", "Cancelar OC"]],
    ["a confirmed order not sent yet", { status: "PENDING", sentAt: null }, "Enviar al proveedor",
      ["Enviar al proveedor", "Recibir productos", "Repetir pedido", "Cancelar OC"]],
    ["a sent order", { status: "PENDING", sentAt: SENT }, "Recibir productos",
      ["Recibir productos", "Descargar PDF", "Repetir pedido", "Cancelar OC"]],
    ["a partial receipt not sent", { status: "PARTIAL_RECEIVED", sentAt: null }, "Recibir pendientes",
      ["Enviar al proveedor", "Recibir pendientes", "Repetir pedido"]],
    ["a partial receipt already sent", { status: "PARTIAL_RECEIVED", sentAt: SENT }, "Recibir pendientes",
      ["Recibir pendientes", "Descargar PDF", "Repetir pedido"]],
    ["a received order never sent", { status: "RECEIVED", sentAt: null }, "Repetir pedido",
      ["Enviar al proveedor", "Repetir pedido"]],
    ["a received order", { status: "RECEIVED", sentAt: SENT }, "Repetir pedido",
      ["Descargar PDF", "Repetir pedido"]],
    ["a cancelled order", { status: "CANCELLED" }, "Repetir pedido",
      ["Descargar PDF", "Repetir pedido"]],
  ] as const)("has a single primary action on %s", (_name, overrides, primary, actions) => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(overrides),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(actions);
    expect(
      buttons.filter((button) => button.dataset.variant === "primary").map((button) => button.textContent?.trim()),
    ).toEqual([primary]);
    for (const button of buttons.filter((b) => b.dataset.variant !== "primary")) {
      expect(button.dataset.variant).toBe("outline");
    }
  });

  it("lists every fact in one divided definition list, two columns when wide", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder({
        status: "CANCELLED",
        expectedDeliveryDate: "2026-04-25T00:00:00.000Z",
        sentAt: SENT,
        receivedAt: "2026-04-21T15:00:00.000Z",
        cancelledAt: "2026-04-22T15:00:00.000Z",
        cancelReason: "Proveedor sin stock",
      }),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const facts = screen.getByTestId("po-facts");
    expect(facts.tagName).toBe("DL");
    expect(Array.from(facts.querySelectorAll("dt"), (term) => term.textContent)).toEqual([
      "Proveedor",
      "Fecha de creación",
      "Creado por",
      "Confirmada",
      "Entrega esperada",
      "Enviada al proveedor",
      "Recibida",
      "Cancelada",
    ]);
    expect(within(facts).getByText("Proveedor Andino")).toBeTruthy();
    expect(within(facts).getByText("NIT · 900123456")).toBeTruthy();
    expect(within(facts).getByText("Admin")).toBeTruthy();
    expect(within(facts).getByText("Proveedor sin stock")).toBeTruthy();
    expect(facts.querySelectorAll("dd")).toHaveLength(8);
    for (const row of Array.from(facts.children)) {
      expect(row).toHaveClass("border-t");
      expect(row.className).not.toMatch(/rounded|bg-/);
    }
    expect(facts).toHaveClass("grid-cols-1", "@2xl:grid-cols-2");
    expect(facts.parentElement).toHaveClass("@container");
  });

  it("offers a retry when the order request fails", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    axiosIsAxiosErrorMock.mockReturnValue(true);
    usePurchaseOrderMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: { response: { status: 500 } },
      refetch,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByText("No se pudo cargar la orden de compra.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Ir a órdenes/i })).toBeTruthy();
  });

  it("words the missing permission with tú", () => {
    axiosIsAxiosErrorMock.mockReturnValue(true);
    usePurchaseOrderMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: { response: { status: 403 } },
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByText("No tienes permisos para ver esta orden de compra.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  // S12.1 and S12.6: a long name wraps instead of pushing the table sideways,
  // and the figure columns are numeric cells.
  it("wraps product names and marks the figure columns as numeric", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const table = within(screen.getByRole("table"));
    expect(table.getByText("Producto Uno")).not.toHaveClass("truncate");
    for (const name of ["Recibido / Ordenado", "Costo unit.", "IVA", "Subtotal"]) {
      expect(table.getByRole("columnheader", { name })).toHaveClass("text-right", "tabular-nums");
    }
  });

  it("shows a clean unavailable state on 404 errors", () => {
    const notFoundError = { response: { status: 404 } };
    axiosIsAxiosErrorMock.mockReturnValue(true);
    usePurchaseOrderMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: notFoundError,
    });

    render(<PurchaseOrderDetailPage />);

    expect(screen.getByText("No se pudo abrir la orden")).toBeTruthy();
    expect(
      screen.getByText("La orden de compra no existe o fue eliminada."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Ir a órdenes/i })).toBeTruthy();
    // A deleted order stays deleted: there is nothing to retry.
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  // S1.2: below lg the fixed top bar carries the back chevron, so the in-content
  // copy is hidden there and kept for the desktop rail layout.
  it("leaves the in-content back link to the mobile top bar", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const back = screen.getByRole("link", { name: "Volver" });
    expect(back).toHaveClass("hidden");
    expect(back).toHaveClass("lg:inline-flex");
  });

  it("shows the items table only from the @2xl container breakpoint", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const tableWrapper = screen.getByRole("table").closest(".overflow-x-auto");
    expect(tableWrapper).not.toBeNull();
    expect(tableWrapper!.className).toContain("hidden");
    expect(tableWrapper!.className).toContain("@2xl:block");
    expect(tableWrapper!.className).not.toContain("lg:");
  });

  it("renders a stacked list for narrow containers with the same figures", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const list = screen.getByTestId("po-item-list");
    expect(list.className).toContain("@2xl:hidden");

    const row = within(list).getByTestId("po-item-row");
    expect(within(row).getByText("Producto Uno")).toBeTruthy();
    expect(within(row).getByText("SKU-1")).toBeTruthy();
    expect(within(row).getByText("2 / 5")).toBeTruthy();
    expect(within(row).getByText("19%")).toBeTruthy();
    expect(within(row).getByText(/595/)).toBeTruthy();
    expect(within(row).getByText("Recibido / Ordenado")).toBeTruthy();
    expect(within(row).getByText("Costo unit.")).toBeTruthy();
  });

  it("puts the cost summary beside the items only from the @4xl container breakpoint", () => {
    usePurchaseOrderMock.mockReturnValue({
      data: makeOrder(),
      isLoading: false,
      error: null,
    });

    render(<PurchaseOrderDetailPage />);

    const aside = screen.getByText("Resumen de costos").closest("aside");
    const grid = aside!.parentElement!;
    // A container query never matches its own element: @container lives on the parent.
    expect(grid.parentElement!.className).toContain("@container");
    expect(grid.className).not.toContain("@container");
    expect(grid.className).toContain("@4xl:grid-cols-3");
    expect(grid.className).not.toContain("lg:grid-cols-3");
    expect(grid.firstElementChild!.className).toContain("@4xl:col-span-2");
    expect(grid.firstElementChild!.className).not.toContain("lg:col-span-2");
  });
});
