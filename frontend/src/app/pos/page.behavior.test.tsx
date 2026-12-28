import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { Product, Sale } from "@/types";
import { formatCurrency } from "@/lib/utils";
import { HAPTIC_PATTERNS } from "@/lib/haptics";
import { applyOrganizationScope, readOrganizationScope, subscribeOrganizationScope } from "@/lib/organizationScope";
import { useAuth } from "@/contexts/AuthContext";
import { hasSessionChanged, markSessionChanged, resetSessionChanged } from "@/lib/session";

type UseProductsParams = {
  page?: number;
  limit?: number;
  search?: string;
  categoryId?: string;
  type?: "PRODUCT" | "SERVICE";
  ids?: string[];
  available?: boolean;
  locationId?: string;
};

const useProductsMock = vi.fn();
const quickSearchHookMock = vi.fn();
const quickSearchMutateMock = vi.fn();
const createSaleMutateMock = vi.fn();
const createSaleHookCalls: unknown[][] = [];
/** The register named in the checkout options of the latest hook call. */
const lastCheckoutCashRegisterId = () =>
  (
    createSaleHookCalls.at(-1)?.[1] as
      | { checkoutCashRegisterId?: string }
      | undefined
  )?.checkoutCashRegisterId;
const createPosLoanMutateMock = vi.fn();
const resumeSaleMock = vi.fn();
const pauseSaleMock = vi.fn();
const deletePausedSaleMock = vi.fn();
const apiGetMock = vi.fn();
const pausedSalesState = vi.hoisted(() => ({ list: [] as unknown[], real: false }));

vi.mock("next/image", () => ({
  default: (props: { alt?: string }) => (
    <span role="img" aria-label={props.alt ?? "image"} />
  ),
}));

vi.mock("@/components/layout/DashboardLayout", () => ({
  // Model the real layout's loading gate: POSPage stays mounted and runs its
  // effects, but its grid DOM mounts only after the shared auth signal clears.
  // Navigation, sidebar and authorization are outside this geometry regression.
  DashboardLayout: function DeferredDashboardLayout({ children }: { children: ReactNode }) {
    const { loading } = useAuth();
    return loading ? null : <>{children}</>;
  },
}));

vi.mock("@/components/products/ProductCard", () => ({
  ProductCard: ({ product, onClick, onToggleFavorite }: { product: Product; onClick: () => void; onToggleFavorite?: () => void }) => (
    <div>
      <button type="button" onClick={onClick}>{product.name}</button>
      <button type="button" aria-label={`Favorito ${product.id}`} onClick={onToggleFavorite}>★</button>
    </div>
  ),
}));

vi.mock("@/components/pos/PaymentMethodCards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/pos/PaymentMethodCards")>()),
  PaymentMethodCards: ({
    selectedMethod,
    onMethodChange,
  }: {
    selectedMethod: "CASH" | "CARD" | "TRANSFER";
    onMethodChange: (method: "CASH" | "CARD" | "TRANSFER") => void;
  }) => (
    <div>
      <button type="button" aria-pressed={selectedMethod === "CASH"} onClick={() => onMethodChange("CASH")}>
        Efectivo
      </button>
      <button type="button" aria-pressed={selectedMethod === "CARD"} onClick={() => onMethodChange("CARD")}>
        Tarjeta
      </button>
      <button type="button" aria-pressed={selectedMethod === "TRANSFER"} onClick={() => onMethodChange("TRANSFER")}>
        Transferencia
      </button>
    </div>
  ),
}));

vi.mock("@/components/pos/PaymentConfirmationModal", () => ({
  PaymentConfirmationModal: ({
    isOpen,
    onClose,
    onConfirm,
    subtotal,
    discountTotal,
    taxAmount,
    total,
    customerName,
    onPaymentMethodChange,
  }: {
    subtotal: number;
    discountTotal: number;
    taxAmount: number;
    customerName?: string;
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => Promise<void>;
    total: number;
    onPaymentMethodChange: (
      methods: { type: "CASH" | "CARD" | "TRANSFER"; amount: number }[],
    ) => void;
  }) =>
    isOpen ? (
      <div>
        <output data-testid="payment-figures">
          {JSON.stringify({ subtotal, discountTotal, taxAmount, total })}
        </output>
        <output data-testid="payment-customer">{customerName}</output>
        <button type="button" onClick={() => void onConfirm()}>
          Confirmar pago
        </button>
        {/* The real dialog dismisses through its close control, the backdrop and
            Escape; every path funnels into `onClose`. */}
        <button type="button" onClick={onClose}>
          Cerrar pago
        </button>
        {/* The real modal edits the split; this stand-in reports an overpaid
            split so the page's own guard can be observed (S3). */}
        <button
          type="button"
          onClick={() =>
            onPaymentMethodChange([
              { type: "CASH", amount: total },
              { type: "TRANSFER", amount: 100000 },
            ])
          }
        >
          Pago mixto con sobrante
        </button>
        <button
          type="button"
          onClick={() =>
            onPaymentMethodChange([
              { type: "CASH", amount: total },
              { type: "TRANSFER", amount: total / 2 },
            ])
          }
        >
          Efectivo completo y transferencia parcial
        </button>
        <button
          type="button"
          onClick={() =>
            onPaymentMethodChange([{ type: "CASH", amount: 1000 }])
          }
        >
          Entregar efectivo
        </button>
        <button
          type="button"
          onClick={() =>
            onPaymentMethodChange([{ type: "CARD", amount: total + 100000 }])
          }
        >
          Pago solo con tarjeta de más
        </button>
      </div>
    ) : null,
}));

// S1 code splitting: heavy modals load through next/dynamic. The mock keeps a
// deterministic fallback window (one macrotask) so tests can observe the
// DynamicFallback skeleton before the chunk resolves; __resetDynamicChunks
// keeps tests independent of each other's cached chunks.
vi.mock("next/dynamic", () => {
  type ChunkState = { resolved: ComponentType<Record<string, unknown>> | null };
  const chunks: ChunkState[] = [];

  return {
    default: (
      loader: () => Promise<{ default: ComponentType<Record<string, unknown>> }>,
      options?: { loading?: () => ReactNode },
    ) => {
      const state: ChunkState = { resolved: null };
      chunks.push(state);

      function DynamicChunk(props: Record<string, unknown>) {
        const [, setLoaded] = useState(false);

        useEffect(() => {
          // 50ms window: outlives userEvent's internal setTimeout(0) waits so
          // the fallback is observable synchronously after the click, while
          // findByRole still resolves the chunk quickly.
          const timer = setTimeout(
            () => {
              void loader().then((mod) => {
                state.resolved = mod.default;
                setLoaded(true);
              });
            },
            50,
          );
          return () => clearTimeout(timer);
        }, []);

        if (state.resolved) {
          const Loaded = state.resolved;
          return <Loaded {...props} />;
        }

        return <>{options?.loading ? options.loading() : null}</>;
      }

      return DynamicChunk;
    },
    __resetDynamicChunks: () => {
      for (const chunk of chunks) chunk.resolved = null;
    },
  };
});

// The scanner field can reach the DOM after the page effect that asks for its
// focus has already run; one test delays the mount on purpose to reproduce that
// race. The default is an immediate mount, as on a rendered POS.
const inputMountState = vi.hoisted(() => ({ delayMs: 0 }));

vi.mock("@/components/ui/Input", () => {
  const MockInput = forwardRef<
    HTMLInputElement,
    {
      value?: string;
      onChange?: (e: ChangeEvent<HTMLInputElement>) => void;
      onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
      placeholder?: string;
      disabled?: boolean;
      label?: string;
    }
  >(function MockInput({ value, onChange, onKeyDown, placeholder, disabled, label }, ref) {
    const [mounted, setMounted] = useState(inputMountState.delayMs === 0);

    useEffect(() => {
      if (mounted || inputMountState.delayMs === 0) return;
      const timer = setTimeout(() => setMounted(true), inputMountState.delayMs);
      return () => clearTimeout(timer);
    }, [mounted]);

    if (!mounted) return null;

    // Mirrors the real `Input`: an inline ref callback, so React detaches and
    // re-attaches the node on every render of this field.
    return (
      <input
        ref={(node) => {
          if (typeof ref === "function") ref(node);
          else if (ref) (ref as { current: HTMLInputElement | null }).current = node;
        }}
        value={value}
        onChange={onChange}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={label}
      />
    );
  });

  return { Input: MockInput };
});

vi.mock("@/components/ui/Button", () => ({
  Button: ({ children, onClick, disabled, type, className, "aria-pressed": pressed }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type={type ?? "button"} onClick={onClick} disabled={disabled} aria-pressed={pressed} className={className}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/Badge", () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/ui/Modal", () => ({
  Modal: ({
    isOpen,
    title,
    children,
    footer,
  }: {
    isOpen: boolean;
    title?: string;
    children: ReactNode;
    footer?: ReactNode;
  }) =>
    isOpen ? (
      <section aria-label={title}>
        {children}
        {footer}
      </section>
    ) : null,
}));

// ConfirmDialog is the shared warning dialog. The mock mirrors its documented
// contract — isOpen gate, title, message, confirmText/cancelText, onClose wired
// to both the cancel button and the backdrop, and the same close-after-confirm
// semantics (await onConfirm, then onClose) — so POS tests can drive the
// confirmation and observe exactly which words reach the cashier.
vi.mock("@/components/ui/ConfirmDialog", () => ({
  ConfirmDialog: ({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    confirmText = "Confirmar",
    cancelText = "Cancelar",
  }: {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void | Promise<void>;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        <p data-testid="confirm-message">{message}</p>
        <div data-testid="confirm-backdrop" onClick={onClose} />
        <button type="button" onClick={onClose}>
          {cancelText}
        </button>
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(onConfirm()).then(onClose);
          }}
        >
          {confirmText}
        </button>
      </div>
    ) : null,
}));

vi.mock("@/hooks/useProducts", () => ({
  useProducts: (params?: UseProductsParams) => useProductsMock(params),
  useQuickSearchProduct: (options?: { locationId?: string }) => {
    quickSearchHookMock(options);
    return {
      mutateAsync: quickSearchMutateMock,
      isPending: false,
    };
  },
}));

const categoriesState = vi.hoisted(() => ({ failed: false, refetch: vi.fn() }));
vi.mock("@/hooks/useCategories", () => ({
  useCategories: () =>
    categoriesState.failed
      ? { data: undefined, isError: true, refetch: categoriesState.refetch }
      : {
          data: {
            data: [
              { id: "cat-1", name: "Mecánica", active: true },
              { id: "cat-2", name: "Accesorios", active: true },
            ],
          },
        },
}));

/** Replaced by the picker tests; `undefined` keeps the one default customer. */
const customersState = vi.hoisted(() => ({
  answer: undefined as ((params?: { search?: string }) => unknown) | undefined,
  requested: vi.fn(),
}));
vi.mock("@/hooks/useCustomers", () => ({
  useCustomers: (params?: { search?: string }) => {
    customersState.requested(params);
    if (customersState.answer) return customersState.answer(params);
    return {
      data: {
        data: [
          {
            id: "customer-1",
            name: "Ana Perez",
            documentType: "CC",
            documentNumber: "123",
            email: null,
            phone: null,
            address: null,
            segment: "OCCASIONAL",
            active: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    };
  },
}));

vi.mock("@/hooks/useSales", () => ({
  useCreateSale: (...args: unknown[]) => {
    createSaleHookCalls.push(args);
    return {
      mutateAsync: createSaleMutateMock,
      isPending: false,
    };
  },
}));

// The real hook exposes the mutation's pending state through React state, so the
// mock must do the same: a frozen `isPending: false` hides the in-flight guards.
vi.mock("@/hooks/useLoans", async () => {
  const { useState } = await import("react");
  return {
    useCreatePosLoan: () => {
      const [pending, setPending] = useState(false);
      return {
        isPending: pending,
        mutateAsync: async (payload: unknown) => {
          setPending(true);
          try {
            return await createPosLoanMutateMock(payload);
          } finally {
            setPending(false);
          }
        },
      };
    },
  };
});

vi.mock("@/hooks/usePausedSales", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/usePausedSales")>();
  const mockPausedSales = () => ({
    pausedSales: pausedSalesState.list,
    pauseSale: pauseSaleMock,
    getPausedSale: resumeSaleMock,
    deletePausedSale: deletePausedSaleMock,
  });
  return {
    usePausedSales: (scope: string) =>
      (pausedSalesState.real ? actual.usePausedSales : mockPausedSales)(scope),
  };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    api: { get: (...args: unknown[]) => apiGetMock(...args) },
    getApiErrorDetails: actual.getApiErrorDetails,
    SESSION_CHANGED_CODE: actual.SESSION_CHANGED_CODE,
    getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
  };
});

vi.mock("@/hooks/useReceipt", () => ({
  downloadReceiptPdf: vi.fn(),
  openReceiptPdf: vi.fn(),
}));

vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    data: {
      organization: { name: "Mi Tienda", logoUrl: "https://res.cloudinary.com/demo/image/upload/logos/store.png" },
      invoicing: { printHeader: null, printFooter: null },
      receipt: { prefix: "REC" },
      locale: { currency: "COP", locale: "es-CO", timezone: "America/Bogota" },
      custom: {},
    },
  }),
}));

const toastState = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => toastState,
}));

// The POS reads the acting role to decide whether to offer the price-override
// control. Default to CASHIER; permission tests select other roles explicitly.
const authState = vi.hoisted(() => ({ role: "CASHIER" as string, loading: false, id: "user-a", organizationId: "org-a", isSuperAdmin: false }));
const siteState = vi.hoisted(() => ({
  data: {
    locations: [
      {
        id: "site-a",
        name: "Sede principal",
        isDefault: true,
        cashRegisters: [],
      },
    ] as Array<{
      id: string;
      name: string;
      isDefault: boolean;
      cashRegisters?: Array<{ id: string; name: string; isDefault: boolean }>;
    }>,
    checkoutLocationId: "site-a" as string | null,
  },
  isFetchedAfterMount: true,
  isError: false,
  refetch: vi.fn(),
  requested: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: authState.role ? {
      id: authState.id,
      organizationId: authState.organizationId,
      role: authState.role,
      isSuperAdmin: authState.isSuperAdmin,
    } : null,
    loading: authState.loading,
  }),
}));
vi.mock("@/hooks/usePosSiteContext", () => ({
  usePosOrganizationScope: (isSuperAdmin: boolean) =>
    useSyncExternalStore(subscribeOrganizationScope, isSuperAdmin ? readOrganizationScope : () => null),
  usePosSiteContext: (userId: string, organizationId: string) => {
    siteState.requested(userId, organizationId);
    return {
      ...siteState,
      refetch: async () => (await siteState.refetch()) ?? { data: siteState.data, isError: false },
    };
  },
}));

import POSPage from "./page";
import { downloadReceiptPdf, openReceiptPdf } from "@/hooks/useReceipt";
import * as nextDynamic from "next/dynamic";

const resetDynamicChunks = () =>
  (nextDynamic as unknown as { __resetDynamicChunks?: () => void })
    .__resetDynamicChunks?.();

const productFixtures = new Map<string, Product>();

function makeProduct(
  id: string,
  name: string,
  overrides: Partial<Product> = {},
): Product {
  const product: Product = {
    id,
    name,
    sku: `sku-${id}`,
    barcode: null,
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
  productFixtures.set(id, product);
  return product;
}

function makeSale(): Sale {
  return {
    id: "sale-1",
    saleNumber: 101,
    customerId: null,
    subtotal: 1000,
    taxAmount: 0,
    discountAmount: 0,
    total: 1000,
    amountPaid: 1000,
    change: 0,
    status: "COMPLETED",
    userId: "user-1",
    items: [],
    payments: [{ id: "pay-1", saleId: "sale-1", method: "CARD", amount: 1000, createdAt: "2026-01-01T00:00:00.000Z" }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** One row of `GET /products/:id/stock-by-site`, the resume's per-site balance. */
function siteStockRow(locationId: string, availableStock: number) {
  return {
    locationId,
    name: `Sede ${locationId}`,
    type: "STORE",
    isDefault: locationId === "site-a",
    stock: availableStock,
    reservedStock: 0,
    availableStock,
  };
}

/**
 * The resume reads the detail payload for pricing and the active site's balance
 * for availability. Route both, so a fixture that only cares about prices does
 * not have to answer the site read.
 */
function mockResumeReads(
  product: Product,
  availableStock = product.availableStock ?? product.stock,
) {
  apiGetMock.mockImplementation((url: unknown) =>
    Promise.resolve(
      url === "/products"
        ? { data: { data: [product] } }
        : typeof url === "string" && url.endsWith("/stock-by-site")
          ? { data: [siteStockRow("site-a", availableStock)] }
          : { data: product },
    ),
  );
}

/**
 * Keys arrive at a reader's pace. The POS tells a scan from typing by the time
 * between keys, and on a busy machine the real clock cuts a typed code in two.
 */
beforeEach(() => {
  let clock = 0;
  const times = new WeakMap<Event, number>();
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(function (this: Event) {
    if (!times.has(this)) times.set(this, (clock += 5));
    return times.get(this)!;
  });
});

/** Route registered catalog products and resume balances; unexpected GETs fail. */
beforeEach(() => {
  productFixtures.clear();
  apiGetMock.mockImplementation((url: unknown, params?: { ids: string; limit: number }) => {
    if (url === "/products" && params) {
      const products = params.ids.split(",").flatMap((id) => {
        const product = productFixtures.get(id);
        return product ? [product] : [];
      });
      return Promise.resolve({ data: { data: products.slice(0, params.limit) } });
    }
    if (typeof url === "string" && url.startsWith("/products/")) {
      if (url.endsWith("/stock-by-site")) {
        return Promise.resolve({ data: [siteStockRow("site-a", 10)] });
      }
      const product = productFixtures.get(url.slice("/products/".length));
      if (product) return Promise.resolve({ data: product });
    }
    return Promise.reject(new Error(`Unexpected GET ${String(url)}`));
  });
});

describe("POS site scope", () => {
  beforeEach(() => {
    createSaleMutateMock.mockClear();
    createPosLoanMutateMock.mockClear();
    pauseSaleMock.mockClear();
    siteState.requested.mockClear();
    siteState.refetch.mockReset();
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Scoped product")], meta: { total: 1, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
  });
  afterEach(() => {
    cleanup();
    authState.id = "user-a";
    authState.organizationId = "org-a";
    authState.isSuperAdmin = false;
    siteState.isFetchedAfterMount = true;
    siteState.isError = false;
    siteState.data = { locations: [{ id: "site-a", name: "Sede principal", isDefault: true, cashRegisters: [] }], checkoutLocationId: "site-a" };
    localStorage.removeItem("selectedOrganizationId");
  });

  it("does not expose checkout when the user has no permitted site", () => {
    siteState.data = { locations: [], checkoutLocationId: null };
    render(<POSPage />);
    expect(screen.getByText("No tienes sedes asignadas")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Scoped product" })).toBeNull();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it("asks the cashier to choose among the listed stores when none is nominated", async () => {
    siteState.data = {
      locations: [...siteState.data.locations, { id: "site-b", name: "Sede B", isDefault: false }],
      checkoutLocationId: null,
    };
    render(<POSPage />);
    expect(
      screen.getByRole("heading", { name: "¿Dónde vas a vender hoy?" }),
    ).toBeTruthy();
    expect(
      screen.getByText("El cobro, el catálogo y el stock son los de la sede que elijas."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Scoped product" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sede B" }));
    expect(screen.getByRole("button", { name: "Scoped product" })).toBeTruthy();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it.each(["id", "organizationId"] as const)("does not carry a cart across a change of %s", async (dimension) => {
    const { rerender } = render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    expect(screen.getByText("1 en carrito")).toBeTruthy();
    authState[dimension] = "different-scope";
    rerender(<POSPage />);
    expect(screen.queryByText("1 en carrito")).toBeNull();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it("requires a SuperAdmin to finish, pause or empty the active cart before switching organization", async () => {
    const client = new QueryClient();
    authState.isSuperAdmin = true;
    applyOrganizationScope(client, "org-a");
    const view = render(<POSPage />);
    try {
      await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
      expect(screen.getByText("1 en carrito")).toBeTruthy();
      act(() => applyOrganizationScope(client, "org-b"));
      expect(siteState.requested).toHaveBeenLastCalledWith("user-a", "org-a");
      expect(screen.getByText("1 en carrito")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Pausar" }));
      act(() => applyOrganizationScope(client, "org-b"));
      expect(siteState.requested).toHaveBeenLastCalledWith("user-a", "org-b");
      expect(screen.queryByText("1 en carrito")).toBeNull();
      expect(createSaleMutateMock).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      applyOrganizationScope(client, null);
      client.clear();
    }
  });

  it("holds the organization scope while an ordinary cashier has an active cart", async () => {
    const client = new QueryClient();
    applyOrganizationScope(client, "org-a");
    const view = render(<POSPage />);
    try {
      await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
      expect(applyOrganizationScope(client, "org-b")).toBe(false);
      expect(readOrganizationScope()).toBe("org-a");
      expect(screen.getByText("1 en carrito")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Pausar" }));
      expect(applyOrganizationScope(client, "org-b")).toBe(true);
    } finally {
      view.unmount();
      applyOrganizationScope(client, null);
      client.clear();
    }
  });

  it("opens the nominated store and lets an empty till change store", async () => {
    siteState.data = {
      locations: [{ id: "site-b", name: "Sede B", isDefault: false }, ...siteState.data.locations],
      checkoutLocationId: "site-b",
    };
    render(<POSPage />);
    expect(screen.getByText("Sede B")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scoped product" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    expect(screen.getByRole("button", { name: /Cambiar sede/ })).toBeDisabled();
    expect(
      screen.getByText("Pausa o termina la venta para cambiar de sede"),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Pausar" }));
    await userEvent.click(screen.getByRole("button", { name: /Cambiar sede/ }));
    expect(
      screen.getByRole("heading", { name: "Cambiar de sede" }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Sede principal" }));
    expect(screen.getByText("Sede principal")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scoped product" })).toBeTruthy();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
  });

  it("preserves the same site's cart through an eligibility error and retry", async () => {
    const view = render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    expect(screen.getByText("1 en carrito")).toBeTruthy();
    siteState.isError = true;
    view.rerender(<POSPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("No pudimos verificar tus sedes");
    expect(screen.queryByRole("button", { name: /finalizar venta|confirmar pago|financiar/i })).toBeNull();
    siteState.isError = false;
    view.rerender(<POSPage />);
    expect(screen.getByText("1 en carrito")).toBeTruthy();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
  });

  it("opens the only listed store without a server nomination", () => {
    siteState.data = { ...siteState.data, checkoutLocationId: null };
    render(<POSPage />);
    expect(screen.getByRole("button", { name: "Scoped product" })).toBeTruthy();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
  });

  it("charges at the site's only register without offering a choice (S13)", () => {
    createSaleHookCalls.length = 0;
    siteState.data = {
      locations: [
        {
          id: "site-a",
          name: "Sede principal",
          isDefault: true,
          cashRegisters: [
            { id: "cr-1", name: "Caja única", isDefault: true },
          ],
        },
      ],
      checkoutLocationId: "site-a",
    };
    render(<POSPage />);

    expect(screen.getByText("Caja única")).toBeTruthy();
    expect(createSaleHookCalls.at(-1)).toEqual([
      { userId: "user-a", organizationId: "org-a" },
      { checkoutLocationId: "site-a", checkoutCashRegisterId: "cr-1" },
    ]);
  });

  it("remembers the register chosen per user and site (S13)", async () => {
    createSaleHookCalls.length = 0;
    localStorage.removeItem("pos_cash_register:user-a:site-a");
    siteState.data = {
      locations: [
        {
          id: "site-a",
          name: "Sede principal",
          isDefault: true,
          cashRegisters: [
            { id: "cr-1", name: "Caja uno", isDefault: true },
            { id: "cr-2", name: "Caja dos", isDefault: false },
          ],
        },
      ],
      checkoutLocationId: "site-a",
    };
    render(<POSPage />);

    // The site's default register is the starting pick.
    expect(lastCheckoutCashRegisterId()).toBe("cr-1");

    await userEvent.click(screen.getByRole("button", { name: "Caja uno" }));
    await userEvent.click(
      await screen.findByRole("option", { name: "Caja dos" }),
    );

    await waitFor(() => expect(lastCheckoutCashRegisterId()).toBe("cr-2"));
    expect(localStorage.getItem("pos_cash_register:user-a:site-a")).toBe(
      "cr-2",
    );
    localStorage.removeItem("pos_cash_register:user-a:site-a");
  });

  it("starts from the remembered register instead of the site default (S13)", () => {
    createSaleHookCalls.length = 0;
    localStorage.setItem("pos_cash_register:user-a:site-a", "cr-2");
    siteState.data = {
      locations: [
        {
          id: "site-a",
          name: "Sede principal",
          isDefault: true,
          cashRegisters: [
            { id: "cr-1", name: "Caja uno", isDefault: true },
            { id: "cr-2", name: "Caja dos", isDefault: false },
          ],
        },
      ],
      checkoutLocationId: "site-a",
    };
    render(<POSPage />);

    expect(lastCheckoutCashRegisterId()).toBe("cr-2");
    localStorage.removeItem("pos_cash_register:user-a:site-a");
  });

  it("reads the remembered register of the current key when the site or user changes (S16)", () => {
    createSaleHookCalls.length = 0;
    localStorage.setItem("pos_cash_register:user-a:site-a", "cr-a2");
    localStorage.setItem("pos_cash_register:user-a:site-b", "cr-b2");
    localStorage.setItem("pos_cash_register:user-b:site-b", "cr-b1");
    siteState.data = {
      locations: [
        {
          id: "site-a",
          name: "Sede principal",
          isDefault: true,
          cashRegisters: [
            { id: "cr-a1", name: "Caja A uno", isDefault: true },
            { id: "cr-a2", name: "Caja A dos", isDefault: false },
          ],
        },
        {
          id: "site-b",
          name: "Sede B",
          isDefault: false,
          cashRegisters: [
            { id: "cr-b1", name: "Caja B uno", isDefault: true },
            { id: "cr-b2", name: "Caja B dos", isDefault: false },
          ],
        },
      ],
      checkoutLocationId: "site-a",
    };
    try {
      const { rerender } = render(<POSPage />);
      expect(lastCheckoutCashRegisterId()).toBe("cr-a2");

      siteState.data = { ...siteState.data, checkoutLocationId: "site-b" };
      rerender(<POSPage />);
      expect(lastCheckoutCashRegisterId()).toBe("cr-b2");

      authState.id = "user-b";
      rerender(<POSPage />);
      expect(lastCheckoutCashRegisterId()).toBe("cr-b1");
    } finally {
      localStorage.removeItem("pos_cash_register:user-a:site-a");
      localStorage.removeItem("pos_cash_register:user-a:site-b");
      localStorage.removeItem("pos_cash_register:user-b:site-b");
    }
  });

  it("does not charge after a cashier's site is revoked before confirmation", async () => {
    siteState.refetch.mockResolvedValueOnce({
      data: { locations: [], checkoutLocationId: null },
      isError: false,
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: /confirmar pago/i }));
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(siteState.refetch).toHaveBeenCalled();
  });

  it("keeps A's paused draft when a scope switch interrupts resume repricing", async () => {
    const client = new QueryClient();
    const key = (org: string) => `pos_paused_sales:${JSON.stringify(["user-a", org, "site-a"])}`;
    const product = makeProduct("pending-resume", "Pending resume");
    const draft = {
      id: "draft-a", customerId: "", discountAmount: 0,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [{ productId: product.id, product, quantity: 1, unitPrice: 1000,
        originalUnitPrice: 1000, discountAmount: 0, availableStock: 10 }],
    };
    let resolveProduct!: (value: { data: Product }) => void;
    const response = new Promise<{ data: Product }>((resolve) => { resolveProduct = resolve; });
    apiGetMock.mockImplementationOnce(() => response);
    authState.isSuperAdmin = true;
    pausedSalesState.real = true;
    localStorage.setItem(key("org-a"), JSON.stringify([draft]));
    applyOrganizationScope(client, "org-a");
    const view = render(<POSPage />);
    try {
      await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
      await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
      expect(apiGetMock).toHaveBeenCalledWith("/products/pending-resume");
      act(() => applyOrganizationScope(client, "org-b"));
      expect(siteState.requested).toHaveBeenLastCalledWith("user-a", "org-b");
      await act(async () => resolveProduct({ data: product }));
      expect(screen.queryByText("1 en carrito")).toBeNull();
      expect(localStorage.getItem(key("org-b"))).toBe("[]");
      expect(localStorage.getItem(key("org-a"))).toBe(JSON.stringify([draft]));
      act(() => applyOrganizationScope(client, "org-a"));
      expect(screen.getByRole("button", { name: "Reanudar (1)" })).toBeTruthy();
    } finally {
      view.unmount();
      pausedSalesState.real = false;
      localStorage.removeItem(key("org-a"));
      localStorage.removeItem(key("org-b"));
      applyOrganizationScope(client, null);
      client.clear();
    }
  });

  it("does not reset the scoped queries or drop the cart when the active organization is selected again", async () => {
    // The shared cookie can move the session while a stale picker still shows no
    // organization. Selecting the one the session already has is not a change.
    const client = new QueryClient();
    const scopedKey = ["products", { page: 1, limit: 1 }];
    authState.isSuperAdmin = true;
    applyOrganizationScope(client, "org-a");
    client.setQueryData(scopedKey, { data: [{ id: "product-from-org-a" }] });
    const view = render(<POSPage />);
    try {
      await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
      expect(screen.getByText("1 en carrito")).toBeTruthy();

      let applied = false;
      act(() => {
        applied = applyOrganizationScope(client, "org-a");
      });

      expect(applied).toBe(true);
      expect(readOrganizationScope()).toBe("org-a");
      // A reset would unmount the verified workspace: rows and cart must stay.
      expect(client.getQueryData(scopedKey)).toEqual({
        data: [{ id: "product-from-org-a" }],
      });
      expect(screen.getByText("1 en carrito")).toBeTruthy();
    } finally {
      view.unmount();
      applyOrganizationScope(client, null);
      client.clear();
    }
  });

  it("refuses dismissal and pausing while the site preflight is still running", async () => {
    let releasePreflight!: (value: { data: unknown; isError: boolean }) => void;
    siteState.refetch.mockReturnValueOnce(
      new Promise((resolve) => {
        releasePreflight = resolve;
      }),
    );
    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await screen.findByRole(
      "button",
      { name: /confirmar pago/i },
      { timeout: 3000 },
    );

    // An idle dialog still dismisses exactly as before…
    await userEvent.click(screen.getByRole("button", { name: "Cerrar pago" }));
    expect(screen.queryByRole("button", { name: /confirmar pago/i })).toBeNull();

    // …so the cashier can reopen it and confirm.
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    // Submission waits for the preflight: nothing has left the page yet.
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(siteState.refetch).toHaveBeenCalledTimes(1);

    // Closing the dialog cannot abandon a request that is already on its way…
    await userEvent.click(screen.getByRole("button", { name: "Cerrar pago" }));
    expect(screen.getByRole("button", { name: /confirmar pago/i })).toBeTruthy();

    // …and pausing cannot copy the same cart into a resumable draft.
    await userEvent.click(screen.getByRole("button", { name: "Pausar" }));
    expect(pauseSaleMock).not.toHaveBeenCalled();
    expect(screen.getByText("1 en carrito")).toBeTruthy();

    await act(async () =>
      releasePreflight({ data: siteState.data, isError: false }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalledTimes(1);
    });
    // One sale and no draft: the cart was consumed exactly once.
    expect(pauseSaleMock).not.toHaveBeenCalled();
  });

  it("takes the cart lock in the same tick as the confirmation", async () => {
    let releasePreflight!: (value: { data: unknown; isError: boolean }) => void;
    siteState.refetch.mockReturnValueOnce(
      new Promise((resolve) => {
        releasePreflight = resolve;
      }),
    );
    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Scoped product" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    const confirm = await screen.findByRole(
      "button",
      { name: /confirmar pago/i },
      { timeout: 3000 },
    );
    const pause = screen.getByRole("button", { name: "Pausar" });

    // Both taps land before React re-renders, so only the synchronous lock the
    // checkout took on entry can refuse the pause.
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(pause);
    });

    expect(pauseSaleMock).not.toHaveBeenCalled();
    expect(screen.getByText("1 en carrito")).toBeTruthy();

    await act(async () =>
      releasePreflight({ data: siteState.data, isError: false }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalledTimes(1);
    });
    expect(pauseSaleMock).not.toHaveBeenCalled();
  });

  it("does not use cached eligibility before the current scope is verified", () => {
    siteState.isFetchedAfterMount = false;
    render(<POSPage />);
    expect(screen.getByText("Consultando sedes del punto de venta")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Scoped product" })).toBeNull();
  });

  // T3f: the cashier at one site must not see another site's stock, so the
  // catalogue and the scanner ask for the site the gate verified.
  it("reads the catalogue and the scanner from the active POS site", async () => {
    quickSearchHookMock.mockClear();
    quickSearchMutateMock.mockReset();
    quickSearchMutateMock.mockResolvedValue(makeProduct("scan-1", "Producto Escaneado"));

    render(<POSPage />);

    expect(useProductsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ locationId: "site-a" }),
    );
    expect(quickSearchHookMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ locationId: "site-a" }),
    );

    await userEvent.type(
      screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código..."),
      "7701234567890{enter}",
    );

    await waitFor(() => {
      expect(quickSearchMutateMock).toHaveBeenCalledWith("7701234567890");
    });
  });

  it("keeps the catalogue site in the query key so a site change refetches", async () => {
    const { rerender } = render(<POSPage />);
    expect(useProductsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ locationId: "site-a" }),
    );

    siteState.data = {
      locations: [{ id: "site-b", name: "Sede B", isDefault: true }],
      checkoutLocationId: "site-b",
    };
    rerender(<POSPage />);

    expect(useProductsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ locationId: "site-b" }),
    );
  });
});

describe("products query service filter", () => {
  afterEach(cleanup);

  it("isolates IDs/availability cache and placeholders, including explicit empty IDs", async () => {
    apiGetMock.mockReset();
    const { useProducts } = await vi.importActual<typeof import("@/hooks/useProducts")>("@/hooks/useProducts");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const previous = { data: [makeProduct("p1", "Catalogo")], meta: { total: 80, totalPages: 4 } };
    apiGetMock.mockResolvedValueOnce({ data: previous }).mockImplementation(() => new Promise(() => {}));
    const { result, rerender, unmount } = renderHook((params: { ids?: string[]; available?: boolean }) => useProducts({ page: 1, limit: 3, ...params }), { wrapper, initialProps: {} });
    await waitFor(() => expect(result.current.data).toEqual(previous));
    rerender({ ids: [] });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith("/products", { page: 1, limit: 3, ids: "" }));
    rerender({ ids: ["b", "a", "b"], available: true });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith("/products", { page: 1, limit: 3, ids: "a,b", available: true }));
    expect(client.getQueryCache().findAll({ queryKey: ["products"] })).toHaveLength(3);
    unmount();
    client.clear();
    apiGetMock.mockReset();
  });

  it("forwards type and categoryId in the request and isolates cache/placeholder data across them", async () => {
    const { useProducts } = await vi.importActual<typeof import("@/hooks/useProducts")>("@/hooks/useProducts");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const previous = { data: [makeProduct("p1", "Mercancia")], meta: { total: 80, totalPages: 4 } };
    apiGetMock.mockResolvedValueOnce({ data: previous }).mockImplementation(() => new Promise(() => {}));
    const { result, rerender, unmount } = renderHook(
      ({ type, categoryId }: { type?: "SERVICE"; categoryId?: string }) => useProducts({ page: 1, limit: 6, type, categoryId }),
      { wrapper, initialProps: { type: undefined, categoryId: undefined } as { type?: "SERVICE"; categoryId?: string } },
    );
    await waitFor(() => expect(result.current.data).toEqual(previous));
    rerender({ type: "SERVICE", categoryId: undefined });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith("/products", { page: 1, limit: 6, type: "SERVICE", categoryId: undefined }));
    rerender({ type: undefined, categoryId: "cat-1" });
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(apiGetMock).toHaveBeenLastCalledWith("/products", { page: 1, limit: 6, type: undefined, categoryId: "cat-1" }));
    expect(client.getQueryCache().findAll({ queryKey: ["products"] }).map((query) => query.queryKey)).toEqual([
      ["products", { page: 1, limit: 6, type: undefined, categoryId: undefined }],
      ["products", { page: 1, limit: 6, type: "SERVICE", categoryId: undefined }],
      ["products", { page: 1, limit: 6, type: undefined, categoryId: "cat-1" }],
    ]);
    unmount();
    client.clear();
  });
});

describe("POS capacity attachment across auth readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    authState.loading = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([false, true])("measures mounted rows, resizes and cleans up (initial auth loading: %s)", async (initialLoading) => {
    authState.loading = initialLoading;
    let height = 552;
    const observers: Array<{ resize: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal("ResizeObserver", class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(readonly resize: () => void) { observers.push(this); }
    });
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      if ((element as HTMLElement).dataset.testid === "pos-capacity-area") return { paddingTop: "16px", paddingBottom: "16px" } as CSSStyleDeclaration;
      if (element.parentElement?.dataset.testid === "pos-capacity-area") return { gridTemplateColumns: "192px 192px 192px", gridAutoRows: "248px", columnGap: "12px", rowGap: "12px" } as CSSStyleDeclaration;
      return getStyle(element);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.dataset.testid === "pos-capacity-area" ? height : 0; });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.parentElement?.dataset.testid === "pos-capacity-area" ? 600 : 0; });
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const list = Array.from({ length: 24 }, (_, i) => makeProduct(`p${i}`, `Measured product ${i}`));
    useProductsMock.mockImplementation((params: UseProductsParams) => ({
      data: { data: list.slice((params.page! - 1) * params.limit!, params.page! * params.limit!), meta: { total: list.length, totalPages: Math.ceil(list.length / params.limit!) } },
      isLoading: false, isFetching: false,
    }));
    const { rerender, unmount } = render(<POSPage />);
    if (initialLoading) {
      expect(screen.queryByTestId("pos-capacity-area")).toBeNull();
      expect(observers).toHaveLength(0);
      expect(useProductsMock).not.toHaveBeenCalled();
      authState.loading = false;
      rerender(<POSPage />); // Same POS instance, not route reentry.
    }
    expect(screen.getByTestId("pos-capacity-area")).toBeTruthy();
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 6, page: 1 }));
    expect(screen.getAllByRole("button", { name: /^Measured product/ })).toHaveLength(6);
    expect(screen.getByText("1 / 4")).toBeTruthy();
    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledExactlyOnceWith(screen.getByTestId("pos-capacity-area"));
    rerender(<POSPage />);
    expect(observers).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    expect(screen.getByText("2 / 4")).toBeTruthy();
    height = 300;
    act(() => observers[0].resize());
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 3, page: 1 }));
    expect(screen.getAllByRole("button", { name: /^Measured product/ })).toHaveLength(3);
    expect(screen.getByText("1 / 8")).toBeTruthy();
    authState.loading = true;
    rerender(<POSPage />);
    expect(screen.queryByTestId("pos-capacity-area")).toBeNull();
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
    authState.loading = false;
    rerender(<POSPage />);
    expect(observers).toHaveLength(2);
    expect(observers[1].observe).toHaveBeenCalledExactlyOnceWith(screen.getByTestId("pos-capacity-area"));
    height = 552;
    act(() => window.dispatchEvent(new Event("resize")));
    expect(screen.getAllByRole("button", { name: /^Measured product/ })).toHaveLength(6);
    expect(screen.getByText("1 / 4")).toBeTruthy();
    unmount();
    for (const observer of observers) {
      expect(observer.disconnect).toHaveBeenCalledOnce();
      expect(addListener).toHaveBeenCalledWith("resize", observer.resize);
      expect(removeListener).toHaveBeenCalledWith("resize", observer.resize);
    }
    const calls = useProductsMock.mock.calls.length;
    act(() => {
      observers.forEach((observer) => observer.resize());
      window.dispatchEvent(new Event("resize"));
    });
    expect(useProductsMock).toHaveBeenCalledTimes(calls);
  });
});

describe("POS panel sizing (S1.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(cleanup);

  it("sizes the panel to the shell's mobile content box instead of a dvh guess", () => {
    useProductsMock.mockReturnValue({
      data: { data: [], meta: { total: 0, totalPages: 1 } },
      isLoading: false,
    });
    render(<POSPage />);

    const page = screen.getByTestId("pos-page-root");
    // The box between the fixed top bar and the tab bar, derived from tokens.
    expect(page.className).toContain("h-[var(--mobile-content-height)]");
    // Desktop keeps its own height, less the header bar the shell now draws and
    // the vertical padding the shell actually applies — both read from tokens, so
    // a page can never sit 32px short of the space the viewport really has.
    expect(page.className).toContain(
      "lg:h-[calc(100dvh-var(--app-header-height)-var(--app-content-padding-y))]",
    );
    // The till is a work surface: it reclaims half of the shell's vertical
    // padding, so its own gutter is 16px top and bottom instead of 32px, and it
    // still fits the viewport exactly (no page scroll, no magic 6rem).
    expect(page.className).toContain(
      "lg:-my-[calc(var(--app-content-padding-y)/2)]",
    );
    expect(page.className).not.toContain("6rem");
    expect(page.className).toContain("lg:grid");

    const panel = screen.getByTestId("pos-products-panel");
    // The old `h-[calc(100dvh-8rem)] min-h-[580px]` forced a second scrollbar on
    // phones: the panel outgrew the space the shell actually had.
    expect(panel.className).not.toContain("580");
    expect(panel.className).not.toContain("8rem");
    expect(panel.className).toContain("h-full");
    expect(panel.className).toContain("min-h-0");

    // The grid area shrinks with the panel instead of keeping a floor that would
    // push the pager out of the card on a short phone.
    const area = screen.getByTestId("pos-capacity-area");
    expect(area.className).toContain("min-h-0");
    expect(area.className).not.toContain("min-h-[280px]");
  });
});

describe("POS behavior evidence (#19, #18)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDynamicChunks();
    createSaleMutateMock.mockResolvedValue(makeSale());
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.list = [];
    resumeSaleMock.mockReset();
    apiGetMock.mockReset();
  });

  it("paints the search icon above the scanner input and out of its pointer path", () => {
    render(<POSPage />);
    const input = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    const icon = input.closest<HTMLElement>(".min-w-\\[14rem\\]")!.querySelector("svg.lucide-search");
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass("absolute", "z-10", "pointer-events-none");
  });

  it("reaches saved favorites beyond the first adaptive page with a multi-page pager", async () => {
    const list = Array.from({ length: 25 }, (_, i) => makeProduct(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, `Favorito ${i}`));
    const ids = list.slice(10).map((p) => p.id);
    localStorage.setItem("pos_favorite_product_ids", JSON.stringify([...ids, ids[0], null, {}, "bad"]));
    useProductsMock.mockImplementation((params: UseProductsParams) => {
      const filtered = params.ids === undefined ? list : list.filter((p) => params.ids!.includes(p.id));
      const limit = params.limit!;
      return { data: { data: filtered.slice((params.page! - 1) * limit, params.page! * limit), meta: { total: filtered.length, totalPages: Math.ceil(filtered.length / limit) } }, isLoading: false, isFetching: false };
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ ids, available: true }));
    expect(screen.getByText("Favorito 10")).toBeTruthy();
    expect(screen.getByRole("button", { name: /siguiente/i })).toBeTruthy();
    for (let page = 0; page < 15 && !screen.queryByText("Favorito 24"); page++) {
      await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    }
    expect(screen.getByText("Favorito 24")).toBeTruthy();
    localStorage.removeItem("pos_favorite_product_ids");
  });

  it("intersects favorite services/search and clamps after removing the last page's favorite", async () => {
    const ids = [1, 2].map((i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    localStorage.setItem("pos_favorite_product_ids", JSON.stringify(ids));
    const list = ids.map((id, i) => makeProduct(id, `Repair ${i}`, { type: "SERVICE", stock: 0 }));
    useProductsMock.mockImplementation((params: UseProductsParams) => {
      const filtered = list.filter((p) => (params.ids === undefined || params.ids.includes(p.id)) && (!params.type || p.type === params.type) && (!params.search || p.name.toLowerCase().includes(params.search.toLowerCase())));
      return { data: { data: filtered.slice((params.page! - 1) * params.limit!, params.page! * params.limit!), meta: { total: filtered.length, totalPages: Math.ceil(filtered.length / params.limit!) } }, isLoading: false, isFetching: false };
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));
    await userEvent.type(screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código..."), "repair");
    await waitFor(() => expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: "repair", type: "SERVICE", ids, available: true })));
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    expect(screen.getByText("Repair 1")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: `Favorito ${ids[1]}` }));
    await waitFor(() => expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, ids: [ids[0]] })));
    expect(screen.getByText("Repair 0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /siguiente/i })).toBeNull();
    localStorage.removeItem("pos_favorite_product_ids");
  });

  it("sends empty favorites as an explicit restrictive IDs filter", async () => {
    localStorage.setItem("pos_favorite_product_ids", JSON.stringify([null, {}, "bad"]));
    useProductsMock.mockImplementation((params: UseProductsParams) => ({ data: { data: params.ids === undefined ? [makeProduct("p1", "Catalogo")] : [], meta: { total: params.ids === undefined ? 1 : 0, totalPages: 1 } }, isLoading: false, isFetching: false }));
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ ids: [], available: true }));
    expect(screen.queryByText("Catalogo")).toBeNull();
    localStorage.removeItem("pos_favorite_product_ids");
  });

  it.each(["pending", "error", "empty"])("keeps repeated Services dropdown selections available during %s while preserving search/favorites", async (state) => {
    const ids = ["00000000-0000-4000-8000-000000000001"];
    localStorage.setItem("pos_favorite_product_ids", JSON.stringify(ids));
    const refetch = vi.fn();
    useProductsMock.mockImplementation((params: UseProductsParams) => {
      const serviceOnly = params.type === "SERVICE";
      return {
        data: serviceOnly && state !== "empty" ? undefined : {
          data: serviceOnly ? [] : [makeProduct(ids[0], "Repair product")],
          meta: { total: serviceOnly ? 0 : 3, totalPages: serviceOnly ? 1 : 3 },
        },
        isLoading: serviceOnly && state === "pending",
        isFetching: serviceOnly && state === "pending",
        isError: serviceOnly && state === "error",
        error: new Error("Query failed"),
        refetch,
      };
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Favoritos" }));
    const search = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.type(search, "repair");
    await waitFor(() => expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: "repair" })));
    for (let cycle = 0; cycle < 2; cycle++) {
      await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
      expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
      await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
      await userEvent.click(screen.getByText("Servicios"));
      expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, type: "SERVICE", search: "repair", ids }));
      expect(screen.getByRole("button", { name: "Servicios" })).not.toBeDisabled();
      if (state === "pending") expect(screen.getByText("Buscando productos...")).toBeTruthy();
      if (state === "empty") expect(screen.getByText("No tienes favoritos")).toBeTruthy();
      if (state === "error") {
        expect(screen.queryByText("No tienes favoritos")).toBeNull();
        expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar los productos.");
        await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
        expect(refetch).toHaveBeenCalledTimes(cycle + 1);
      }
      await userEvent.click(screen.getByRole("button", { name: "Servicios" }));
      await userEvent.click(screen.getByText("Todas las categorías"));
      expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, type: undefined, search: "repair", ids }));
      expect(search).toHaveValue("repair");
      expect(screen.getByRole("button", { name: "Favoritos" })).toBeTruthy();
      expect(screen.getByText("Repair product")).toBeTruthy();
    }
    localStorage.removeItem("pos_favorite_product_ids");
  });

  it("retries a failed page without advertising cached products or resetting filters/page", async () => {
    let failed = false;
    const refetch = vi.fn();
    useProductsMock.mockImplementation(() => ({
      data: { data: [makeProduct("p1", "Cached product")], meta: { total: 3, totalPages: 3 } },
      isLoading: false, isFetching: false, isError: failed, refetch,
    }));
    const { rerender } = render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    failed = true;
    rerender(<POSPage />);
    expect(screen.queryByText("Cached product")).toBeNull();
    expect(screen.queryByText("No hay productos disponibles")).toBeNull();
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, type: "SERVICE" }));
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledOnce();
    failed = false;
    rerender(<POSPage />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Cached product")).toBeTruthy();
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, type: "SERVICE" }));
  });

  it("exposes Services and Categories in the unified filter dropdown", async () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ type: "SERVICE", categoryId: undefined, page: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "Servicios" }));
    await userEvent.click(screen.getByText("Mecánica"));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ type: undefined, categoryId: "cat-1", page: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "Mecánica" }));
    await userEvent.click(screen.getByText("Todas las categorías"));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ type: undefined, categoryId: undefined, page: 1 }));
  });

  it("caps the rendered grid tracks at four columns using a responsive minimum", () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    render(<POSPage />);
    const grid = screen.getByTestId("pos-capacity-area").firstElementChild as HTMLElement;
    expect(grid.style.gridTemplateColumns).toBe("repeat(auto-fill, minmax(min(100%, max(144px, calc((100% - 36px) / 4))), 1fr))");
  });

  it("lays checkout out in two columns: customer and methods, then the bill and its button (S40)", () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    render(<POSPage />);
    const block = screen.getByTestId("pos-checkout-block");
    const payer = screen.getByTestId("pos-payer");
    const summary = screen.getByTestId("pos-summary");
    const finance = screen.getByRole("button", { name: "Financiar" });

    expect(block.className).toContain("grid-cols-2");
    expect(Array.from(block.children)).toEqual([payer, summary]);
    for (const name of ["Sin cliente", "Efectivo", "Tarjeta", "Transferencia", "Financiar"]) {
      expect(payer).toContainElement(screen.getByRole("button", { name }));
    }
    expect(summary).toContainElement(screen.getByTestId("pos-cart-total"));
    expect(summary).toContainElement(screen.getByRole("button", { name: "Finalizar venta" }));

    expect(finance).not.toHaveAttribute("aria-pressed");
    expect(finance).toBeDisabled();
    // A native title only shows on a control that still takes the pointer.
    expect(finance).toHaveAttribute("title", "Selecciona un cliente para financiar");
    expect(finance.className).not.toContain("pointer-events-none");

    const cartHeading = screen.getByRole("heading", { name: "Carrito" });
    const cartHeader = cartHeading.parentElement!.parentElement!;
    expect(cartHeader.contains(screen.getByRole("button", { name: "Reanudar (0)" }))).toBe(true);
    expect(cartHeader.contains(screen.getByRole("button", { name: "Pausar" }))).toBe(true);
  });

  it("gives the cart 18rem at lg and a 60/40 split from xl", () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    const { container } = render(<POSPage />);
    // At lg a fixed 18rem cart still leaves products two readable tracks; from xl products take 3fr and the cart 2fr.
    const split = container.querySelector<HTMLElement>(".lg\\:grid-cols-\\[minmax\\(0\\,1fr\\)_18rem\\]");
    expect(split).not.toBeNull();
    expect(split!.className).toContain("xl:grid-cols-[minmax(0,3fr)_minmax(22rem,2fr)]");
    expect(split!.className).not.toContain("lg:grid-cols-12");
    expect(container.querySelector(".lg\\:col-span-7, .lg\\:col-span-5")).toBeNull();
  });

  it("sets the cart total in tabular sans, never mono", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Tipografía")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Tipografía" }));

    const total = await screen.findByTestId("pos-cart-total");
    // Money is data, not an identifier: tabular figures in the sans face.
    expect(total).toHaveClass("tabular-nums");
    expect(total).not.toHaveClass("font-mono");
    expect(total.textContent).toMatch(/\$\s/);
  });

  it("gives a cart line a full-height thumbnail, a two-line name and a scaled total", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Arroz Integral Premium Paquete 5 kg")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Arroz Integral Premium Paquete 5 kg" }));

    const card = screen.getByLabelText("Eliminar Arroz Integral Premium Paquete 5 kg").closest<HTMLElement>("div.rounded-lg");
    expect(card).not.toBeNull();

    // The image owns the full height of the line's left edge.
    const thumb = screen.getByTestId("cart-line-image");
    expect(thumb.className).toContain("self-stretch");
    expect(thumb.className).toContain("w-20");
    expect(thumb.className).toContain("@min-[19rem]:block");
    expect(thumb.className).toContain("@min-[24rem]:w-24");
    expect(thumb.className).toContain("@min-[26rem]:w-28");

    const name = screen.getByText("Arroz Integral Premium Paquete 5 kg", { selector: "p" });
    expect(name.className).toContain("line-clamp-2");
    expect(name.className).not.toContain("line-clamp-1");

    // Unit price is contextual; the money is the line total.
    expect(screen.getByTestId("line-unit-price").textContent).toContain("c/u");
    const total = screen.getByTestId("cart-line-total");
    expect(total.className).toContain("text-lg");
    expect(total.className).toContain("tabular-nums");
    expect(total.className).toContain("whitespace-nowrap");

    expect(screen.getByLabelText("Descuento para Arroz Integral Premium Paquete 5 kg").className).toContain("h-8 w-8");
    expect(screen.getByLabelText("Eliminar Arroz Integral Premium Paquete 5 kg").className).toContain("h-8 w-8");
  });


  it("wraps the products header intrinsically so Favoritos and categories share a row when narrow", () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    render(<POSPage />);
    const input = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    const searchHeader = input.closest<HTMLElement>("div.p-4");
    expect(searchHeader!.className).toContain("@container");
    const search = input.closest<HTMLElement>("div.relative")!;
    const row = search.parentElement!;
    expect(row.className).toContain("flex-wrap");
    expect(row.className).not.toContain("flex-col");
    expect(row.className).not.toContain("sm:flex-row");
    expect(search.className).toContain("min-w-[14rem]");
    expect(search.className).toContain("flex-[999_1_16rem]");
  });

  it("gives the category filter room for its whole placeholder and keeps the search field first", () => {
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
    render(<POSPage />);

    const trigger = screen.getByRole("button", { name: "Todas las categorías" });
    const field = trigger.parentElement!;
    // "Todas las categorías" needs 138px of text plus the trigger's own 28px of
    // horizontal padding, the 16px chevron and its 8px gap; below 200px the label
    // is clipped, which is what the 106px box used to do.
    expect(field.className).toContain("xl:min-w-[12.5rem]");
    // Below xl the filter still yields to the grid, and the search keeps priority.
    expect(field.className).toContain("min-w-0");
    const search = screen
      .getByPlaceholderText("Escanear o buscar por nombre, SKU o código...")
      .closest<HTMLElement>("div.relative")!;
    expect(search.className).toContain("flex-[999_1_16rem]");
  });

  it("pages the complete server-filtered service fixture, not the merchandise page", async () => {
    const merchandise = Array.from({ length: 20 }, (_, i) => makeProduct(`p${i}`, `Mercancia ${i}`));
    const services = Array.from({ length: 7 }, (_, i) => ({ ...makeProduct(`s${i}`, `Servicio ${i}`), type: "SERVICE" as const, stock: 0 }));
    useProductsMock.mockImplementation((params: UseProductsParams) => {
      const list = params.type === "SERVICE" ? services : [...merchandise, ...services];
      const limit = params.limit ?? 20;
      const page = params.page ?? 1;
      return { data: { data: list.slice((page - 1) * limit, page * limit), meta: { total: list.length, totalPages: Math.ceil(list.length / limit) } }, isLoading: false, isFetching: false };
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ type: "SERVICE", page: 1 }));
    expect(screen.getByText("Servicio 0")).toBeTruthy();
    expect(screen.getByText("7", { selector: "span" })).toBeTruthy();
    while (!screen.queryByText("Servicio 6")) {
      await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    }
    await userEvent.click(screen.getByRole("button", { name: "Servicios" }));
    await userEvent.click(screen.getByText("Todas las categorías"));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ type: undefined, page: 1 }));
  });

  it("resets on measured capacity change, keeps the pager outside it, and cleans up", async () => {
    let resize = () => {};
    let height = 552;
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      if ((element as HTMLElement).dataset.testid === "pos-capacity-area") return { paddingTop: "16px", paddingBottom: "16px" } as CSSStyleDeclaration;
      if (element.parentElement?.dataset.testid === "pos-capacity-area") return { gridTemplateColumns: "192px 192px 192px", gridAutoRows: "248px", columnGap: "12px", rowGap: "12px" } as CSSStyleDeclaration;
      return getStyle(element);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.dataset.testid === "pos-capacity-area" ? height : 0; });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.parentElement?.dataset.testid === "pos-capacity-area" ? 600 : 0; });
    useProductsMock.mockImplementation((params: UseProductsParams) => ({
      data: { data: [makeProduct("p1", "Producto")], meta: { total: 24, totalPages: Math.ceil(24 / params.limit!) } }, isLoading: false, isFetching: false,
    }));
    const { unmount } = render(<POSPage />);
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 6, page: 1 }));
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    const area = screen.getByTestId("pos-capacity-area");
    expect(area.contains(screen.getByTestId("pos-pager"))).toBe(false);
    // Desktop measures a fixed area and never scrolls it; phones scroll it, so the lg override must hold.
    expect(area.className).toContain("lg:overflow-visible");
    height = 300;
    act(() => resize());
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 3, page: 1 }));
    const calls = useProductsMock.mock.calls.length;
    act(() => resize());
    expect(useProductsMock).toHaveBeenCalledTimes(calls);
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("clamps a page when the settled server total shrinks", async () => {
    let totalPages = 4;
    useProductsMock.mockImplementation(() => ({ data: { data: [makeProduct("p1", "Producto")], meta: { total: totalPages, totalPages } }, isLoading: false, isFetching: false }));
    const { rerender } = render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3 }));
    totalPages = 1;
    rerender(<POSPage />);
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });

  it("does not show stale placeholder merchandise counts after toggling services", async () => {
    useProductsMock.mockImplementation((params: UseProductsParams) => ({
      data: { data: [makeProduct("p1", "Mercancia anterior")], meta: { total: 80, totalPages: 4 } },
      isPlaceholderData: params.type === "SERVICE", isFetching: params.type === "SERVICE", isLoading: false,
    }));
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));
    expect(screen.queryByText("80", { selector: "span" })).toBeNull();
    expect(screen.queryByText("Mercancia anterior")).toBeNull();
  });

  it("#19 paginates products and keeps interaction available during page fetch", async () => {
    useProductsMock.mockImplementation((params?: UseProductsParams) => {
      if (params?.search === "nada") {
        return {
          data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 1 } },
          isLoading: false,
          isFetching: false,
        };
      }

      if (params?.page === 2) {
        return {
          data: { data: [makeProduct("2", "Producto Pagina 2")], meta: { total: 2, page: 2, limit: 20, totalPages: 2 } },
          isLoading: false,
          isFetching: true,
        };
      }

      return {
        data: { data: [makeProduct("1", "Producto Pagina 1")], meta: { total: 2, page: 1, limit: 20, totalPages: 2 } },
        isLoading: false,
        isFetching: false,
      };
    });

    render(<POSPage />);

    expect(screen.getByText("Producto Pagina 1")).toBeTruthy();
    expect(screen.getByText("1 / 2")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /siguiente/i }));

    expect(screen.getByText("Producto Pagina 2")).toBeTruthy();
    expect(screen.getByText("2 / 2")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Producto Pagina 2" }));
    expect(screen.getByText("1 en carrito")).toBeTruthy();
  });

  it("#19 shows explicit empty state when search has no results", async () => {
    useProductsMock.mockImplementation((params?: UseProductsParams) => {
      if (params?.search === "sinresultados") {
        return {
          data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 1 } },
          isLoading: false,
          isFetching: false,
        };
      }

      return {
        data: { data: [makeProduct("1", "Producto Base")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
        isLoading: false,
        isFetching: false,
      };
    });

    render(<POSPage />);
    const searchInput = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.click(searchInput);
    await userEvent.type(searchInput, "sinresultados");

    await waitFor(() => {
      expect(screen.getByText("No se encontraron productos")).toBeTruthy();
    }, { timeout: 2000 });
  });

  it("adds a product to the cart from the dedicated scanner input", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("1", "Producto Base")],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });
    quickSearchMutateMock.mockResolvedValue(makeProduct("scan-1", "Producto Escaneado"));

    render(<POSPage />);

    const scannerInput = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.type(scannerInput, "7701234567890{enter}");

    await waitFor(() => {
      expect(quickSearchMutateMock).toHaveBeenCalledWith("7701234567890");
    });

    expect(screen.getByText("Producto Escaneado agregado al carrito.")).toBeTruthy();
    expect(screen.getByText("1 en carrito")).toBeTruthy();
  });

  it("shows the OFERTA badge and struck list price in the cart for a promoted product (Decimal-string salePrice)", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [
          makeProduct("1", "Promo Product", {
            salePrice: "10000" as unknown as number,
            effectiveSalePrice: 8000,
            promotionType: "PERCENTAGE",
            promotionValue: 20,
          }),
        ],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Promo Product" }));

    expect(screen.getByText(/Oferta -20%/)).toBeTruthy();
    expect(screen.getByTestId("original-unit-price")).toBeTruthy();
  });

  it("does NOT show the OFERTA badge for a product without an active promotion", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [
          makeProduct("1", "Sin Oferta", {
            salePrice: "6900" as unknown as number,
            effectiveSalePrice: null,
          }),
        ],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Sin Oferta" }));

    expect(screen.queryByText(/^Oferta -/)).toBeNull();
    expect(screen.queryByTestId("original-unit-price")).toBeNull();
  });

  it("shows scanner feedback when the scanned code is not found", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("1", "Producto Base")],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });
    quickSearchMutateMock.mockResolvedValue(null);

    render(<POSPage />);

    const scannerInput = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.type(scannerInput, "NO-EXISTE{enter}");

    await waitFor(() => {
      expect(quickSearchMutateMock).toHaveBeenCalledWith("NO-EXISTE");
    });

    expect(screen.getByText("No encontramos un producto con ese código.")).toBeTruthy();
    expect(screen.queryByText("1 en carrito")).toBeNull();
  });

  it("allows a CASHIER user to complete a checkout", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
      expect(createSaleMutateMock.mock.calls[0][0]).not.toHaveProperty("locationId");
    });

    expect(await screen.findByRole("region", { name: "Venta registrada" })).toBeTruthy();
  });

  it.each([
    { label: "Tarjeta", method: "CARD", price: 1005, lineDiscount: 150.75, total: 1016.56 },
    { label: "Transferencia", method: "TRANSFER", price: 1005, lineDiscount: 150.75, total: 1016.56 },
    // At a half-cent the server rounds the base (1.275 → 1.28) separately
    // from the IVA (0.24225 → 0.24), before totaling.
    { label: "Tarjeta", method: "CARD", price: 1.50, lineDiscount: 0.225, total: 1.52 },
  ])("prefills $label with the cent-exact total for $price after line discount and IVA", async ({ label, method, price, lineDiscount, total }) => {
    const product = makeProduct("taxed", "Producto con IVA", { salePrice: price, taxRate: 19 });
    useProductsMock.mockReturnValue({
      data: { data: [product], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: product.name }));
    await userEvent.click(screen.getByTitle("Descuento"));
    await userEvent.click(screen.getByRole("button", { name: "15%" }));
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));
    await userEvent.click(screen.getByRole("button", { name: label }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));

    expect(createSaleMutateMock).toHaveBeenCalledTimes(1);
    expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ productId: product.id, quantity: 1, discountAmount: lineDiscount, expectedUnitPrice: price }],
      payments: [{ method, amount: total }],
    }));
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it("rounds each line's IVA before summing the checkout total", async () => {
    const products = [
      makeProduct("taxed-1", "Primer producto", { salePrice: 100.02, taxRate: 19 }),
      makeProduct("taxed-2", "Segundo producto", { salePrice: 100.02, taxRate: 19 }),
    ];
    useProductsMock.mockReturnValue({
      data: { data: products, meta: { total: 2, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);

    for (const product of products) {
      await userEvent.click(screen.getByRole("button", { name: product.name }));
    }
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));

    expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
      payments: [{ method: "CARD", amount: 238.04 }],
    }));
  });

  it("sends a requestKey alongside the confirmed catalog price and tender", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(1));

    const payload = createSaleMutateMock.mock.calls[0]?.[0] as {
      requestKey?: string;
      items: Array<Record<string, unknown>>;
      payments: Array<Record<string, unknown>>;
    };
    expect(typeof payload.requestKey).toBe("string");
    expect(payload.requestKey!.length).toBeGreaterThan(0);
    // The idempotency key rides beside the sale body, it does not replace it.
    expect(payload.items).toEqual([{ productId: "1", quantity: 1, discountAmount: 0, expectedUnitPrice: 1000 }]);
    expect(payload.payments).toEqual([{ method: "CARD", amount: 1000 }]);
  });

  it("reuses the request key when the same checkout is retried after a lost response", async () => {
    createSaleMutateMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(makeSale());
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(1));

    // A lost response leaves the sale on screen and the payment split intact.
    expect(screen.queryByRole("region", { name: "Venta registrada" })).toBeNull();
    expect(screen.getByRole("button", { name: /confirmar pago/i })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(2));

    const keys = createSaleMutateMock.mock.calls.map(
      (call) => (call[0] as { requestKey: string }).requestKey,
    );
    expect(typeof keys[0]).toBe("string");
    expect(keys[0].length).toBeGreaterThan(0);
    expect(keys[1]).toBe(keys[0]);
    expect(await screen.findByRole("region", { name: "Venta registrada" })).toBeTruthy();
  });

  it("mints a new request key when only the payment split changes after a definitive rejection", async () => {
    createSaleMutateMock
      .mockRejectedValueOnce(Object.assign(new Error("Rejected"), {
        isAxiosError: true,
        response: { status: 400, data: { message: "Pago rechazado" } },
      }))
      .mockResolvedValueOnce(makeSale());
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(1));

    // Same cart, different tender: the failed key no longer describes the body.
    await userEvent.click(screen.getByRole("button", { name: "Entregar efectivo" }));
    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(2));

    const calls = createSaleMutateMock.mock.calls.map(
      (call) => call[0] as { requestKey: string; payments: Array<Record<string, unknown>> },
    );
    expect(calls[0].payments).toEqual([{ method: "CARD", amount: 1000 }]);
    expect(calls[1].payments).toEqual([{ method: "CASH", amount: 1000 }]);
    expect(calls[1].requestKey).not.toBe(calls[0].requestKey);
  });

  it("mints a fresh request key for a deliberate identical sale after a success", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    const checkout = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
      await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
      await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
      await userEvent.click(
        await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
      );
    };

    await checkout();
    await screen.findByRole("region", { name: "Venta registrada" });
    await userEvent.click(screen.getByRole("button", { name: "Cerrar" }));

    // The very same cart, paid the same way, is a second sale on purpose.
    await checkout();
    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(2));

    const [first, second] = createSaleMutateMock.mock.calls.map(
      (call) => call[0] as { requestKey: string },
    );
    expect(second.requestKey.length).toBeGreaterThan(0);
    expect(second.requestKey).not.toBe(first.requestKey);
  });

  // S49: the stand-in's transfer alone covers this total, so the cash is still
  // the payment left over.
  it("refuses a mixed payment that overpays with a tender the sale does not need (S3)", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Pago mixto con sobrante" }, { timeout: 3000 }),
    );
    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));

    // The server would answer 400; the page stops the request and says why, so the
    // cashier sees the correction instead of a failed sale.
    await waitFor(() => {
      expect(toastState.error).toHaveBeenCalledWith(
        "Sobra un pago: con los demás métodos ya se cubre el total",
      );
    });
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it("sends a bill that covers the total next to a transfer, with change (S49)", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Efectivo completo y transferencia parcial" }, { timeout: 3000 }),
    );
    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));

    await waitFor(() =>
      expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
        payments: [
          { method: "CASH", amount: 1000 },
          { method: "TRANSFER", amount: 500 },
        ],
      })),
    );
    expect(toastState.error).not.toHaveBeenCalled();
  });

  it.each([
    { tender: "Entregar efectivo", accepts: true },
    { tender: "Pago mixto con sobrante", accepts: false },
  ])("handles $tender on a fully discounted sale (S3)", async ({ tender, accepts }) => {
    const product = makeProduct("1", "Producto Checkout");
    const pausedSale = {
      id: "paused-free",
      pausedAt: "2026-11-19T12:00:00.000Z",
      customerName: null,
      customerId: undefined,
      discountAmount: product.salePrice,
      cart: [{
        productId: product.id,
        product,
        quantity: 1,
        unitPrice: product.salePrice,
        originalUnitPrice: product.salePrice,
        discountAmount: 0,
        availableStock: product.stock,
      }],
    };
    pausedSalesState.list = [pausedSale];
    resumeSaleMock.mockReturnValue(pausedSale);
    mockResumeReads(product);
    useProductsMock.mockReturnValue({
      data: { data: [product], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
    await waitFor(() =>
      expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(0)),
    );
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: tender }));
    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));

    if (accepts) {
      expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
        discountAmount: product.salePrice,
        payments: [{ method: "CASH", amount: 1000 }],
      }));
      expect(toastState.error).not.toHaveBeenCalled();
    } else {
      expect(createSaleMutateMock).not.toHaveBeenCalled();
      expect(toastState.error).toHaveBeenCalledWith(
        "Las tarjetas y transferencias no dan cambio",
      );
    }
  });

  it("refuses an overpayment that carries no cash, since nothing can give change (S3)", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Pago solo con tarjeta de más" }, { timeout: 3000 }),
    );
    await userEvent.click(screen.getByRole("button", { name: /confirmar pago/i }));

    await waitFor(() => {
      expect(toastState.error).toHaveBeenCalledWith(
        "Las tarjetas y transferencias no dan cambio",
      );
    });
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it("opens the payment modal through the dynamic loading fallback (S1)", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Split")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Split" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));

    // The modal chunk loads lazily: the shared fallback skeleton renders
    // first, then the payment modal opens with identical behavior.
    expect(screen.getByTestId("dynamic-fallback")).toBeTruthy();

    const confirmButton = await screen.findByRole(
      "button",
      { name: /confirmar pago/i },
      { timeout: 3000 },
    );
    expect(confirmButton).toBeTruthy();
  });

  it("opens the receipt PDF preview after checkout", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    expect(screen.getByRole("button", { name: /ver \/ imprimir/i })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /ver \/ imprimir/i }));

    await waitFor(() => {
      expect(openReceiptPdf).toHaveBeenCalledWith("sale-1");
    });
  });

  it("downloads the receipt PDF after checkout", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    expect(screen.getByRole("button", { name: /descargar pdf/i })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /descargar pdf/i }));

    await waitFor(() => {
      expect(downloadReceiptPdf).toHaveBeenCalledWith("sale-1");
    });
  });

  it("#18 keeps customer selector near checkout, preserves total, and allows checkout without customer", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Checkout")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Checkout" }));

    const customerLabel = screen.getByRole("button", { name: /sin cliente/i });
    const totalLabel = screen.getByText("Total");
    expect(customerLabel.compareDocumentPosition(totalLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const totalValueBefore = totalLabel.parentElement?.querySelectorAll("span")[1]?.textContent;
    await userEvent.click(screen.getByRole("button", { name: /sin cliente/i }));
    await userEvent.click(screen.getByText("Ana Perez"));
    const totalValueAfter = totalLabel.parentElement?.querySelectorAll("span")[1]?.textContent;

    expect(totalValueBefore).toBe(totalValueAfter);

    await userEvent.click(screen.getByRole("button", { name: /ana perez/i }));
    await userEvent.click(screen.getByText("Sin cliente"));

    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    const payload = createSaleMutateMock.mock.calls[0]?.[0] as { customerId?: string };
    expect(payload.customerId).toBeUndefined();
  });

  it("shows a zero-stock service in the grid and bills it into the cart", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("9", "Mantenimiento", { type: "SERVICE", stock: 0 })],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Mantenimiento" }));

    expect(screen.getByText("1 en carrito")).toBeTruthy();
  });

  it("does not cap a service quantity at its stored stock", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("9", "Mantenimiento", { type: "SERVICE", stock: 0 })],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    const serviceCard = screen.getByRole("button", { name: "Mantenimiento" });
    await userEvent.click(serviceCard);
    await userEvent.click(serviceCard);
    await userEvent.click(serviceCard);

    // The cart header badge counts distinct cart LINES (1 here), not units, so
    // the repeated click is read off the cart line's own quantity control: a
    // service has no stock ceiling and must not be pinned at its stored 0.
    expect(screen.getByDisplayValue("3")).toBeTruthy();
  });

  it("still keeps a zero-stock product out of the grid", async () => {
    useProductsMock.mockImplementation((params: UseProductsParams) => ({
      data: {
        data: params.available ? [] : [makeProduct("7", "Producto Sin Stock", { stock: 0 })],
        meta: { total: params.available ? 0 : 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    }));

    render(<POSPage />);

    expect(
      screen.queryByRole("button", { name: "Producto Sin Stock" }),
    ).toBeNull();
  });

  it("filters the grid by item type and category via the dropdown", async () => {
    useProductsMock.mockImplementation((params: UseProductsParams) => ({
      data: {
        data: [
          makeProduct("1", "Producto Base", { stock: 5, categoryId: "cat-1" }),
          makeProduct("2", "Producto Accesorios", { stock: 5, categoryId: "cat-2" }),
          makeProduct("9", "Mantenimiento", { type: "SERVICE", stock: 0, categoryId: "cat-1" }),
        ].filter(
          (product) =>
            (!params.type || product.type === params.type) &&
            (!params.categoryId || product.categoryId === params.categoryId),
        ),
        meta: { total: params.type || params.categoryId ? 1 : 3, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    }));

    render(<POSPage />);

    expect(screen.getByRole("button", { name: "Producto Base" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Producto Accesorios" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mantenimiento" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText("Servicios"));

    expect(screen.getByRole("button", { name: "Mantenimiento" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Producto Base" }),
    ).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Servicios" }));
    await userEvent.click(screen.getByText("Accesorios"));

    expect(screen.getByRole("button", { name: "Producto Accesorios" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Mantenimiento" }),
    ).toBeNull();
  });
});

describe("POS item price override (pos-edit-item-price)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // SalesService enforces permission; retain ADMIN coverage of the editor.
    authState.role = "ADMIN";
  });

  afterEach(() => {
    authState.role = "CASHIER";
  });

  afterEach(() => {
    cleanup();
  });

  function renderWithSingleProduct(name: string, salePrice: number) {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("p1", name, { salePrice })],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  async function openDiscountModal() {
    await userEvent.click(screen.getByTitle("Descuento"));
  }

  it("edits a cart line unit price down, keeping the original struck through", async () => {
    renderWithSingleProduct("Producto Precio", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Precio" }));

    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "45000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(45000),
    );
    expect(screen.getByTestId("original-unit-price").textContent).toContain(
      formatCurrency(50000),
    );
  });

  it("edits a cart line unit price up", async () => {
    renderWithSingleProduct("Producto Precio", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Precio" }));

    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "55000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(55000),
    );
    expect(screen.getByTestId("original-unit-price").textContent).toContain(
      formatCurrency(50000),
    );
  });

  it("sanitizes a negative price entry to its digits via the COP input", async () => {
    renderWithSingleProduct("Producto Precio", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Precio" }));

    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    // CurrencyInput strips non-digit characters, so "-500" reaches the page as 500.
    await userEvent.type(priceInput, "-500");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    expect(screen.getByTestId("original-unit-price").textContent).toContain(
      formatCurrency(50000),
    );
    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(500),
    );
  });

  it("recomputes a percentage discount against the edited price", async () => {
    renderWithSingleProduct("Producto Pct", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Pct" }));
    await userEvent.click(screen.getByRole("button", { name: "Producto Pct" }));

    // Apply a 10% percentage discount on quantity 2.
    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "10%" }));
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    // Edit price down to 40000.
    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "40000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    const discount = screen.getByTestId("line-discount");
    expect(discount.textContent).toContain(formatCurrency(8000));
    expect(discount.textContent).toContain("10%");
  });

  it("retains a fixed-amount discount when the price is edited", async () => {
    renderWithSingleProduct("Producto Fixed", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Fixed" }));

    // Apply a fixed 5000 discount.
    await openDiscountModal();
    await userEvent.type(screen.getByLabelText("Monto del descuento"), "5000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    // Edit price down to 45000.
    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "45000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    const discount = screen.getByTestId("line-discount");
    expect(discount.textContent).toContain(formatCurrency(5000));
    expect(discount.textContent).not.toContain("%");
  });

  it("strikes through the pre-discount line subtotal under the total of a discounted line", async () => {
    renderWithSingleProduct("Producto Descontado", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Descontado" }));
    await openDiscountModal();
    await userEvent.type(screen.getByLabelText("Monto del descuento"), "5000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    const card = screen.getByLabelText("Eliminar Producto Descontado").closest<HTMLElement>("div.rounded-lg")!;
    const struck = card.querySelector<HTMLElement>("s");
    expect(struck).not.toBeNull();
    expect(struck!.textContent).toBe(formatCurrency(50000));
    expect(struck!.className).toContain("line-through");
    // The CartLine gross total sits one step under the line total, at the 12px floor.
    expect(struck!.className).toContain("text-xs");
    expect(struck!.parentElement!.className).toContain("shrink-0");
  });

  it("clamps a fixed discount so the line total never goes negative", async () => {
    renderWithSingleProduct("Producto Clamp", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Clamp" }));

    // Apply a fixed 5000 discount.
    await openDiscountModal();
    await userEvent.type(screen.getByLabelText("Monto del descuento"), "5000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    // Drop price below the fixed discount (5000) to 3000.
    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "3000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    const discount = screen.getByTestId("line-discount");
    expect(discount.textContent).toContain(formatCurrency(3000));
  });

  it("shows no strikethrough when the price equals the original", async () => {
    renderWithSingleProduct("Producto NoEdit", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto NoEdit" }));

    expect(screen.queryByTestId("original-unit-price")).toBeNull();
    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(50000),
    );
  });

  it.each(["ADMIN", "CASHIER"])("sends the edited unit price (not the original) in the checkout payload for %s", async (role) => {
    authState.role = role;
    createSaleMutateMock.mockResolvedValue(makeSale());
    renderWithSingleProduct("Producto Ticket", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Ticket" }));

    // Edit the price down to 45000.
    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "45000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    // Complete checkout with a card payment (covers the full total).
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    const payload = createSaleMutateMock.mock.calls[0]?.[0] as {
      items: Array<{ productId: string; unitPrice: number; discountAmount: number }>;
    };
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0].unitPrice).toBe(45000);
    // The original price must not leak into the sale payload.
    expect(payload.items[0]).not.toHaveProperty("originalUnitPrice");
  });

  it("flags an overridden line so the manager can see the deviation in the cart", async () => {
    renderWithSingleProduct("Producto Marcado", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Marcado" }));

    expect(screen.queryByTestId("price-overridden")).toBeNull();

    await openDiscountModal();
    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    const priceInput = screen.getByLabelText("Nuevo precio unitario");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "45000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar precio" }));

    expect(screen.getByTestId("price-overridden").textContent).toContain(
      "Precio ajustado",
    );
  });
});

describe("POS price override permission (explicit roles)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createSaleMutateMock.mockResolvedValue(makeSale());
  });

  afterEach(() => {
    cleanup();
    authState.role = "CASHIER";
  });

  function renderWithSingleProduct(name: string, salePrice: number) {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("p1", name, { salePrice })],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  async function openDiscountModal() {
    await userEvent.click(screen.getByTitle("Descuento"));
  }

  async function expectNoPriceControl(name: string) {
    renderWithSingleProduct(name, 50000);
    await userEvent.click(screen.getByRole("button", { name }));
    await openDiscountModal();

    // The discount half of the modal still works for restricted roles...
    expect(screen.getByLabelText("Monto del descuento")).toBeTruthy();
    // ...but the price override is not offered at all, not even as a mode.
    expect(screen.queryByRole("button", { name: "Precio final" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Aplicar precio" })).toBeNull();
    expect(screen.queryByLabelText("Nuevo precio unitario")).toBeNull();
  }

  it("offers the final-price mode to a CASHIER", async () => {
    authState.role = "CASHIER";
    renderWithSingleProduct("Producto Cajero", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Cajero" }));
    await openDiscountModal();

    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    expect(screen.getByRole("button", { name: "Aplicar precio" })).toBeTruthy();
    expect(screen.getByLabelText("Nuevo precio unitario")).toBeTruthy();
  });

  it("hides the final-price mode from an INVENTORY_USER", async () => {
    authState.role = "INVENTORY_USER";
    await expectNoPriceControl("Producto Miembro");
  });

  it("never exposes products or Aplicar precio before a user has been restored", () => {
    authState.role = "";
    renderWithSingleProduct("Producto Anonimo", 50000);
    expect(screen.queryByRole("button", { name: "Producto Anonimo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Aplicar precio" })).toBeNull();
  });

  it("offers the final-price mode to an ADMIN", async () => {
    authState.role = "ADMIN";
    renderWithSingleProduct("Producto Admin", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Admin" }));
    await openDiscountModal();

    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    expect(screen.getByRole("button", { name: "Aplicar precio" })).toBeTruthy();
  });

  it("offers the final-price mode to an ADMIN", async () => {
    // Mirrors RolesGuard.getInheritedRoles, where ADMIN is the top org role.
    authState.role = "ADMIN";
    renderWithSingleProduct("Producto Owner", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Owner" }));
    await openDiscountModal();

    await userEvent.click(screen.getByRole("button", { name: "Precio final" }));
    expect(screen.getByRole("button", { name: "Aplicar precio" })).toBeTruthy();
  });

  it("omits unitPrice from the payload for a CASHIER so the server derives it", async () => {
    // Unedited lines omit the price so current promotions remain server-derived.
    authState.role = "CASHIER";
    renderWithSingleProduct("Producto Server", 50000);
    await userEvent.click(screen.getByRole("button", { name: "Producto Server" }));

    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    const payload = createSaleMutateMock.mock.calls[0]?.[0] as {
      items: Array<{ productId: string; unitPrice?: number }>;
    };
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).not.toHaveProperty("unitPrice");
  });

  it("omits unitPrice from the payload when the line matches the product price", async () => {
    authState.role = "ADMIN";
    renderWithSingleProduct("Producto Sin Editar", 50000);
    await userEvent.click(
      screen.getByRole("button", { name: "Producto Sin Editar" }),
    );

    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: /confirmar pago/i }, { timeout: 3000 }),
    );

    await waitFor(() => {
      expect(createSaleMutateMock).toHaveBeenCalled();
    });

    const payload = createSaleMutateMock.mock.calls[0]?.[0] as {
      items: Array<{ unitPrice?: number }>;
    };
    expect(payload.items[0]).not.toHaveProperty("unitPrice");
  });
});

describe("POS promotion pricing (#74)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pausedSalesState.list = [];
  });

  afterEach(() => {
    cleanup();
  });

  function renderWithProducts(list: Product[]) {
    useProductsMock.mockReturnValue({
      data: { data: list, meta: { total: list.length, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  it("adds a grid product to the cart at the promotional effective price, snapshotting the list price", async () => {
    renderWithProducts([
      makeProduct("promo-1", "Producto Oferta", {
        salePrice: 10000,
        effectiveSalePrice: 8000,
        promotionType: "PERCENTAGE",
        promotionValue: 20,
      }),
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Producto Oferta" }));

    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(8000),
    );
    expect(screen.getByTestId("original-unit-price").textContent).toContain(
      formatCurrency(10000),
    );
  });

  it("adds a scanned product to the cart at its promotional effective price", async () => {
    renderWithProducts([makeProduct("base-1", "Producto Base")]);
    quickSearchMutateMock.mockResolvedValue(
      makeProduct("promo-scan", "Producto Escaneado Oferta", {
        salePrice: 19900,
        effectiveSalePrice: 16915,
        promotionType: "PERCENTAGE",
        promotionValue: 15,
      }),
    );

    const scannerInput = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.type(scannerInput, "7709876543210{enter}");

    await waitFor(() => {
      expect(screen.getByText("Producto Escaneado Oferta agregado al carrito.")).toBeTruthy();
    });

    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(16915),
    );
    expect(screen.getByTestId("original-unit-price").textContent).toContain(
      formatCurrency(19900),
    );
  });

  it("caps a manual rebate at the promotional gross so the line totals zero, never negative", async () => {
    renderWithProducts([
      makeProduct("promo-cap", "Producto Tope", {
        salePrice: 10000,
        effectiveSalePrice: 8000,
        promotionType: "PERCENTAGE",
        promotionValue: 20,
      }),
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Producto Tope" }));

    await userEvent.click(screen.getByTitle("Descuento"));
    // More than the line is rejected before it can ever reach the cart.
    await userEvent.type(screen.getByLabelText("Monto del descuento"), "99999");
    expect(
      screen.getByRole("button", { name: "Aplicar descuento" }),
    ).toBeDisabled();

    // The offer gross (8000 × 1) is the whole line — total floors at $0.
    await userEvent.clear(screen.getByLabelText("Monto del descuento"));
    await userEvent.type(screen.getByLabelText("Monto del descuento"), "8000");
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    const discount = screen.getByTestId("line-discount");
    expect(discount.textContent).toContain(formatCurrency(8000));
    expect(screen.getByTestId("cart-line-total").textContent).toBe(
      formatCurrency(0),
    );
    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(8000),
    );
  });

  it("recomputes a percentage rebate against the offer price when quantity grows", async () => {
    renderWithProducts([
      makeProduct("promo-qty", "Producto Cantidad", {
        salePrice: 10000,
        effectiveSalePrice: 8000,
        promotionType: "PERCENTAGE",
        promotionValue: 20,
      }),
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Producto Cantidad" }));
    await userEvent.click(screen.getByRole("button", { name: "Producto Cantidad" }));

    await userEvent.click(screen.getByTitle("Descuento"));
    await userEvent.click(screen.getByRole("button", { name: "10%" }));
    await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));

    // Offer gross at qty 2 is 16000 → 10% rebate = 1600, anchored to the
    // promotional unitPrice (not the 10000 list price, which would give 2000).
    expect(screen.getByTestId("line-discount").textContent).toContain(
      formatCurrency(1600),
    );
  });

  it.each([
    { change: "expires", initial: 8000, current: 10000 },
    { change: "starts", initial: 10000, current: 8000 },
  ])("requires a new checkout click when a promotion $change in the live cart", async ({ initial, current }) => {
    const product = makeProduct("promo-live", "Producto vigente", {
      salePrice: 10000,
      effectiveSalePrice: initial,
    });
    renderWithProducts([product]);
    createSaleMutateMock.mockResolvedValue(makeSale());
    await userEvent.click(screen.getByRole("button", { name: "Producto vigente" }));
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(initial));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    makeProduct(product.id, product.name, { salePrice: 10000, effectiveSalePrice: current });

    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await waitFor(() => {
      expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(current));
    });
    expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(toastState.warning).toHaveBeenCalledWith(
      "Cambió el precio de un producto. Revisa el carrito y vuelve a finalizar la venta.",
    );
    expect(apiGetMock).toHaveBeenCalledWith("/products", { ids: product.id, limit: 1 });

    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
      items: [{ productId: product.id, quantity: 1, discountAmount: 0, expectedUnitPrice: current }],
      payments: [{ method: "CARD", amount: current }],
    }));
  });

  it("returns to review after a sale price conflict without automatically retrying the charge", async () => {
    const product = makeProduct("promo-after-modal", "Producto vigente", { salePrice: 10000 });
    renderWithProducts([product]);
    createSaleMutateMock.mockRejectedValueOnce(Object.assign(new Error("Conflict"), {
      isAxiosError: true,
      response: { status: 409, data: { code: "SALE_PRICE_CHANGED", message: "El precio cambió" } },
    })).mockResolvedValue(makeSale());

    await userEvent.click(screen.getByRole("button", { name: "Producto vigente" }));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    const confirm = await screen.findByRole("button", { name: "Confirmar pago" });
    makeProduct(product.id, product.name, { salePrice: 10000, effectiveSalePrice: 8000 });
    await userEvent.click(confirm);

    await waitFor(() => {
      expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(8000));
      expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    });
    expect(createSaleMutateMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/venta completada/i)).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    expect(createSaleMutateMock).toHaveBeenCalledTimes(2);
    const [oldRequest, newRequest] = createSaleMutateMock.mock.calls.map(([request]) => request);
    expect(oldRequest.items[0]).toMatchObject({ expectedUnitPrice: 10000 });
    expect(newRequest.items[0]).toMatchObject({ expectedUnitPrice: 8000 });
    expect(newRequest.requestKey).not.toBe(oldRequest.requestKey);
  });

  it.each([
    { tender: "Efectivo", percentage: false },
    { tender: "Tarjeta", percentage: true },
  ])("recovers the original $tender attempt before reviewing a changed catalog", async ({ tender, percentage }) => {
    const initial = percentage ? 10000 : 1000;
    const product = makeProduct("promo-replay", "Producto vigente", { salePrice: initial });
    renderWithProducts([product]);
    createSaleMutateMock.mockRejectedValueOnce(new Error("network")).mockResolvedValue(makeSale());
    const open = () => userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));

    await userEvent.click(screen.getByRole("button", { name: product.name }));
    if (percentage) {
      await userEvent.click(screen.getByTitle("Descuento"));
      await userEvent.click(screen.getByRole("button", { name: "10%" }));
      await userEvent.click(screen.getByRole("button", { name: "Aplicar descuento" }));
    }
    await userEvent.click(screen.getByRole("button", { name: tender }));
    await open();
    if (!percentage) await userEvent.click(await screen.findByRole("button", { name: "Entregar efectivo" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirmar pago" }));
    await waitFor(() => expect(toastState.error).toHaveBeenCalled());
    expect(createSaleMutateMock).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Cerrar pago" }));
    makeProduct(product.id, product.name, { effectiveSalePrice: initial * 0.8 });
    apiGetMock.mockClear();
    await open();

    await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(2));
    const [first, retry] = createSaleMutateMock.mock.calls.map(([request]) => request);
    expect(first.items[0]).toMatchObject({ expectedUnitPrice: initial, discountAmount: percentage ? 1000 : 0 });
    expect(first.requestKey).toBeTruthy();
    expect(retry).toEqual(first);
    expect(apiGetMock).not.toHaveBeenCalled();
    expect(await screen.findByRole("region", { name: "Venta registrada" })).toBeTruthy();
  });

  it("keeps the selected tender while its catalog check is pending", async () => {
    const product = makeProduct("promo-pending", "Producto vigente", { salePrice: 10000 });
    renderWithProducts([product]);
    createSaleMutateMock.mockResolvedValue(makeSale());
    let answer!: (response: { data: { data: Product[] } }) => void;
    apiGetMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));

    await userEvent.click(screen.getByRole("button", { name: product.name }));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(screen.getByRole("button", { name: "Transferencia" }));
    expect(screen.getByRole("button", { name: "Tarjeta" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Transferencia" })).toHaveAttribute("aria-pressed", "false");
    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    await act(async () => answer({ data: { data: [product] } }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    expect(createSaleMutateMock).toHaveBeenCalledWith(expect.objectContaining({
      payments: [{ method: "CARD", amount: 10000 }],
    }));
  });

  it.each([false, true])("returns mobile checkout to the cart on a stale price (recovery: %s)", async (recovery) => {
    const product = makeProduct("promo-mobile", "Producto vigente", { salePrice: 10000 });
    renderWithProducts([product]);
    if (recovery) createSaleMutateMock.mockRejectedValueOnce(new Error("network"));
    createSaleMutateMock.mockRejectedValueOnce(Object.assign(new Error("Conflict"), {
      isAxiosError: true,
      response: { status: 409, data: { code: "SALE_PRICE_CHANGED" } },
    })).mockResolvedValueOnce(makeSale());

    await userEvent.click(screen.getByRole("button", { name: product.name }));
    await userEvent.click(screen.getByRole("button", { name: /ver carrito/i }));
    const drawer = await screen.findByRole("dialog", { name: "Carrito de compras" });
    await userEvent.click(within(drawer).getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(within(drawer).getByRole("button", { name: /cobrar/i }));
    const confirm = await screen.findByRole("button", { name: "Confirmar pago" });
    expect(screen.queryByRole("dialog", { name: "Carrito de compras" })).toBeNull();
    makeProduct(product.id, product.name, { salePrice: 10000, effectiveSalePrice: 8000 });
    await userEvent.click(confirm);
    if (recovery) {
      await waitFor(() => expect(toastState.error).toHaveBeenCalled());
      await userEvent.click(confirm);
      await waitFor(() => expect(createSaleMutateMock).toHaveBeenCalledTimes(2));
      expect(createSaleMutateMock.mock.calls[1][0]).toEqual(createSaleMutateMock.mock.calls[0][0]);
    }

    const reopened = await screen.findByRole("dialog", { name: "Carrito de compras" });
    expect(within(reopened).getByTestId("line-unit-price").textContent).toContain(formatCurrency(8000));
    expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    const refusedAttempts = recovery ? 2 : 1;
    expect(createSaleMutateMock).toHaveBeenCalledTimes(refusedAttempts);
    await userEvent.click(within(reopened).getByRole("button", { name: /cobrar/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    expect(await screen.findByRole("region", { name: "Venta registrada" })).toBeTruthy();
    const next = createSaleMutateMock.mock.calls[refusedAttempts][0];
    expect(next.requestKey).not.toBe(createSaleMutateMock.mock.calls[0][0].requestKey);
    expect(next.payments).toEqual([{ method: "CARD", amount: 8000 }]);
  });

  it("keeps the cart and refuses checkout when the catalog price cannot be checked", async () => {
    const product = makeProduct("promo-offline", "Producto vigente", { salePrice: 10000 });
    renderWithProducts([product]);
    apiGetMock.mockRejectedValueOnce(new Error("network error"));
    await userEvent.click(screen.getByRole("button", { name: "Producto vigente" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));

    await waitFor(() => expect(toastState.error).toHaveBeenCalledWith(
      "No se pudieron verificar los precios del carrito. Intenta finalizar de nuevo.",
    ));
    expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(10000));
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });

  it("reprices a paused cart line from the current product state on resume, re-clamping the rebate", async () => {
    const staleProduct = makeProduct("promo-stale", "Producto Pausado", {
      salePrice: 10000,
      effectiveSalePrice: 8000,
      promotionType: "PERCENTAGE",
      promotionValue: 20,
    });
    pausedSalesState.list = [
      {
        id: "paused-1",
        customerId: "",
        discountAmount: 0,
        pausedAt: "2026-08-25T10:00:00.000Z",
        cart: [
          {
            productId: "promo-stale",
            product: staleProduct,
            quantity: 1,
            unitPrice: 8000,
            originalUnitPrice: 10000,
            discountAmount: 7500,
            availableStock: 10,
          },
        ],
      },
    ];
    renderWithProducts([makeProduct("base-1", "Producto Base")]);

    resumeSaleMock.mockReturnValue({
      id: "paused-1",
      customerId: "",
      discountAmount: 0,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [
        {
          productId: "promo-stale",
          product: staleProduct,
          quantity: 1,
          unitPrice: 8000,
          originalUnitPrice: 10000,
          discountAmount: 7500,
          availableStock: 10,
        },
      ],
    });
    // Promo was removed while paused: list price is now 5000, no offer.
    mockResumeReads(
      makeProduct("promo-stale", "Producto Pausado", { salePrice: 5000 }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/products/promo-stale");
    });

    // Line repriced from the fresh product (list price after promo removal)…
    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(5000),
    );
    // …and the stale rebate shrank to the new unit price instead of going negative.
    expect(screen.getByTestId("line-discount").textContent).toContain(
      formatCurrency(5000),
    );
  });
});

describe("POS reserved availability (S6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDynamicChunks();
    pausedSalesState.list = [];
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.list = [];
  });

  function renderWithProducts(list: Product[]) {
    useProductsMock.mockReturnValue({
      data: { data: list, meta: { total: list.length, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  it("caps the cart at the server availability instead of the physical stock", async () => {
    // 10 on the shelf, 3 already reserved by other orders: only 3 can leave.
    renderWithProducts([
      makeProduct("reserved", "Producto Reservado", { stock: 10, availableStock: 3 }),
    ]);

    const tile = screen.getByRole("button", { name: "Producto Reservado" });
    for (let tap = 0; tap < 8; tap += 1) await userEvent.click(tile);

    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Cantidad" })).toHaveValue("3");
  });

  it("refuses a scanned product whose whole physical stock is reserved", async () => {
    renderWithProducts([makeProduct("base", "Producto Base")]);
    quickSearchMutateMock.mockResolvedValue(
      makeProduct("scanned", "Producto Reservado", { stock: 10, availableStock: 0 }),
    );

    await userEvent.type(
      screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código..."),
      "7701234567890{enter}",
    );

    expect(
      await screen.findByText("Producto Reservado no tiene stock disponible."),
    ).toBeTruthy();
    expect(screen.queryByText("1 en carrito")).toBeNull();
  });

  function pausedSaleWith(product: Product, quantity: number) {
    return {
      id: "paused-reserved",
      customerId: "",
      discountAmount: 0,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [
        {
          productId: product.id,
          product,
          quantity,
          unitPrice: product.salePrice,
          originalUnitPrice: product.salePrice,
          discountAmount: 0,
          availableStock: 10,
        },
      ],
    };
  }

  // The audit case: 5 units were paused, this site now has only 2 free while the
  // organization-wide aggregate still shows 10 — another site holds the rest.
  async function resumeIntoShortage() {
    const pausedProduct = makeProduct("paused", "Producto Pausado", { salePrice: 1000 });
    const draft = pausedSaleWith(pausedProduct, 5);
    pausedSalesState.list = [draft];
    resumeSaleMock.mockReturnValue(draft);
    apiGetMock.mockImplementation((url: unknown) =>
      Promise.resolve(
        url === "/products"
          ? { data: { data: [pausedProduct] } }
          : typeof url === "string" && url.endsWith("/stock-by-site")
            ? { data: [siteStockRow("site-b", 50), siteStockRow("site-a", 2)] }
            : { data: { ...pausedProduct, stock: 10, availableStock: 10 } },
      ),
    );
    renderWithProducts([makeProduct("base", "Producto Base")]);

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/products/paused");
    });
  }

  it("keeps a resumed cart's stored quantity and reports the shortage", async () => {
    await resumeIntoShortage();

    // The stored cart is reviewed, never silently clamped or discarded.
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Cantidad" })).toHaveValue("5");
    expect(toastState.warning).toHaveBeenCalledTimes(1);
    const [title, options] = toastState.warning.mock.calls[0] as [
      string,
      { description: string },
    ];
    expect(title).toBe("La disponibilidad cambió desde que pausaste la venta");
    expect(options.description).toContain("Producto Pausado: 2 disponibles de 5");
  });

  it("requires reviewing an over-availability line before checkout", async () => {
    await resumeIntoShortage();

    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));

    expect(createSaleMutateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
    expect(toastState.error).toHaveBeenCalledWith(
      "Revisa el carrito: hay líneas con más cantidad que la disponible",
    );

    // The cashier reviews the line down to the availability; checkout opens.
    const quantity = screen.getByRole<HTMLInputElement>("textbox", { name: "Cantidad" });
    await userEvent.clear(quantity);
    await userEvent.type(quantity, "2");
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));

    expect(await screen.findByRole("button", { name: "Confirmar pago" })).toBeTruthy();
  });

  it("blocks the finance confirmation while a line exceeds the availability", async () => {
    await resumeIntoShortage();
    await userEvent.click(screen.getByRole("button", { name: /sin cliente/i }));
    await userEvent.click(screen.getByText("Ana Perez"));

    await userEvent.click(screen.getByRole("button", { name: "Financiar" }));

    // The phone drawer's finance action goes through the same gate as this one.
    expect(screen.queryByRole("dialog", { name: "Confirmar venta financiada" })).toBeNull();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
    expect(toastState.error).toHaveBeenCalledWith(
      "Revisa el carrito: hay líneas con más cantidad que la disponible",
    );
  });

  it("keeps the phone cart drawer open when the shortage refuses financing", async () => {
    await resumeIntoShortage();
    const openCartDrawer = async () => {
      await userEvent.click(screen.getByRole("button", { name: /ver carrito/i }));
      return screen.findByRole("dialog", { name: "Carrito de compras" });
    };

    // Pick a customer in the drawer, which closes it, then reopen it.
    const drawer = await openCartDrawer();
    await userEvent.click(
      within(drawer).getByRole("button", { name: /sin cliente/i }),
    );
    await userEvent.click(screen.getByText("Ana Perez"));
    const reopened = await openCartDrawer();

    await userEvent.click(
      within(reopened).getByRole("button", { name: "Financiar" }),
    );

    expect(toastState.error).toHaveBeenCalledWith(
      "Revisa el carrito: hay líneas con más cantidad que la disponible",
    );
    // The same guard, and the drawer stays where the cashier can fix the quantity.
    expect(screen.queryByRole("dialog", { name: "Confirmar venta financiada" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Carrito de compras" })).not.toBeNull();
  });

  it.each(["missing site row", "deleted product"])(
    "allows removing a permanently unavailable line without losing the draft's other lines: %s",
    async (absence) => {
      const removed = makeProduct("removed", "Producto sin saldo", { salePrice: 1000 });
      const healthy = makeProduct("healthy", "Producto disponible", { salePrice: 2000 });
      const draft = pausedSaleWith(removed, 2);
      draft.cart.push(pausedSaleWith(healthy, 1).cart[0]);
      pausedSalesState.list = [draft];
      resumeSaleMock.mockReturnValue(draft);
      apiGetMock.mockImplementation((url: string) => {
        if (url === "/products") return Promise.resolve({ data: { data: [healthy] } });
        if (url.startsWith("/products/removed")) {
          if (absence === "deleted product") {
            return Promise.reject(Object.assign(new Error("Not found"), {
              isAxiosError: true,
              response: { status: 404 },
            }));
          }
          return Promise.resolve(url.endsWith("/stock-by-site")
            ? { data: [siteStockRow("site-b", 10)] }
            : { data: removed });
        }
        return Promise.resolve(url.endsWith("/stock-by-site")
          ? { data: [siteStockRow("site-a", 2)] }
          : { data: healthy });
      });
      renderWithProducts([healthy]);
      await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
      await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

      const remove = await screen.findByRole("button", { name: "Eliminar Producto sin saldo" });
      expect(deletePausedSaleMock).toHaveBeenCalledWith("paused-reserved");
      expect(toastState.warning).toHaveBeenCalledWith(
        "La disponibilidad cambió desde que pausaste la venta",
        { description: "Producto sin saldo: 0 disponibles de 2 Revisa el carrito antes de cobrar." },
      );
      const checkout = screen.getByRole("button", { name: /finalizar venta/i });
      await userEvent.click(checkout);
      expect(screen.queryByRole("button", { name: "Confirmar pago" })).toBeNull();
      expect(createSaleMutateMock).not.toHaveBeenCalled();

      await userEvent.click(remove);
      expect(screen.getByRole("button", { name: "Eliminar Producto disponible" })).toBeTruthy();
      expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(2000));
      await userEvent.click(checkout);
      expect(await screen.findByRole("button", { name: "Confirmar pago" })).toBeTruthy();
    },
  );

  it("keeps the draft and lets the resume retry when the site balance is unavailable", async () => {
    const pausedProduct = makeProduct("paused", "Producto Pausado", { salePrice: 1000 });
    const draft = pausedSaleWith(pausedProduct, 2);
    pausedSalesState.list = [draft];
    resumeSaleMock.mockReturnValue(draft);
    let siteReads = 0;
    apiGetMock.mockImplementation((url: unknown) => {
      if (typeof url === "string" && url.endsWith("/stock-by-site")) {
        siteReads += 1;
        return siteReads === 1
          ? Promise.reject(new Error("site read failed"))
          : Promise.resolve({ data: [siteStockRow("site-a", 2)] });
      }
      return Promise.resolve({ data: { ...pausedProduct, stock: 10, availableStock: 10 } });
    });
    renderWithProducts([makeProduct("base", "Producto Base")]);

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    // Never the organization aggregate, and never a dropped draft: the operator retries.
    await waitFor(() => {
      expect(toastState.error).toHaveBeenCalledWith(
        "No se pudo confirmar la disponibilidad en esta sede. Intenta reanudar la venta de nuevo.",
      );
    });
    expect(deletePausedSaleMock).not.toHaveBeenCalled();
    expect(screen.queryByText("1 en carrito")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Cantidad" })).toHaveValue("2");
    });
    expect(deletePausedSaleMock).toHaveBeenCalledWith("paused-reserved");
  });
});

describe("POS cart financing (pos-loan-initiation)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pausedSalesState.list = [];
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.list = [];
  });

  function renderWithProducts(list: Product[]) {
    useProductsMock.mockReturnValue({
      data: { data: list, meta: { total: list.length, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  const financeAction = () => screen.getByRole("button", { name: /financiar/i });
  const confirmFinance = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Financiar venta" }));
  };
  const cancelFinance = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  };
  const dismissFinance = async () => {
    await userEvent.click(screen.getByTestId("confirm-backdrop"));
  };
  const confirmMessage = () => screen.getByTestId("confirm-message").textContent ?? "";

  async function selectAnaPerez() {
    await userEvent.click(screen.getByRole("button", { name: /sin cliente/i }));
    await userEvent.click(screen.getByText("Ana Perez"));
  }

  /** Seed the sale-wide discount through the only existing POS path: resuming a paused cart. */
  function seedPausedCart(product: Product, discountAmount: number) {
    const paused = {
      id: "paused-finance",
      customerId: "",
      discountAmount,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [
        {
          productId: product.id,
          product,
          quantity: 1,
          unitPrice: product.salePrice,
          originalUnitPrice: product.salePrice,
          discountAmount: 0,
          availableStock: 10,
        },
      ],
    };
    pausedSalesState.list = [paused];
    resumeSaleMock.mockReturnValue(paused);
    mockResumeReads(product);
  }

  async function resumePausedCart() {
    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
    await waitFor(() => {
      expect(screen.getByTestId("line-unit-price")).toBeTruthy();
      expect(screen.getByText("Descuento")).toBeTruthy();
    });
  }

  function initiation() {
    return {
      intentId: "intent-1",
      loanId: "loan-1",
      organizationId: "org-1",
      customerId: "customer-1",
      agreedCustomerTotal: "12345.00",
      quoteSnapshot: {},
    };
  }

  it("renders a financing action next to checkout, disabled until a cart and customer exist", async () => {
    renderWithProducts([makeProduct("p1", "Producto Financiado", { salePrice: 50000 })]);

    expect(financeAction()).toBeDisabled();
    expect(screen.getByRole("button", { name: /finalizar venta/i })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Producto Financiado" }));
    expect(financeAction()).toBeDisabled();

    await selectAnaPerez();
    expect(financeAction()).not.toBeDisabled();
  });

  it("opens a confirmation naming the customer and the amount to finance instead of initiating immediately", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());

    // Nothing is initiated until the cashier confirms the debt.
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
    // The confirm button reads like an action, not like a dismissal.
    expect(screen.getByRole("button", { name: "Financiar venta" })).toBeTruthy();
    const message = confirmMessage();
    expect(message).toContain("Ana Perez");
    // Pre-server figure: the client-computed amount to finance, not the agreed total.
    expect(message).toContain(formatCurrency(45000));
    expect(message).toContain("Monto a financiar");
  });

  it("cancelling the confirmation leaves the cart, the customer and the discount untouched and never calls the mutation", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await cancelFinance();

    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Financiar venta" })).toBeNull();
    expect(screen.getByTestId("line-unit-price")).toBeTruthy();
    expect(screen.getByRole("button", { name: /ana perez/i })).toBeTruthy();
    expect(screen.getByText("Descuento")).toBeTruthy();
  });

  it("does not initiate financing if the cashier's site is revoked before confirmation", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    seedPausedCart(product, 5000);
    siteState.refetch.mockResolvedValueOnce({
      data: { locations: [], checkoutLocationId: null },
      isError: false,
    });
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();
    await userEvent.click(financeAction());
    await confirmFinance();
    expect(siteState.refetch).toHaveBeenCalled();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
  });

  it("dismissing the confirmation does not consume the request key, and a later confirm uses one generated key", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    createPosLoanMutateMock.mockResolvedValue(initiation());
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await dismissFinance();
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    const key = (createPosLoanMutateMock.mock.calls[0]?.[0] as { requestKey: string })
      .requestKey;
    expect(typeof key).toBe("string");
    expect(key.length).toBeGreaterThan(0);
  });

  it("initiates with the cart items, the selected customer, the global discount and a generated requestKey, surfacing the server total", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    createPosLoanMutateMock.mockResolvedValue(initiation());
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    expect(createPosLoanMutateMock).not.toHaveBeenCalled();
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    const payload = createPosLoanMutateMock.mock.calls[0]?.[0] as {
      customerId: string;
      requestKey: string;
      discountAmount: number;
      items: Array<Record<string, unknown>>;
    };
    expect(payload.customerId).toBe("customer-1");
    expect(typeof payload.requestKey).toBe("string");
    expect(payload.requestKey.length).toBeGreaterThan(0);
    expect(payload.discountAmount).toBe(5000);
    expect(payload.items).toEqual([{ productId: "p1", quantity: 1, discountAmount: 0 }]);
    expect(payload.items[0]).not.toHaveProperty("unitPrice");

    // The surfaced money must be the server agreed total, never the client-computed 45000.
    // It leaves as a toast: no panel stays pinned to the cart.
    await waitFor(() =>
      expect(toastState.success).toHaveBeenCalledWith(
        expect.stringContaining(formatCurrency(12345)),
      ),
    );
    expect(screen.queryByText("Venta financiada iniciada")).toBeNull();
  });

  it("reuses the request key on a failed retry and clears the cart, customer and discount only after success", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    createPosLoanMutateMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(initiation());
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    // A failed attempt must not clear the cart, the customer or the discount.
    expect(screen.getByTestId("line-unit-price")).toBeTruthy();
    expect(screen.getByRole("button", { name: /ana perez/i })).toBeTruthy();
    expect(screen.getByText("Descuento")).toBeTruthy();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(2));

    const keys = createPosLoanMutateMock.mock.calls.map(
      (call) => (call[0] as { requestKey: string }).requestKey,
    );
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0].length).toBeGreaterThan(0);

    await waitFor(() => expect(screen.getByText("Carrito vacío")).toBeTruthy());
    expect(screen.queryByTestId("line-unit-price")).toBeNull();
    expect(screen.getByRole("button", { name: /sin cliente/i })).toBeTruthy();
    expect(screen.queryByText("Descuento")).toBeNull();
  });

  it("mints a new request key when the payload changes after a failed attempt", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    const extra = makeProduct("p2", "Producto Extra", { salePrice: 10000 });
    createPosLoanMutateMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(initiation());
    seedPausedCart(product, 5000);
    renderWithProducts([product, extra]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    // The cashier edits the cart before retrying: the failed key no longer
    // describes the request, so it must not be reused for the new payload.
    await userEvent.click(screen.getByRole("button", { name: "Producto Extra" }));

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(2));

    const keys = createPosLoanMutateMock.mock.calls.map(
      (call) => (call[0] as { requestKey: string }).requestKey,
    );
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("keeps the confirmation open and the normal checkout closed while the initiation is pending", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    let resolveInitiation: (value: ReturnType<typeof initiation>) => void = () => {};
    createPosLoanMutateMock.mockReturnValue(
      new Promise((resolve) => {
        resolveInitiation = resolve;
      }),
    );
    seedPausedCart(product, 5000);
    renderWithProducts([product]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    // The backdrop does not abandon a pending debt: the confirmation stays.
    await dismissFinance();
    expect(screen.getByRole("button", { name: "Financiar venta" })).toBeTruthy();
    // The ordinary checkout cannot start a second sale for the same cart.
    expect(screen.getByRole("button", { name: /finalizar venta/i })).toBeDisabled();

    resolveInitiation(initiation());
    await waitFor(() => expect(screen.getByText("Carrito vacío")).toBeTruthy());
  });

  it("locks the cart while the initiation is pending so the financed payload cannot drift", async () => {
    const product = makeProduct("p1", "Producto Financiado", { salePrice: 50000 });
    const extra = makeProduct("p2", "Producto Extra", { salePrice: 10000 });
    let resolveInitiation: (value: ReturnType<typeof initiation>) => void = () => {};
    createPosLoanMutateMock.mockReturnValue(
      new Promise((resolve) => {
        resolveInitiation = resolve;
      }),
    );
    seedPausedCart(product, 5000);
    renderWithProducts([product, extra]);
    await resumePausedCart();
    await selectAnaPerez();

    await userEvent.click(financeAction());
    await confirmFinance();
    await waitFor(() => expect(createPosLoanMutateMock).toHaveBeenCalledTimes(1));

    // The financed payload owns the cart until the server answers.
    await userEvent.click(screen.getByRole("button", { name: "Producto Extra" }));
    expect(screen.getAllByTestId("line-unit-price")).toHaveLength(1);

    resolveInitiation(initiation());
    await waitFor(() => expect(screen.getByText("Carrito vacío")).toBeTruthy());
  });
});

describe("POS paused sale removal (inline confirm)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pausedSalesState.list = [];
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.list = [];
  });

  function pausedSale(product: Product) {
    return {
      id: "paused-1",
      customerName: "Ana Perez",
      customerId: "customer-1",
      discountAmount: 0,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [
        {
          productId: product.id,
          product,
          quantity: 1,
          unitPrice: product.salePrice,
          originalUnitPrice: product.salePrice,
          discountAmount: 0,
          availableStock: 10,
        },
      ],
    };
  }

  function renderWithPausedSale() {
    const product = makeProduct("p1", "Producto Pausado", { salePrice: 1000 });
    pausedSalesState.list = [pausedSale(product)];
    useProductsMock.mockReturnValue({
      data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);
    return product;
  }

  const openPausedSales = () =>
    userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));

  it("deletes a paused sale only after the row's own confirm, with no dialog", async () => {
    renderWithPausedSale();
    await openPausedSales();

    await userEvent.click(
      screen.getByRole("button", { name: "Eliminar venta pausada de Ana Perez" }),
    );

    // The first activation only arms the row control: the draft is still there.
    expect(deletePausedSaleMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "¿Eliminar?" }));

    expect(deletePausedSaleMock).toHaveBeenCalledTimes(1);
    expect(deletePausedSaleMock).toHaveBeenCalledWith("paused-1");
    expect(toastState.success).toHaveBeenCalledWith("Venta pausada eliminada");
  });

  it("cancelling the inline confirm leaves the paused sale untouched", async () => {
    renderWithPausedSale();
    await openPausedSales();

    await userEvent.click(
      screen.getByRole("button", { name: "Eliminar venta pausada de Ana Perez" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(deletePausedSaleMock).not.toHaveBeenCalled();
    expect(toastState.success).not.toHaveBeenCalledWith("Venta pausada eliminada");
    // Back to the idle control, the row still offers both actions.
    expect(
      screen.getByRole("button", { name: "Eliminar venta pausada de Ana Perez" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reanudar" })).toBeTruthy();
  });

  it("removes the source draft only after the resumed cart is restored", async () => {
    const product = renderWithPausedSale();
    resumeSaleMock.mockReturnValue(pausedSale(product));
    mockResumeReads(product);
    await openPausedSales();

    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    await waitFor(() => {
      expect(screen.getByTestId("line-unit-price")).toBeTruthy();
    });
    expect(deletePausedSaleMock).toHaveBeenCalledWith("paused-1");
  });
});

describe("POS paused sale resume keeps the live cart (S8)", () => {
  // Scope tuple the page derives: [userId, organizationId, siteId].
  const DRAFT_KEY = `pos_paused_sales:${JSON.stringify(["user-a", "org-a", "site-a"])}`;
  const RESUME_BLOCKED_MESSAGE =
    "Pausa o vacía el carrito actual antes de reanudar una venta";

  beforeEach(() => {
    vi.clearAllMocks();
    pausedSalesState.list = [];
    // The real hook owns the drafts here: the bug deleted the stored draft, and
    // a mocked hook could not show that deletion at all.
    pausedSalesState.real = true;
    localStorage.removeItem(DRAFT_KEY);
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.real = false;
    localStorage.removeItem(DRAFT_KEY);
  });

  function draftOf(product: Product) {
    return {
      id: "paused-live-guard",
      customerId: "",
      // A draft-level discount: applying the draft to the live cart would
      // change its total even when the lines were not replaced.
      discountAmount: 500,
      pausedAt: "2026-08-25T10:00:00.000Z",
      cart: [
        {
          productId: product.id,
          product,
          quantity: 1,
          unitPrice: product.salePrice,
          originalUnitPrice: product.salePrice,
          discountAmount: 0,
          availableStock: 10,
        },
      ],
    };
  }

  function renderWithProducts(list: Product[]) {
    useProductsMock.mockReturnValue({
      data: { data: list, meta: { total: list.length, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    return render(<POSPage />);
  }

  it("refuses to resume over a live cart and keeps that cart and the draft", async () => {
    const liveProduct = makeProduct("live-1", "Producto en curso", { salePrice: 1000 });
    const pausedProduct = makeProduct("paused-guard", "Producto Pausado", { salePrice: 7000 });
    const draft = draftOf(pausedProduct);
    localStorage.setItem(DRAFT_KEY, JSON.stringify([draft]));
    // Both resume reads would succeed: the guard must prevent the cart write,
    // not rely on a failing product or site request.
    mockResumeReads(pausedProduct);

    renderWithProducts([liveProduct]);
    await userEvent.click(screen.getByRole("button", { name: "Producto en curso" }));
    expect(screen.getByText("1 en carrito")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    // The live cart still holds exactly its own line, at its own total: the
    // draft's line and its discount never reached it.
    expect(screen.getAllByTestId("line-unit-price")).toHaveLength(1);
    expect(screen.getByTestId("line-unit-price").textContent).toContain(
      formatCurrency(1000),
    );
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(1000));
    // The draft is still stored for this scope…
    expect(localStorage.getItem(DRAFT_KEY)).toBe(JSON.stringify([draft]));
    // …the refusal comes before any repricing request leaves the page…
    expect(apiGetMock).not.toHaveBeenCalled();
    // …and the cashier is told what to do first.
    expect(toastState.info).toHaveBeenCalledWith(RESUME_BLOCKED_MESSAGE);
  });

  it("keeps the cart and the draft when a tile tap lands during the awaited repricing", async () => {
    const liveProduct = makeProduct("live-2", "Producto en curso", { salePrice: 1000 });
    const pausedProduct = makeProduct("paused-late", "Producto Pausado", { salePrice: 7000 });
    const draft = draftOf(pausedProduct);
    localStorage.setItem(DRAFT_KEY, JSON.stringify([draft]));

    let resolveProduct!: (value: { data: Product }) => void;
    const response = new Promise<{ data: Product }>((resolve) => { resolveProduct = resolve; });
    apiGetMock.mockImplementationOnce(() => response);

    renderWithProducts([liveProduct]);
    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
    expect(apiGetMock).toHaveBeenCalledWith("/products/paused-late");

    // The repricing waits one request per line, and the grid stays live while it
    // does: this tap is a real cart producer running inside that window.
    await userEvent.click(screen.getByRole("button", { name: "Producto en curso" }));
    expect(screen.getByText("1 en carrito")).toBeTruthy();

    await act(async () => resolveProduct({ data: pausedProduct }));

    // The line the cashier added meanwhile survives the settled repricing…
    expect(screen.getAllByTestId("line-unit-price")).toHaveLength(1);
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(1000));
    // …the draft it came from is still stored…
    expect(localStorage.getItem(DRAFT_KEY)).toBe(JSON.stringify([draft]));
    // …and the second refusal is announced the same way as the first.
    expect(toastState.info).toHaveBeenCalledWith(RESUME_BLOCKED_MESSAGE);
  });

  it("drops the previous cart's undo offer when a resume replaces it", async () => {
    const liveProduct = makeProduct("live-3", "Producto en curso", { salePrice: 1000 });
    const pausedProduct = makeProduct("paused-undo", "Producto Pausado", { salePrice: 7000 });
    const draft = draftOf(pausedProduct);
    localStorage.setItem(DRAFT_KEY, JSON.stringify([draft]));
    mockResumeReads(pausedProduct);

    renderWithProducts([liveProduct]);
    await userEvent.click(screen.getByRole("button", { name: "Producto en curso" }));
    // Emptying the cart by deleting its last line is the documented way into a
    // resume, and it leaves the removal offer open behind it.
    await userEvent.click(
      screen.getByRole("button", { name: "Eliminar Producto en curso" }),
    );
    expect(screen.getByRole("button", { name: "Deshacer" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    await waitFor(() => {
      expect(screen.getByTestId("line-unit-price").textContent).toContain(
        formatCurrency(7000),
      );
    });
    // The offer belonged to the sale that was just replaced, so it is gone…
    expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull();
    expect(screen.queryByText("Producto en curso eliminado")).toBeNull();
    // …and its line cannot be applied into the resumed cart.
    expect(screen.getAllByTestId("line-unit-price")).toHaveLength(1);
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(6500));
  });

  it("keeps the current undo offer when the resume does not complete", async () => {
    const liveProduct = makeProduct("live-4", "Producto en curso", { salePrice: 1000 });
    const pausedProduct = makeProduct("paused-fail", "Producto Pausado", { salePrice: 7000 });
    // This resume dies before it can restore anything: the draft it names is no
    // longer readable, so the page takes its existing error path.
    pausedSalesState.real = false;
    pausedSalesState.list = [draftOf(pausedProduct)];
    resumeSaleMock.mockImplementation(() => {
      throw new Error("Paused sale not found");
    });

    renderWithProducts([liveProduct]);
    await userEvent.click(screen.getByRole("button", { name: "Producto en curso" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Eliminar Producto en curso" }),
    );
    expect(screen.getByRole("button", { name: "Deshacer" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Reanudar" }));
    expect(toastState.error).toHaveBeenCalledWith("Paused sale not found");

    // A resume that restored nothing must not take the current offer away.
    await userEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(screen.getAllByTestId("line-unit-price")).toHaveLength(1);
    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(1000));
  });
});

describe("POS phone layout (S3.3)", () => {
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "matchMedia");
  });

  function stubMatchMedia(matches: boolean) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("p1", "Cafe molido")], meta: { total: 1, totalPages: 1 } },
      isLoading: false,
    });
  });

  function grid() {
    return screen.getByTestId("pos-capacity-area").firstElementChild as HTMLElement;
  }

  it("drops the nested bordered card below lg so the products panel is flat", () => {
    render(<POSPage />);

    const panel = screen.getByTestId("pos-products-panel");
    // No card inside a page: the panel keeps its frame on desktop only.
    expect(panel.className).toContain("rounded-2xl");
    expect(panel.className).toContain("border");
    expect(panel.className).toContain("max-lg:rounded-none");
    expect(panel.className).toContain("max-lg:border-0");
    expect(panel.className).toContain("max-lg:bg-transparent");
  });

  it("fits three product columns on a phone and keeps two-or-more geometry on desktop", () => {
    stubMatchMedia(true);
    render(<POSPage />);

    expect(grid().style.gridTemplateColumns).toContain("104px");
  });

  it("keeps the desktop column floor when the viewport is not a phone", () => {
    stubMatchMedia(false);
    render(<POSPage />);

    expect(grid().style.gridTemplateColumns).toContain("144px");
  });
});

describe("POS add-to-cart haptics (S4.2)", () => {
  // `navigator.vibrate` is Android-only and jsdom never ships it, so each case
  // installs the API the phone would expose and removes it afterwards.
  const vibrate = vi.fn(() => true);

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      writable: true,
      value: vibrate,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("buzzes once when a product tile actually lands in the cart", async () => {
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("1", "Producto Base")],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Producto Base" }));

    expect(screen.getByText("1 en carrito")).toBeTruthy();
    expect(vibrate).toHaveBeenCalledExactlyOnceWith(HAPTIC_PATTERNS.tap);
  });

  it("stays silent when the add is rejected because the line already holds all the stock", async () => {
    // One unit on hand: the first tap takes it, the second one is the reject.
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("1", "Producto Base", { stock: 1 })],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      },
      isLoading: false,
      isFetching: false,
    });

    render(<POSPage />);

    const tile = screen.getByRole("button", { name: "Producto Base" });
    await userEvent.click(tile);
    expect(vibrate).toHaveBeenCalledExactlyOnceWith(HAPTIC_PATTERNS.tap);

    vibrate.mockClear();
    await userEvent.click(tile);

    // The cart did not move, so nothing may buzz.
    expect(screen.getByDisplayValue("1")).toBeTruthy();
    expect(vibrate).not.toHaveBeenCalled();
  });
});

// The scanner field is what a USB/Bluetooth barcode reader types into, so a
// desktop POS focuses it as soon as the page is ready. On a phone that same
// focus pops the software keyboard over the product grid, which is exactly the
// thing the app must not do by itself.
describe("POS search autofocus follows the pointer", () => {
  const SEARCH_PLACEHOLDER = "Escanear o buscar por nombre, SKU o código...";

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "matchMedia");
    authState.loading = false;
    inputMountState.delayMs = 0;
    vi.restoreAllMocks();
  });

  // A hard load can end its mount frame before the layout has produced the
  // grid: the page scheduled one frame, that frame found no field, and nothing
  // schedules another. Holding the frames lets each test order that race.
  function holdAnimationFrames() {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    return () => {
      act(() => {
        for (const callback of frames.splice(0)) callback(0);
      });
    };
  }

  function stubMediaQuery(answers: Record<string, boolean>) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: answers[query] ?? false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useProductsMock.mockReturnValue({
      data: {
        data: [makeProduct("p1", "Cafe molido")],
        meta: { total: 1, totalPages: 1 },
      },
      isLoading: false,
    });
  });

  it("keeps the search field focused on a mouse, where the scanner types", async () => {
    stubMediaQuery({ "(pointer: coarse)": false });

    render(<POSPage />);

    await waitFor(() =>
      expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveFocus(),
    );
  });

  it("never opens the keyboard by itself on a touch device", async () => {
    stubMediaQuery({ "(pointer: coarse)": true });

    render(<POSPage />);

    await screen.findByPlaceholderText(SEARCH_PLACEHOLDER);
    // The focus was scheduled on a frame; give it that frame before asserting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  // A hard load mounts the page inside the layout shell, so the effect that
  // hands the scanner its focus runs while the grid — and the field — does not
  // exist yet. The focus has to survive that and land when the field appears.
  it("takes the scanner focus when the grid mounts after the page is ready", async () => {
    stubMediaQuery({ "(pointer: coarse)": false });
    const flushFrames = holdAnimationFrames();
    authState.loading = true;

    const { rerender } = render(<POSPage />);
    expect(screen.queryByPlaceholderText(SEARCH_PLACEHOLDER)).toBeNull();
    // The page's own frame arrives while nothing is mounted to receive it.
    flushFrames();
    expect(screen.queryByPlaceholderText(SEARCH_PLACEHOLDER)).toBeNull();

    authState.loading = false;
    rerender(<POSPage />);

    await waitFor(() =>
      expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveFocus(),
    );
  });

  it("leaves the keyboard closed when the grid mounts late on a touch device", async () => {
    stubMediaQuery({ "(pointer: coarse)": true });
    const flushFrames = holdAnimationFrames();
    authState.loading = true;

    const { rerender } = render(<POSPage />);
    flushFrames();

    authState.loading = false;
    rerender(<POSPage />);

    await screen.findByPlaceholderText(SEARCH_PLACEHOLDER);
    flushFrames();

    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it("does not pull the focus out of a dialog that is open when the scanner mounts", async () => {
    stubMediaQuery({ "(pointer: coarse)": false });
    const flushFrames = holdAnimationFrames();
    // The field itself is late here, so it appears after the reader already
    // opened the customer dialog.
    inputMountState.delayMs = 40;

    render(<POSPage />);
    expect(screen.queryByPlaceholderText(SEARCH_PLACEHOLDER)).toBeNull();
    flushFrames();

    const customerTrigger = screen.getByRole("button", { name: /sin cliente/i });
    await userEvent.click(customerTrigger);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    flushFrames();

    const scanner = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    expect(scanner).not.toHaveFocus();
    expect(customerTrigger).toHaveFocus();
  });

  // Re-focusing the scanner on every render would pull the cursor out of
  // whatever the reader just picked — a filter, a cart field, the search in a
  // dialog. The page answers its own request once and then leaves the focus
  // alone.
  it("keeps the focus where the reader put it when the scanner re-renders", async () => {
    stubMediaQuery({ "(pointer: coarse)": false });

    render(<POSPage />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveFocus(),
    );

    const favorites = screen.getByRole("button", { name: /favoritos/i });
    await userEvent.click(favorites);
    expect(favorites).toHaveFocus();

    // Adds a line to the cart, which re-renders the scanner field with the
    // focus untouched (fireEvent moves no focus, unlike a real click).
    fireEvent.click(screen.getByRole("button", { name: /cafe molido/i }));

    expect(favorites).toHaveFocus();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).not.toHaveFocus();
  });
});

describe("cart quantity after clearing the field (Stepper)", () => {
  let product: Product;
  beforeEach(() => {
    product = makeProduct("probe", "Probe product", { salePrice: 1000, taxRate: 0, stock: 10 });
    vi.clearAllMocks(); resetDynamicChunks();
    createSaleMutateMock.mockResolvedValue(makeSale());
    useProductsMock.mockReturnValue({data: {data: [product], meta: {total: 1, totalPages: 1}}, isLoading: false, isFetching: false});
  });
  afterEach(cleanup);
  async function setup() {
    render(<POSPage />);
    const tile = screen.getByRole("button", {name: product.name});
    await userEvent.click(tile); await userEvent.click(tile); await userEvent.click(tile);
    const qty = screen.getByRole<HTMLInputElement>("textbox", {name: "Cantidad"});
    expect(qty).toHaveValue("3");
    return qty;
  }
  it.each([true, false])("charges one unit after clear; button moves focus: %s", async (movesFocus) => {
    const qty = await setup();
    await userEvent.click(screen.getByRole("button", {name: "Tarjeta"}));
    await userEvent.clear(qty);
    expect(qty).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("button", {name: "Confirmar pago"})).toBeNull();
    const pay = screen.getByRole("button", {name: "Finalizar venta"});
    if (movesFocus) await userEvent.click(pay);
    else fireEvent.click(pay);
    await userEvent.click(await screen.findByRole("button", {name: "Confirmar pago"}));
    expect(createSaleMutateMock.mock.calls.map(([request]) => request.items[0].quantity)).toEqual([1]);
  });
  it("retains the result of a scan started before opening the quantity editor", async () => {
    const qty = await setup();
    let finish!: (p: Product) => void;
    quickSearchMutateMock.mockImplementationOnce(() => new Promise<Product>((resolve) => { finish = resolve; }));
    await userEvent.type(screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código..."), "7701234567890{enter}");
    expect(quickSearchMutateMock).toHaveBeenCalledWith("7701234567890");
    await userEvent.clear(qty);
    await act(async () => finish(product));
    await waitFor(() => expect(qty).toHaveValue("2"));
  });
  it.each(["Aumentar", "Disminuir"])("%s has the same result after clear", async (verb) => {
    const qty = await setup();
    await userEvent.clear(qty);
    const button = screen.getByRole("button", {name: `${verb} cantidad`});
    await userEvent.click(button);
    expect(qty).toHaveValue(verb === "Aumentar" ? "2" : "1");
  });
});

describe("POS payment summary (S33)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDynamicChunks();
    createSaleMutateMock.mockResolvedValue(makeSale());
  });

  afterEach(() => {
    cleanup();
    pausedSalesState.list = [];
    resumeSaleMock.mockReset();
    apiGetMock.mockReset();
  });

  /** The footer's printed rows, label → whole pesos. */
  function footerFigure(label: string) {
    const footer = screen.getByTestId("pos-cart-total").closest<HTMLElement>('[data-testid="pos-summary"]')!;
    const row = within(footer).getByText(label).parentElement!;
    return Number(row.lastElementChild!.textContent!.replace(/[^0-9]/g, ""));
  }

  it("prints figures that add up over a line discount, a sale-wide discount and IVA, and charges as before", async () => {
    // Cents on purpose: 10.005 − 1.500,75 (line) − 100,50 (sale) + IVA 1.596,71.
    const product = makeProduct("taxed", "Producto con IVA", { salePrice: 10005, taxRate: 19 });
    useProductsMock.mockReturnValue({
      data: { data: [product], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    pausedSalesState.list = [
      { id: "draft-s33", cart: [], customerId: "", discountAmount: 100.5, pausedAt: new Date().toISOString(), customerName: "Sin cliente" },
    ];
    resumeSaleMock.mockReturnValue({
      id: "draft-s33",
      customerId: "",
      customerName: "Sin cliente",
      discountAmount: 100.5,
      cart: [
        { productId: product.id, product, quantity: 1, unitPrice: 10005, originalUnitPrice: 10005, discountAmount: 1500.75, availableStock: 10 },
      ],
    });
    mockResumeReads(product);
    render(<POSPage />);

    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(within(screen.getByRole("region", { name: "Ventas pausadas" })).getByRole("button", { name: "Reanudar" }));
    await screen.findByText("1 en carrito");

    expect(screen.getByTestId("pos-cart-total").textContent).toBe(formatCurrency(10000.46));
    // Whole pesos, as the footer prints them: they still add up.
    expect(footerFigure("Subtotal")).toBe(10005);
    expect(footerFigure("Impuestos")).toBe(1597);
    expect(footerFigure("Descuento")).toBe(1602);
    expect(footerFigure("Subtotal") - footerFigure("Descuento") + footerFigure("Impuestos")).toBe(10000);

    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    const figures = JSON.parse((await screen.findByTestId("payment-figures")).textContent!);
    expect(figures).toEqual({ subtotal: 10005, discountTotal: 1601.25, taxAmount: 1596.71, total: 10000.46 });

    await userEvent.click(screen.getByRole("button", { name: "Confirmar pago" }));
    expect(createSaleMutateMock).toHaveBeenCalledWith({
      requestKey: expect.any(String),
      customerId: undefined,
      items: [{ productId: product.id, quantity: 1, expectedUnitPrice: 10005, discountAmount: 1500.75 }],
      discountAmount: 100.5,
      payments: [{ method: "CARD", amount: 10000.46 }],
    });
  });

  async function chargeWith(sale: Sale) {
    createSaleMutateMock.mockResolvedValue(sale);
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Recibo")], meta: { total: 1, page: 1, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Producto Recibo" }));
    await userEvent.click(screen.getByRole("button", { name: /tarjeta/i }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    return screen.findByRole("region", { name: "Venta registrada" });
  }

  it("lists the receipt as divided rows and names a sale without payments", async () => {
    const receipt = await chargeWith({ ...makeSale(), payments: [], amountPaid: 0, change: null });

    const rows = within(receipt).getByText("Método").closest("dl")!;
    expect(rows.className).toContain("divide-y");
    expect(within(receipt).getByText("Método").nextElementSibling!.textContent).toBe("Sin pago");
    expect(within(receipt).queryByText("Transferencia")).toBeNull();
    expect(within(receipt).queryByText("Pagado")).toBeNull();
    expect(within(receipt).queryByText("Cambio")).toBeNull();
    expect(within(receipt).getByText("Comprobante #101")).toBeTruthy();
  });

  it("does not print a change of zero on the receipt", async () => {
    const receipt = await chargeWith(makeSale());

    expect(within(receipt).getByText("Método").nextElementSibling!.textContent).toBe("Tarjeta");
    expect(within(receipt).getByText("Pagado")).toBeTruthy();
    expect(within(receipt).queryByText("Cambio")).toBeNull();
  });
});

describe("POS customer picker (S32)", () => {
  const customer = (id: string, name: string, documentNumber: string) => ({ id, name, documentNumber });
  const newest = [customer("customer-1", "Ana Perez", "123")];
  const older = customer("customer-99", "Zoila Vieja", "999");

  beforeEach(() => {
    vi.clearAllMocks();
    resetDynamicChunks();
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("1", "Producto Cliente")], meta: { total: 1, totalPages: 1 } },
      isLoading: false,
    });
    customersState.answer = (params) => ({
      data: { data: !params?.search ? newest : params.search === "zoi" ? [older] : [] },
    });
  });

  afterEach(() => {
    cleanup();
    customersState.answer = undefined;
  });

  const picker = () => screen.getByRole("region", { name: "Seleccionar cliente" });
  const openPicker = () => userEvent.click(screen.getByRole("button", { name: "Sin cliente" }));
  const searchBox = () => within(picker()).getByRole("searchbox");

  it("searches every customer on the server, debounced, only while open, and keeps the pick", async () => {
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Producto Cliente" }));
    await openPicker();
    await userEvent.type(searchBox(), "zoi");
    expect(customersState.requested).not.toHaveBeenCalledWith({ search: "zoi" });

    await userEvent.click(await within(picker()).findByRole("button", { name: /zoila vieja/i }, { timeout: 2000 }));
    expect(customersState.requested).toHaveBeenCalledWith({ search: "zoi" });
    expect(customersState.requested).not.toHaveBeenCalledWith({ search: "z" });
    // Closed: the next read carries no search, and the newest page omits the pick.
    expect(customersState.requested).toHaveBeenLastCalledWith(undefined);
    expect(screen.getByRole("button", { name: "Zoila Vieja" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    expect((await screen.findByTestId("payment-customer")).textContent).toBe("Zoila Vieja");
  });

  it("restores the customer of a resumed sale even when the list omits them", async () => {
    const product = makeProduct("1", "Producto Cliente");
    pausedSalesState.list = [{ id: "d", cart: [], customerId: "customer-99", discountAmount: 0, pausedAt: new Date().toISOString(), customerName: "Zoila Vieja" }];
    resumeSaleMock.mockReturnValue({
      id: "d", customerId: "customer-99", customerName: "Zoila Vieja", discountAmount: 0,
      cart: [{ productId: "1", product, quantity: 1, unitPrice: 1000, originalUnitPrice: 1000, discountAmount: 0, availableStock: 10 }],
    });
    mockResumeReads(product);
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Reanudar (1)" }));
    await userEvent.click(within(screen.getByRole("region", { name: "Ventas pausadas" })).getByRole("button", { name: "Reanudar" }));

    expect(await screen.findByRole("button", { name: "Zoila Vieja" })).toBeTruthy();
    pausedSalesState.list = [];
  });

  it("picks an option with the keyboard without feeding the scanner", async () => {
    render(<POSPage />);
    await openPicker();
    const option = within(picker()).getByRole("button", { name: /ana perez/i });
    expect(option).toHaveAttribute("aria-pressed", "false");
    option.focus();
    await userEvent.keyboard("{Enter}");

    expect(screen.queryByRole("region", { name: "Seleccionar cliente" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ana Perez" })).toBeTruthy();
    expect(quickSearchMutateMock).not.toHaveBeenCalled();
  });

  it("says a search found nobody and offers to clear it", async () => {
    render(<POSPage />);
    await openPicker();
    await userEvent.type(searchBox(), "nadie");
    expect(await within(picker()).findByText("No encontramos clientes con «nadie»", {}, { timeout: 2000 })).toBeTruthy();

    await userEvent.click(within(picker()).getByRole("button", { name: "Ver todos los clientes" }));
    expect(searchBox()).toHaveValue("");
    expect(within(picker()).getByRole("button", { name: /ana perez/i })).toBeTruthy();
  });

  it("offers a retry when the customers cannot be loaded", async () => {
    const refetch = vi.fn();
    customersState.answer = () => ({ data: undefined, isError: true, refetch });
    render(<POSPage />);
    await openPicker();

    expect(within(picker()).queryByText("No hay clientes registrados")).toBeNull();
    await userEvent.click(within(picker()).getByRole("button", { name: "Reintentar" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});

describe("POS empty and failed lists (S31, S32)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
  });

  afterEach(() => {
    cleanup();
    categoriesState.failed = false;
  });

  it.each([
    ["Mecánica", "No hay productos en esta categoría"],
    ["Servicios", "No hay servicios disponibles"],
  ])("says the %s filter has nothing and offers to clear it", async (option, title) => {
    render(<POSPage />);
    expect(screen.queryByRole("button", { name: /quitar filtros/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Todas las categorías" }));
    await userEvent.click(screen.getByText(option));

    expect(screen.getByText(title)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Quitar filtros" }));
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: undefined, type: undefined }));
    expect(screen.getByText("No hay productos disponibles")).toBeTruthy();
  });

  it("offers to clear a search without results", async () => {
    render(<POSPage />);
    const input = screen.getByPlaceholderText("Escanear o buscar por nombre, SKU o código...");
    await userEvent.type(input, "nada");
    await userEvent.click(await screen.findByRole("button", { name: "Limpiar búsqueda" }, { timeout: 2000 }));

    expect(input).toHaveValue("");
    expect(useProductsMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: undefined }));
  });

  it("says the categories failed and retries them", async () => {
    categoriesState.failed = true;
    render(<POSPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("No se pudieron cargar las categorías");
    await userEvent.click(within(alert).getByRole("button", { name: "Reintentar" }));
    expect(categoriesState.refetch).toHaveBeenCalledOnce();
  });
});

describe("POS compact header (S32)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useProductsMock.mockReturnValue({ data: { data: [], meta: { total: 0, totalPages: 1 } }, isLoading: false });
  });

  afterEach(() => {
    cleanup();
    siteState.data.locations[0].cashRegisters = [];
  });

  it("puts the title, the site and the register on one row, visible on a phone", () => {
    siteState.data.locations[0].cashRegisters = [
      { id: "r1", name: "Caja Uno", isDefault: true },
      { id: "r2", name: "Caja Dos", isDefault: false },
    ];
    render(<POSPage />);

    const row = screen.getByRole("heading", { name: "Productos" }).parentElement!;
    expect(within(row).getByText("Sede principal")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Caja Uno" })).toBeTruthy();
    expect(row.className).not.toContain("max-lg:hidden");
  });

  it("marks the pressed favorites filter as a selection, not a status", async () => {
    render(<POSPage />);
    const favorites = screen.getByRole("button", { name: /favoritos/i });
    await userEvent.click(favorites);

    expect(favorites).toHaveAttribute("aria-pressed", "true");
    expect(favorites.className).toContain("bg-primary/10");
    expect(favorites.className).not.toContain("success");
  });

  it("keeps the cart title clear of its buttons in the narrow cart", () => {
    render(<POSPage />);

    const title = screen.getByRole("heading", { name: "Carrito" }).parentElement!;
    expect(title.className).toContain("shrink-0");
    for (const name of ["Reanudar (0)", "Pausar"]) {
      expect(screen.getByRole("button", { name }).querySelector("svg")!.getAttribute("class"))
        .toContain("@max-[20rem]:hidden");
    }
  });
});

describe("POS under a session that cannot send (S52)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDynamicChunks();
    siteState.refetch.mockReset();
  });

  afterEach(() => {
    cleanup();
    resetSessionChanged();
    siteState.isError = false;
  });

  async function confirmCardSale() {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("s52", "Producto S52")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Producto S52" }));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
  }

  it("does not call a sale that never left uncertain", async () => {
    // The refusal as the real client raises it: no token, so nothing is sent.
    const { ApiClient } = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
    const refusal = await new ApiClient()
      .post("/sales", {}, { posScope: { userId: "user-a", organizationId: "org-a" } })
      .catch((error: unknown) => error);
    createSaleMutateMock.mockRejectedValueOnce(refusal);

    await confirmCardSale();

    await waitFor(() => expect(toastState.error).toHaveBeenCalled());
    expect(toastState.error.mock.calls).toEqual([
      ["La sesión cambió de usuario u organización; no se envió la solicitud del punto de venta."],
    ]);
  });

  it("leaves the message to the session notice when the site check finds another person", async () => {
    siteState.refetch.mockImplementation(() => {
      markSessionChanged();
      return { data: siteState.data, isError: true };
    });

    await confirmCardSale();

    await waitFor(() => expect(hasSessionChanged()).toBe(true));
    await act(async () => {});
    expect(toastState.error).not.toHaveBeenCalled();
    expect(createSaleMutateMock).not.toHaveBeenCalled();
  });
});

describe("POS retry of an unconfirmed sale under another person (S52)", () => {
  beforeEach(() => { vi.clearAllMocks(); resetDynamicChunks(); siteState.refetch.mockReset(); });
  afterEach(() => { cleanup(); resetSessionChanged(); siteState.isError = false; });

  it("still says a sale that did leave is unconfirmed when its reply is lost", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("p52", "Producto P52")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false, isFetching: false,
    });
    createSaleMutateMock.mockImplementationOnce(async () => {
      // Another request found the other person while this one was on its way.
      markSessionChanged();
      throw new Error("network");
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Producto P52" }));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    await waitFor(() =>
      expect(toastState.error).toHaveBeenCalledWith(expect.stringContaining("No se pudo confirmar el cobro")),
    );
  });

  it("answers with the session message, not with an unconfirmed payment", async () => {
    useProductsMock.mockReturnValue({
      data: { data: [makeProduct("p52", "Producto P52")], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } },
      isLoading: false, isFetching: false,
    });
    const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
    const client = new actual.ApiClient();
    createSaleMutateMock.mockRejectedValueOnce(new Error("network")).mockImplementationOnce(async () => {
      markSessionChanged();
      return client.post("/sales", {});
    });
    render(<POSPage />);
    await userEvent.click(screen.getByRole("button", { name: "Producto P52" }));
    await userEvent.click(screen.getByRole("button", { name: "Tarjeta" }));
    await userEvent.click(screen.getByRole("button", { name: /finalizar venta/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirmar pago" }));
    await waitFor(() => expect(toastState.error).toHaveBeenCalledTimes(1));
    toastState.error.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Confirmar pago" }));
    await waitFor(() => expect(toastState.error).toHaveBeenCalled());
    expect(toastState.error.mock.calls).toEqual([[actual.SESSION_CHANGED_MESSAGE]]);
  });
});
