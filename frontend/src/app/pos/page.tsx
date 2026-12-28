"use client";

import { isAxiosError } from "axios";
import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useProducts, useQuickSearchProduct } from "@/hooks/useProducts";
import { useCategories } from "@/hooks/useCategories";
import { useCustomers } from "@/hooks/useCustomers";
import { useCreateSale } from "@/hooks/useSales";
import { useCreatePosLoan } from "@/hooks/useLoans";
import { usePausedSales } from "@/hooks/usePausedSales";
import {
  downloadReceiptPdf,
  openReceiptPdf,
} from "@/hooks/useReceipt";
import { Input } from "@/components/ui/Input";
import { SearchField } from "@/components/ui/SearchField";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pagination } from "@/components/ui/Pagination";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingState } from "@/components/ui/LoadingState";
import { DynamicFallback } from "@/components/ui/DynamicFallback";
import { prefetchOnIdle } from "@/lib/prefetch";
import { shouldAutoFocusTextInput } from "@/lib/input-focus";
import { useCartUndo } from "@/hooks/useCartUndo";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import dynamic from "next/dynamic";
import { FinanceRow, PaymentMethodCards } from "@/components/pos/PaymentMethodCards";
import { PausedSalesModal } from "@/components/pos/PausedSalesModal";
import { CartLine } from "@/components/pos/CartLine";
import { DiscountModal } from "@/components/pos/DiscountModal";
import { MobileCartFloatingBar } from "@/components/pos/MobileCartFloatingBar";
import { ProductCard } from "@/components/products/ProductCard";
import {
  Search,
  Star,
  ShoppingCart,
  Printer,
  FileDown,
  Package,
  Pause,
  Play,
  User,
  Wrench,
  Store,
  ArrowLeftRight,
  Wallet,
} from "lucide-react";
import { cn, formatCurrency, safeGetItem, safeSetItem } from "@/lib/utils";
import { toCheckoutCents } from "@/lib/pos-checkout-money";
import { realTenders } from "@/components/pos/tenders";
import { haptic } from "@/lib/haptics";
import { scanSound } from "@/lib/scan-sound";
import { sellableStock, tracksStock } from "@/lib/product-type";
import type { CartItem, Product, Sale } from "@/types";
import type { ProductSiteStock } from "@/hooks/useProductStock";
import { useToast } from "@/contexts/ToastContext";
import { useAuth } from "@/contexts/AuthContext";
import { hasAnyRole } from "@/lib/auth";
import { api, getApiErrorDetails, getApiErrorMessage, SESSION_CHANGED_CODE } from "@/lib/api";
import { hasSessionChanged } from "@/lib/session";
import {
  guardOrganizationScopeChange,
  readOrganizationScope,
} from "@/lib/organizationScope";
import { usePosOrganizationScope } from "@/hooks/usePosSiteContext";
import { PosSiteGate, type PosCheckoutSite } from "./PosSiteGate";

import { useMediaQuery } from "@/hooks/useEffectiveViewMode";
import {
  observePOSGrid,
  POS_GRID_ROW_CLASSES,
  POS_PHONE_QUERY,
  posGridTemplateColumns,
} from "./pos-layout";

// S1 code splitting (#98): the payment modal and mobile cart drawer are the
// heaviest POS-only components; they load as separate chunks on first open
// and are prefetched once the browser is idle after mount.
const loadPaymentConfirmationModal = () =>
  import("@/components/pos/PaymentConfirmationModal").then((m) => ({
    default: m.PaymentConfirmationModal,
  }));
const loadMobileCartDrawer = () =>
  import("@/components/pos/MobileCartDrawer").then((m) => ({
    default: m.MobileCartDrawer,
  }));

const PaymentConfirmationModal = dynamic(loadPaymentConfirmationModal, {
  loading: () => <DynamicFallback />,
});
const MobileCartDrawer = dynamic(loadMobileCartDrawer, {
  loading: () => <DynamicFallback />,
});

// Resuming a paused draft used to replace the lines of a live cart and delete
// the draft it came from, so the cashier lost both. The cart they are working on
// wins: the resume answers with this instead, before any repricing request and
// again if the cart gained a line while those requests were in flight.
const RESUME_NEEDS_EMPTY_CART =
  "Pausa o vacía el carrito actual antes de reanudar una venta";

/**
 * The price the SERVER would charge for this line: the promotion-aware
 * `effectiveSalePrice` when one is active, otherwise the list price. This is
 * the same value `SalesService.create` derives, so a line flagged here is
 * exactly the line the server treats as an override (and audits).
 */
function cartItemServerUnitPrice(item: CartItem): number | null {
  const listPrice = Number(item.product?.salePrice);
  if (!Number.isFinite(listPrice)) return null;
  const effective = item.product?.effectiveSalePrice;
  return typeof effective === "number" && Number.isFinite(effective)
    ? effective
    : listPrice;
}

/**
 * True when the line's price differs from the server-derived price — i.e. a
 * manual override rather than a promotion. Mirrors the backend's 0.01
 * tolerance so the cart never flags noise the API would consider a match.
 */
function cartItemPriceOverride(
  item: CartItem,
): { serverUnitPrice: number } | null {
  const serverUnitPrice = cartItemServerUnitPrice(item);
  if (serverUnitPrice === null) return null;
  const lineUnitPrice = Number(item.unitPrice);
  if (!Number.isFinite(lineUnitPrice)) return null;
  return Math.abs(lineUnitPrice - serverUnitPrice) > 0.01
    ? { serverUnitPrice }
    : null;
}

/**
 * One add, applied purely: every way the cart can absorb a tap — append a new
 * line, raise an existing one, or refuse it because the stock is gone or the
 * line already holds all of it — decided in one place.
 *
 * It returns `changed` alongside the cart because the answer decides two things
 * that must never disagree: the state, and the tap haptic (S4.2). A refused add
 * buzzes like a success if the caller has to re-derive the outcome itself.
 */
function addCartLine(
  cart: CartItem[],
  product: Product,
  quantity: number,
): { cart: CartItem[]; changed: boolean } {
  // The server's availability, not the shelf count: reserved units cannot leave.
  const stock = sellableStock(product);
  if (stock <= 0) return { cart, changed: false };

  const existing = cart.find((item) => item.productId === product.id);
  if (existing) {
    // Cap at available stock — silently ignore if already at max
    if (existing.quantity >= stock) return { cart, changed: false };
    const newQty = Math.min(existing.quantity + quantity, stock);
    const discountAmount = existing.discountPercent
      ? Math.min(
          (existing.unitPrice * newQty * existing.discountPercent) / 100,
          existing.unitPrice * newQty,
        )
      : Math.min(existing.discountAmount, existing.unitPrice * newQty);
    return {
      cart: cart.map((item) =>
        item.productId === product.id
          ? { ...item, quantity: newQty, discountAmount }
          : item,
      ),
      changed: true,
    };
  }

  return {
    cart: [
      ...cart,
      {
        productId: product.id,
        product,
        quantity: Math.min(quantity, stock),
        // Promotional price wins when present; list price stays snapshotted
        // as originalUnitPrice so the cart can strike it through. Prices are
        // normalized to numbers because salePrice can arrive as a Decimal
        // string over HTTP while effectiveSalePrice is a number.
        unitPrice: Number(product.effectiveSalePrice ?? product.salePrice),
        originalUnitPrice: Number(product.salePrice),
        discountAmount: 0,
        availableStock: stock,
      },
    ],
    changed: true,
  };
}

const PAYMENT_METHOD_LABELS = {
  CASH: "Efectivo",
  CARD: "Tarjeta",
  TRANSFER: "Transferencia",
} as const;

/** A sale with nothing collected has no method to name. */
function receiptMethodLabel(sale: Sale): string {
  const [first, ...rest] = sale.payments ?? [];
  if (!first) return "Sin pago";
  return rest.length > 0 ? "Mixto" : PAYMENT_METHOD_LABELS[first.method];
}

interface PaymentMethod {
  type: "CASH" | "CARD" | "TRANSFER";
  amount: number;
}

interface QueuedScan {
  code: string;
  quantity: number;
  /** The reader's scans are also answered with a toast and a sound; typed ones only inline. */
  fromReader: boolean;
}

interface ScanFeedback {
  tone: "idle" | "success" | "warning" | "error";
  message: string;
}

const FAVORITE_PRODUCTS_KEY = "pos_favorite_product_ids";
const SERVICE_FILTER_VALUE = "__SERVICE__";
const DEFAULT_SCAN_FEEDBACK: ScanFeedback = { tone: "idle", message: "" };

/** `3*` before a code asks for three units at once. */
const QUANTITY_PREFIX = /^([1-9]\d{0,3})\*/;

function splitQuantity(value: string): { quantity: number; code: string } {
  const trimmed = value.trim();
  const prefix = QUANTITY_PREFIX.exec(trimmed);
  return prefix
    ? { quantity: Number(prefix[1]), code: trimmed.slice(prefix[0].length).trim() }
    : { quantity: 1, code: trimmed };
}

/**
 * Heuristic (unified "doble intención" field) to tell a real barcode/SKU code
 * being scanned from free-text browsing. An exact barcode/SKU lookup only
 * surfaces the "not found" error when the value actually looks like a compact
 * code: no whitespace and at most 64 chars. Anything with spaces or longer is
 * treated as browse intent, so a failed exact lookup silently keeps the grid
 * filtered by the (already-run) debounced contains search.
 */
function isCompactCode(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 64 && !/\s/.test(trimmed);
}

export default function POSPage() {
  const { user, loading } = useAuth();
  const adminOrganization = usePosOrganizationScope(
    Boolean(user?.isSuperAdmin),
  );
  const organizationId = user?.isSuperAdmin
    ? adminOrganization
    : user?.organizationId;

  return (
    <DashboardLayout>
      {!loading &&
        user &&
        (organizationId ? (
          <PosSiteGate
            key={JSON.stringify([user.id, organizationId])}
            userId={user.id}
            organizationId={organizationId}
          >
            {(site, scope) => (
              <POSWorkspace
                key={scope}
                scope={scope}
                site={site}
                organizationId={organizationId}
              />
            )}
          </PosSiteGate>
        ) : (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Selecciona una organización para usar el punto de venta.
          </p>
        ))}
    </DashboardLayout>
  );
}

function POSWorkspace({
  scope,
  site,
  organizationId,
}: {
  scope: string;
  site: PosCheckoutSite;
  organizationId: string;
}) {
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The site the gate verified for this workspace: the catalogue, the search
  // and the scanner read its balance instead of the organization aggregate.
  const activeSiteId = site.id;

  const toast = useToast();
  const { user, loading: authLoading } = useAuth();
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(1);
  const capacityRef = useRef(1);
  const capacityAreaRef = useRef<HTMLDivElement>(null);
  const productGridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // DashboardLayout withholds the grid during auth restore; attach only once
    // its DOM is mounted, and detach if loading hides it again.
    if (authLoading || !site.available) return;
    const area = capacityAreaRef.current;
    const grid = productGridRef.current;
    if (!area || !grid) return;
    return observePOSGrid(area, grid, (capacity) => {
      if (capacityRef.current === capacity) return;
      capacityRef.current = capacity;
      setPageSize(capacity);
      setCurrentPage(1);
    });
  }, [authLoading, site.available]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scannerInputRef = useRef<HTMLInputElement | null>(null);
  const finishSaleButtonRef = useRef<HTMLButtonElement>(null);
  // A scanner focus the page asked for and has not delivered yet: on a hard
  // load the shell can render the page before its grid exists.
  const scannerFocusPendingRef = useRef(false);
  // Marks the page's own tree: its dialogs render beside this element.
  const pageRootRef = useRef<HTMLDivElement>(null);
  // Scans waiting for their lookup, answered one at a time in scan order.
  const scanQueueRef = useRef<QueuedScan[]>([]);
  const drainingScansRef = useRef(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState<string>("");
  const [favoriteProductIds, setFavoriteProductIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    const saved = safeGetItem(FAVORITE_PRODUCTS_KEY);
    if (!saved) return [];
    try {
      const parsed: unknown = JSON.parse(saved);
      // Ignore malformed entries, not valid favorites later in the saved list.
      return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string =>
        typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      ))] : [];
    } catch {
      return [];
    }
  });
  const [selectedCustomer, setSelectedCustomer] = useState<string>("");
  const [customerSearch, setCustomerSearch] = useState("");
  // What the server is asked for: the typed text once the typing pauses.
  const [customerQuery, setCustomerQuery] = useState("");
  // Kept apart from the list: a later search (or the newest page) may not list them.
  const [pickedCustomer, setPickedCustomer] = useState<{ id: string; name: string } | null>(null);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<
    "CASH" | "CARD" | "TRANSFER"
  >("CASH");
  const [amountPaid, setAmountPaid] = useState<number | undefined>(undefined);
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [editingDiscount, setEditingDiscount] = useState<string | null>(null);
  const [showPausedSalesModal, setShowPausedSalesModal] = useState(false);
  // Financing is the only action here that creates a real debt, so it waits for
  // an explicit confirmation before the initiation request is built or sent.
  const [showFinanceConfirm, setShowFinanceConfirm] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<ScanFeedback>(
    DEFAULT_SCAN_FEEDBACK,
  );
  const [isMobileCartOpen, setIsMobileCartOpen] = useState(false);
  const [openedFromMobileCart, setOpenedFromMobileCart] = useState(false);
  // The phone grid is a dense tile wall; wider viewports keep the measured
  // geometry. A viewport that cannot be measured keeps the desktop layout.
  const isPhoneViewport = useMediaQuery(POS_PHONE_QUERY, false);

  // Debounce search input: 400ms delay, reset to page 1 on new search
  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      // A waiting `3*` is not part of what is searched for.
      setDebouncedSearch(splitQuantity(value).code);
      setCurrentPage(1);
    }, 400);
  }, []);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // Clear the unified search/scan field: reset both the immediate value and the
  // debounced grid filter, and cancel any pending debounce so a stalled timer
  // doesn't re-apply a cleared query.
  const clearSearchInput = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSearchQuery("");
    setDebouncedSearch("");
  }, []);

  const {
    data: queryProductsData,
    isLoading: searching,
    isFetching,
    isPlaceholderData,
    isError: productsFailed,
    error: productsError,
    refetch: refetchProducts,
  } = useProducts({
    page: currentPage,
    limit: pageSize,
    search: debouncedSearch || undefined,
    categoryId:
      selectedFilter && selectedFilter !== SERVICE_FILTER_VALUE
        ? selectedFilter
        : undefined,
    type: selectedFilter === SERVICE_FILTER_VALUE ? "SERVICE" : undefined,
    ids: showFavoritesOnly ? favoriteProductIds : undefined,
    available: true,
    locationId: activeSiteId,
  });
  const {
    data: categoriesData,
    isError: categoriesFailed,
    refetch: refetchCategories,
  } = useCategories({ limit: 100 });
  useEffect(() => {
    const timer = setTimeout(() => setCustomerQuery(customerSearch.trim()), 300);
    return () => clearTimeout(timer);
  }, [customerSearch]);
  // Only the open picker searches; an emptied field drops the search at once.
  const appliedCustomerSearch = showCustomerModal && customerSearch.trim() ? customerQuery : "";
  const {
    data: customersData,
    isLoading: customersLoading,
    isPlaceholderData: customersStale,
    isError: customersFailed,
    error: customersError,
    refetch: refetchCustomers,
  } = useCustomers(appliedCustomerSearch ? { search: appliedCustomerSearch } : undefined);
  const customersPending =
    customersLoading || customersStale || customerSearch.trim() !== appliedCustomerSearch;
  const { pausedSales, pauseSale, getPausedSale, deletePausedSale } =
    usePausedSales(scope);
  const resumingRef = useRef(false);
  const scopeUserId = user?.id;
  const posScope = useMemo(
    () =>
      scopeUserId ? { userId: scopeUserId, organizationId } : undefined,
    [scopeUserId, organizationId],
  );
  // S13: the till charges at one register of its site. The cashier's choice
  // is remembered per user and site; with a single active register there is
  // nothing to choose, and with several the site's default register is the
  // starting pick.
  const cashRegisterStorageKey = `pos_cash_register:${scopeUserId ?? ""}:${activeSiteId}`;
  const readRememberedCashRegisterId = (key: string) =>
    typeof window === "undefined" || !scopeUserId
      ? undefined
      : safeGetItem(key) ?? undefined;
  const [rememberedRegister, setRememberedRegister] = useState<{
    key: string;
    id: string | undefined;
  }>(() => ({
    key: cashRegisterStorageKey,
    id: readRememberedCashRegisterId(cashRegisterStorageKey),
  }));
  // The remembered pick belongs to the key it was read for, so it is derived
  // from the current key: a user/site change must never charge at the
  // previous scope's register (S16).
  if (rememberedRegister.key !== cashRegisterStorageKey) {
    setRememberedRegister({
      key: cashRegisterStorageKey,
      id: readRememberedCashRegisterId(cashRegisterStorageKey),
    });
  }
  const rememberedCashRegisterId =
    rememberedRegister.key === cashRegisterStorageKey
      ? rememberedRegister.id
      : readRememberedCashRegisterId(cashRegisterStorageKey);
  const siteCashRegisters = site.cashRegisters;
  const selectedCashRegisterId =
    siteCashRegisters.find((register) => register.id === rememberedCashRegisterId)
      ?.id ??
    siteCashRegisters.find((register) => register.isDefault)?.id ??
    siteCashRegisters[0]?.id;
  const selectCashRegister = (id: string) => {
    setRememberedRegister({ key: cashRegisterStorageKey, id });
    safeSetItem(cashRegisterStorageKey, id);
  };
  const createSale = useCreateSale(posScope, {
    checkoutLocationId: activeSiteId,
    checkoutCashRegisterId: selectedCashRegisterId,
  });
  // Once dispatched, this body (including the key) owns the cart until the
  // outcome is known. Promotions and their derived amounts cannot change it.
  const checkoutAttemptRef = useRef<Parameters<typeof createSale.mutateAsync>[0] | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const checkingOutRef = useRef(false);
  const createPosLoan = useCreatePosLoan(posScope, activeSiteId);
  // An attempt is pinned to the exact payload it was minted for: a retry of the
  // same request reuses its key, while any change to the cart, customer or
  // discount mints a new one. Cleared on success so the next financing starts
  // a fresh initiation.
  const [financing, setFinancing] = useState(false);
  // Set synchronously around the request so the locks never depend on a
  // query's pending flag flushing before the response resolves.
  const financingRef = useRef(false);
  // Set when an initiation succeeded: the dialog's own close must not reopen
  // the mobile cart (the sale is done and the cart is now empty).
  const financeCompletedRef = useRef(false);
  const cartLocked = !site.available || checkingOut || financing || createPosLoan.isPending;
  // A financing in flight owns the payload it will report back: while it is
  // pending nothing may edit the cart, the customer or the discount, or the
  // financed lines could be sold or financed a second time.
  const cartLockedRef = useRef(cartLocked);
  useLayoutEffect(() => {
    cartLockedRef.current = cartLocked;
  }, [cartLocked]);
  // The lock a cart mutation must answer against. The rendered state alone
  // leaves one event's gap between "checkout took the cart" and the first
  // re-render, so the refs set synchronously at the entry points are part of
  // the same answer.
  const cartIsLocked = () =>
    cartLockedRef.current || checkingOutRef.current || financingRef.current || checkoutAttemptRef.current !== null;
  // Same reason as `cartLockedRef`: `addToCart` has to answer "did this change
  // anything?" before React has re-rendered, and the answer decides whether the
  // phone buzzes (S4.2). The mirror is synced in an effect to keep the render
  // pure; `addToCart` advances it by hand so two taps in one tick still compose.
  const cartRef = useRef<CartItem[]>(cart);
  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);
  const hasActiveCart = cart.length > 0;
  useLayoutEffect(() => {
    if (!hasActiveCart) return;
    return guardOrganizationScopeChange(() => {
      toast.info(
        "Termina, pausa o vacía el carrito antes de cambiar de organización",
      );
      return false;
    });
  }, [hasActiveCart, toast]);

  const scopeIsCurrent = () =>
    mounted.current &&
    (!user?.isSuperAdmin || readOrganizationScope() === organizationId);

  const verifySiteForPayment = async () => {
    if (!scopeIsCurrent()) return false;
    const eligible = await site.revalidate();
    if (!scopeIsCurrent()) return false;
    // The check also fails when another person signed in here (S52); the
    // session notice says that, and this would say something false.
    if (!eligible && !hasSessionChanged()) {
      toast.error("El cobro no está habilitado para esta sede");
    }
    return eligible;
  };
  /**
   * A resumed draft can hold more units than the server now lets leave. Both
   * ways of committing the cart — payment and financing — wait for the cashier
   * to review the line down to the availability, so both entry points answer
   * with this one gate instead of a copy each.
   */
  const reviewCartBeforeCommit = () => {
    if (!cart.some((item) => item.quantity > item.availableStock)) return false;
    toast.error(
      "Revisa el carrito: hay líneas con más cantidad que la disponible",
    );
    return true;
  };
  const posLoanAttemptRef = useRef<{ key: string; signature: string } | null>(
    null,
  );
  const quickSearchProduct = useQuickSearchProduct({
    locationId: activeSiteId,
  });

  // SalesService permits CASHIER as well as managers. Keep this exception
  // local and name both roles explicitly instead of leaning on the hierarchy.
  const canOverridePrice =
    user?.role === "CASHIER" || hasAnyRole(user?.role, ["ADMIN"]);

  // A previous page/geometry must not advertise stale totals or overflow the
  // newly sized area while its replacement is loading.
  const productsData = isPlaceholderData || productsFailed ? undefined : queryProductsData;
  const categories = useMemo(
    () => categoriesData?.data ?? [],
    [categoriesData?.data],
  );
  const filterOptions = useMemo(
    () => [
      { value: "", label: "Todas las categorías" },
      {
        value: SERVICE_FILTER_VALUE,
        label: "Servicios",
        icon: <Wrench className="w-3.5 h-3.5" />,
      },
      ...categories.map((cat) => ({
        value: cat.id,
        label: cat.name,
      })),
    ],
    [categories],
  );
  const customers = useMemo(
    () => customersData?.data ?? [],
    [customersData?.data],
  );
  const totalPages = Math.max(productsData?.meta?.totalPages ?? 1, 1);
  const totalProducts = productsData?.meta?.total ?? 0;
  const products = useMemo(
    () => productsData?.data ?? [],
    [productsData?.data],
  );
  const visibleCurrentPage = useMemo(
    () => Math.max(1, Math.min(currentPage, totalPages)),
    [currentPage, totalPages],
  );

  if (!productsFailed && !isFetching && !isPlaceholderData && currentPage > totalPages) {
    setCurrentPage(totalPages);
  }

  const goToPage = useCallback(
    (page: number) => {
      setCurrentPage(Math.max(1, Math.min(page, totalPages)));
    },
    [totalPages],
  );

  const isScannerBlocked =
    showCustomerModal ||
    showReceiptModal ||
    showPaymentModal ||
    !!editingDiscount ||
    showPausedSalesModal;

  const focusScannerInput = useCallback(() => {
    if (typeof window === "undefined") return;
    const scheduleFocus =
      typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : (callback: FrameRequestCallback) => window.setTimeout(callback, 0);

    scheduleFocus(() => {
      const field = scannerInputRef.current;
      // Absent or still disabled: the request stays pending and the field
      // claims it when it attaches (see registerScannerInput).
      if (!field || field.disabled) return;
      scannerFocusPendingRef.current = false;
      field.focus();
    });
  }, []);

  /**
   * Mirrors the scanner field and delivers a focus the page asked for.
   *
   * A hard load renders the page inside the layout shell, so the effect that
   * hands the scanner its focus can run a frame before the grid — and the field
   * — exists. The request stays pending across that gap and lands here instead
   * of being lost.
   *
   * `Input` re-attaches its DOM ref on every render, so this runs often. The
   * pending request is answered once, and only while the app may take the focus
   * by itself: a pointer that can type, a field that is not disabled by an open
   * dialog, and nothing else focused. Any other focus belongs to the reader.
   */
  const registerScannerInput = useCallback(
    (field: HTMLInputElement | HTMLTextAreaElement | null) => {
      const input = field instanceof HTMLInputElement ? field : null;
      scannerInputRef.current = input;
      if (!input || input.disabled || !scannerFocusPendingRef.current) return;
      if (!shouldAutoFocusTextInput()) {
        scannerFocusPendingRef.current = false;
        return;
      }
      const active = typeof document === "undefined" ? null : document.activeElement;
      if (active && active !== document.body && active !== input) return;
      scannerFocusPendingRef.current = false;
      input.focus();
    },
    [],
  );

  // Arms the page-ready focus: it lands now when the field is mounted, or when
  // the field attaches if the grid is still missing.
  const requestScannerFocus = useCallback(() => {
    scannerFocusPendingRef.current = true;
    focusScannerInput();
  }, [focusScannerInput]);

  useEffect(() => {
    safeSetItem(FAVORITE_PRODUCTS_KEY, JSON.stringify(favoriteProductIds));
  }, [favoriteProductIds]);

  useEffect(() => {
    if (isScannerBlocked) return;
    // The scanner field is where a barcode reader types, so a desktop POS hands
    // it the focus as soon as the page is ready. On a phone that focus opens the
    // software keyboard over the grid, so the page never does it by itself.
    if (!shouldAutoFocusTextInput()) return;
    requestScannerFocus();
  }, [isScannerBlocked, requestScannerFocus]);

  // F2 presses "Finalizar venta", so the key can never do what the button
  // would refuse. The payment dialog answers F9 itself: two keys, so a double
  // press cannot charge a card sale.
  useEffect(() => {
    const finishSale = (event: KeyboardEvent) => {
      if (event.key !== "F2" || event.repeat) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      finishSaleButtonRef.current?.click();
    };
    window.addEventListener("keydown", finishSale);
    return () => window.removeEventListener("keydown", finishSale);
  }, []);

  // Warm the lazily loaded modal chunks once idle (S1 code splitting).
  useEffect(
    () => prefetchOnIdle([loadPaymentConfirmationModal, loadMobileCartDrawer]),
    [],
  );

  // The server applies favorites/type/availability before paging and counting.
  const visibleProducts = products;

  const addToCart = useCallback((product: Product, quantity: number = 1) => {
    if (cartIsLocked()) return false;

    // Every add the POS offers — the product tile and the scanner — comes
    // through here, so this is the one place a tap can buzz. The buzz answers
    // "the line moved": a locked cart, a product out of stock or a line already
    // holding all the stock is refused silently, in the cart and in the hand.
    const decision = addCartLine(cartRef.current, product, quantity);
    if (!decision.changed) return false;

    // Advance the mirror by hand so two taps in one tick compose instead of
    // both reading the cart from before the first render. The functional
    // updater stays the authority for the state: a stale mirror could then
    // mistime a buzz, never drop a line.
    cartRef.current = decision.cart;
    setCart((prev) => addCartLine(prev, product, quantity).cart);
    haptic("tap");
    return true;
  }, []);

  // Every removal is reversible for a few seconds: a stray tap on "−" or on the
  // bin during a sale is cheap to undo and expensive to lose.
  const cartUndo = useCartUndo(cart, setCart, {
    isLocked: () => cartIsLocked(),
  });
  const removeFromCart = cartUndo.removeLine;

  const updateQuantity = useCallback(
    (productId: string, quantity: number) => {
      if (cartIsLocked()) return;
      if (quantity <= 0) {
        removeFromCart(productId);
        return;
      }
      setCart((prev) =>
        prev.map((item) => {
          if (item.productId !== productId) return item;
          // Cap quantity at available stock
          const newQty = Math.min(quantity, item.availableStock);
          // Recalculate discount: if percentage-based, scale with new quantity
          const itemSubtotal = item.unitPrice * newQty;
          const discountAmount = item.discountPercent
            ? Math.min(
                (itemSubtotal * item.discountPercent) / 100,
                itemSubtotal,
              )
            : Math.min(item.discountAmount, itemSubtotal);
          return { ...item, quantity: newQty, discountAmount };
        }),
      );
    },
    [removeFromCart],
  );

  /** Apply a fixed-amount discount (clears any percentage tracking) */
  const updateItemDiscount = useCallback(
    (productId: string, discountAmount: number) => {
      if (cartIsLocked()) return;
      setCart((prev) =>
        prev.map((item) => {
          if (item.productId !== productId) return item;
          const maxDiscount = item.unitPrice * item.quantity;
          return {
            ...item,
            discountAmount: Math.min(Math.max(0, discountAmount), maxDiscount),
            discountPercent: undefined,
          };
        }),
      );
      setEditingDiscount(null);
      if (openedFromMobileCart) {
        setIsMobileCartOpen(true);
        setOpenedFromMobileCart(false);
      }
    },
    [openedFromMobileCart],
  );

  /** Apply a percentage discount that scales with quantity changes */
  const updateItemDiscountPercent = useCallback(
    (productId: string, percent: number) => {
      if (cartIsLocked()) return;
      setCart((prev) =>
        prev.map((item) => {
          if (item.productId !== productId) return item;
          const itemSubtotal = item.unitPrice * item.quantity;
          const computed = Math.min(
            (itemSubtotal * percent) / 100,
            itemSubtotal,
          );
          return {
            ...item,
            discountPercent: percent,
            discountAmount: Math.max(0, computed),
          };
        }),
      );
      setEditingDiscount(null);
      if (openedFromMobileCart) {
        setIsMobileCartOpen(true);
        setOpenedFromMobileCart(false);
      }
    },
    [openedFromMobileCart],
  );

  /** Override a cart line's unit price, preserving any existing discount */
  const updateItemPrice = useCallback(
    (productId: string, price: number) => {
      if (cartIsLocked()) return;
      setCart((prev) =>
        prev.map((item) => {
          if (item.productId !== productId) return item;
          const newPrice = Math.max(0, price);
          const itemSubtotal = newPrice * item.quantity;
          // Percentage discounts recompute against the new price; fixed
          // amounts stay but clamp so the line total never goes negative.
          const discountAmount = item.discountPercent
            ? Math.min(
                (itemSubtotal * item.discountPercent) / 100,
                itemSubtotal,
              )
            : Math.min(item.discountAmount, itemSubtotal);
          return {
            ...item,
            unitPrice: newPrice,
            discountAmount: Math.max(0, discountAmount),
          };
        }),
      );
      setEditingDiscount(null);
      if (openedFromMobileCart) {
        setIsMobileCartOpen(true);
        setOpenedFromMobileCart(false);
      }
    },
    [openedFromMobileCart],
  );

  const openDiscountModal = useCallback((productId: string) => {
    setEditingDiscount(productId);
  }, []);

  const handleCloseDiscountModal = useCallback(() => {
    setEditingDiscount(null);
    if (openedFromMobileCart) {
      setIsMobileCartOpen(true);
      setOpenedFromMobileCart(false);
    }
  }, [openedFromMobileCart]);

  const lookUpScan = async ({ code, quantity, fromReader }: QueuedScan) => {
    // A compact code left the field when it was taken; clearing again would
    // wipe whatever arrived since. Only a typed free text is still there.
    const clearTypedText = () => {
      if (!fromReader && !isCompactCode(code)) clearSearchInput();
    };
    // The next scan of the queue overwrites the inline line, so a refused
    // reader scan is also said in a toast that names it.
    const refuse = (tone: "warning" | "error", message: string, toastMessage = message) => {
      setScanFeedback({ tone, message });
      if (!fromReader) return;
      toast[tone](toastMessage);
      scanSound("refused");
    };

    try {
      const product = await quickSearchProduct.mutateAsync(code);
      if (!scopeIsCurrent()) return;

      if (!product) {
        // Only surface the "not found" error when the value actually looks
        // like a compact barcode/SKU. Free-text browse queries keep the grid
        // filtered by the debounced contains search, with neutral feedback, so
        // typing the start of a name never interrupts browsing.
        if (fromReader || isCompactCode(code)) {
          refuse(
            "error",
            "No encontramos un producto con ese código.",
            `No encontramos un producto con el código ${code}.`,
          );
        } else {
          setScanFeedback(DEFAULT_SCAN_FEEDBACK);
        }
        return;
      }

      clearTypedText();
      const stock = sellableStock(product);
      if (stock <= 0) {
        refuse("warning", `${product.name} no tiene stock disponible.`);
        return;
      }

      // The live cart: earlier scans of the queue may not have rendered yet.
      const existingItem = cartRef.current.find((item) => item.productId === product.id);
      if (existingItem && existingItem.quantity >= stock) {
        refuse("warning", `${product.name} ya alcanzó el stock máximo en el carrito.`);
        return;
      }

      // All or nothing: the cart would silently cap the line at the stock.
      const left = stock - (existingItem?.quantity ?? 0);
      if (quantity > left) {
        refuse("warning", `${left === 1 ? "Solo queda" : "Solo quedan"} ${left} de ${product.name}. No se agregó.`);
        return;
      }

      if (!addToCart(product, quantity)) {
        refuse("warning", `No se agregó ${product.name}: el carrito está bloqueado.`);
        return;
      }
      setScanFeedback({
        tone: "success",
        message:
          quantity > 1
            ? `${quantity} × ${product.name} agregados al carrito.`
            : `${product.name} agregado al carrito.`,
      });
      if (fromReader) scanSound("added");
    } catch (error) {
      if (!scopeIsCurrent()) return;
      clearTypedText();
      refuse(
        "error",
        getApiErrorMessage(error, "No se pudo procesar el código escaneado."),
        `No se pudo procesar el código ${code}.`,
      );
    }
  };

  const drainScanQueue = async () => {
    if (drainingScansRef.current) return;
    drainingScansRef.current = true;
    // Leaving the workspace drops whatever is still waiting.
    while (scopeIsCurrent()) {
      const next = scanQueueRef.current.shift();
      if (!next) break;
      await lookUpScan(next);
    }
    drainingScansRef.current = false;
  };

  /**
   * Charging, financing or pausing now would leave a product still being looked
   * up out of this sale and drop it into the next customer's cart.
   */
  const scansArePending = () => {
    if (!drainingScansRef.current) return false;
    toast.info("Espera a que termine de agregarse el último escaneo");
    return true;
  };

  const takeScan = (scan: QueuedScan) => {
    // Cleared now, not when the answer arrives, so the next scan never mixes
    // with this one. A reader scan also spends the `3*` waiting in the field.
    if (isCompactCode(scan.code) || (scan.fromReader && scan.quantity > 1)) clearSearchInput();
    // Only now: a late answer must not pull the focus from whatever came next.
    if (shouldAutoFocusTextInput()) focusScannerInput();
    scanQueueRef.current.push(scan);
    void drainScanQueue();
  };

  useBarcodeScanner({
    // The customer picker keeps its scans (an ID card is scanned there), and so
    // does whatever belongs to the shell, like the command palette or the
    // alerts. The phone cart is portaled outside the page's tree.
    ownsDialog: (dialog) =>
      !showCustomerModal &&
      (Boolean(pageRootRef.current?.parentElement?.contains(dialog)) ||
        (isMobileCartOpen && dialog.matches("[data-bottom-sheet-panel]"))),
    onScan: (code) => {
      // A dialog in the middle of a decision: the scan is refused out loud.
      if (
        showPaymentModal ||
        editingDiscount ||
        showPausedSalesModal ||
        showFinanceConfirm ||
        showCustomerModal
      ) {
        toast.warning(`No se agregó el código ${code}. Cierra la ventana y vuelve a escanear.`);
        scanSound("refused");
        return;
      }
      if (cartIsLocked()) {
        toast.warning(`No se agregó el código ${code}: el carrito está bloqueado.`);
        scanSound("refused");
        return;
      }
      // The sale is done: this scan starts the next one.
      if (showReceiptModal) setShowReceiptModal(false);
      // Read from the field, not the state: the reader hook has just restored
      // it, and the multiplier waits there whatever has the focus. The code
      // the reader sent is taken as it is.
      const { quantity } = splitQuantity(scannerInputRef.current?.value ?? "");
      takeScan({ code, quantity, fromReader: true });
    },
  });

  // Enter typed by hand in the search field; the reader's never reaches it.
  const handleScannerKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    if (isScannerBlocked) {
      return;
    }

    const { quantity, code } = splitQuantity(searchQuery);

    if (!code) {
      setScanFeedback({
        tone: "warning",
        message: "Escanea o ingresa un código para buscar un producto.",
      });
      focusScannerInput();
      return;
    }

    takeScan({ code, quantity, fromReader: false });
  };

  // Line bases before tax, each already net of its per-item discount.
  const lineGrossBases = cart.map(
    (item) => item.quantity * item.unitPrice - item.discountAmount,
  );
  const subtotal = lineGrossBases.reduce((sum, gross) => sum + gross, 0);

  // Server parity (SEC-015): the sale-wide discount reduces each line's
  // taxable base proportionally BEFORE tax, mirroring the
  // allocateSaleDiscount() split the backend applies. The last line
  // absorbs the rounding remainder so the shares always add up, and the
  // discount is clamped to the gross subtotal like the server does.
  const clampedSaleDiscount = Math.min(
    Math.max(discountAmount, 0),
    Math.max(subtotal, 0),
  );
  const sharesExceptLast = lineGrossBases.slice(0, -1).map((gross) =>
    subtotal > 0 ? (gross * clampedSaleDiscount) / subtotal : 0,
  );
  const lastShare =
    clampedSaleDiscount -
    sharesExceptLast.reduce((sum, share) => sum + share, 0);
  const discountShares = [...sharesExceptLast, lastShare];

  // Match toPersistedLineTax: round each line's tax, not the sum of raw taxes.
  const taxCents = cart.reduce((sum, item, index) => {
    const rate = item.product.effectiveTaxRate ?? item.product.taxRate;
    const lineTax = (lineGrossBases[index] - discountShares[index]) * (rate / 100);
    return sum + Math.round(lineTax * 100);
  }, 0);
  const taxAmount = taxCents / 100;
  // Like SalesService, charge from the stored (cent-precision) subtotal.
  const storedSubtotal = toCheckoutCents(subtotal) / 100;
  const totalCents = toCheckoutCents(storedSubtotal - clampedSaleDiscount) + taxCents;
  const total = totalCents / 100;
  // Printed figures only: list prices less every discount plus tax is the total.
  const subtotalBeforeDiscounts =
    toCheckoutCents(subtotal + cart.reduce((sum, item) => sum + item.discountAmount, 0)) / 100;
  const discountTotal =
    (toCheckoutCents(subtotalBeforeDiscounts) - (totalCents - taxCents)) / 100;
  // The cart footer prints whole pesos, so its rows add up in whole pesos.
  const footerDiscount =
    Math.round(subtotalBeforeDiscounts) + Math.round(taxAmount) - Math.round(total);

  // The empty grid names what is narrowing it and offers to take it back.
  const emptyTitle = showFavoritesOnly
    ? "No tienes favoritos"
    : debouncedSearch
      ? "No se encontraron productos"
      : totalProducts > 0
        ? "No hay productos en esta página"
        : selectedFilter === SERVICE_FILTER_VALUE
          ? "No hay servicios disponibles"
          : selectedFilter
            ? "No hay productos en esta categoría"
            : "No hay productos disponibles";
  const clearProductFilters = () => {
    clearSearchInput();
    setScanFeedback(DEFAULT_SCAN_FEEDBACK);
    setSelectedFilter("");
    setShowFavoritesOnly(false);
    setCurrentPage(1);
  };

  const toggleFavoriteProduct = useCallback((productId: string) => {
    setFavoriteProductIds((current) =>
      current.includes(productId)
        ? current.filter((id) => id !== productId)
        : [...current, productId],
    );
  }, []);

  const cartPriceReviewMessage = "Cambió el precio de un producto. Revisa el carrito y vuelve a finalizar la venta.";
  const cartPriceCheckError = "No se pudieron verificar los precios del carrito. Intenta finalizar de nuevo.";

  const refreshCatalogPrices = async (snapshot: CartItem[]) => {
    const ids = snapshot.filter((item) => !cartItemPriceOverride(item)).map((item) => item.productId);
    const products = new Map<string, Product>();
    // Use the filtered catalog, not detail reads that load each product's
    // movement history. Keep each query string small for large carts.
    for (let index = 0; index < ids.length; index += 100) {
      const batch = ids.slice(index, index + 100);
      const { data } = await api.get<{ data: Product[] }>("/products", {
        ids: batch.join(","),
        limit: batch.length,
      });
      if (!scopeIsCurrent() || cartRef.current !== snapshot) return false;
      for (const product of data.data) products.set(product.id, product);
    }
    if (!scopeIsCurrent() || cartRef.current !== snapshot) return false;

    const refreshed = snapshot.map((item) => {
      if (cartItemPriceOverride(item)) return item;
      const product = products.get(item.productId);
      const unitPrice = Number(product?.effectiveSalePrice ?? product?.salePrice);
      if (!product || !Number.isFinite(unitPrice)) throw new Error("Catalog price unavailable");
      if (toCheckoutCents(unitPrice) === toCheckoutCents(item.unitPrice)) return item;

      const gross = unitPrice * item.quantity;
      return {
        ...item,
        // The query uses organization-wide stock; keep the cart's site balance.
        product: { ...item.product, salePrice: product.salePrice, effectiveSalePrice: product.effectiveSalePrice },
        unitPrice,
        originalUnitPrice: Number(product.salePrice),
        discountAmount: Math.min(
          item.discountPercent ? (gross * item.discountPercent) / 100 : item.discountAmount,
          gross,
        ),
      };
    });
    if (refreshed.every((item, index) => item === snapshot[index])) return true;

    cartRef.current = refreshed;
    setCart(refreshed);
    setPaymentMethods([]);
    setAmountPaid(undefined);
    toast.warning(cartPriceReviewMessage);
    return false;
  };

  const handleCheckout = async () => {
    if (checkingOutRef.current || financingRef.current || cartLockedRef.current) return;
    const pending = checkoutAttemptRef.current;
    const tenders = realTenders(paymentMethods);
    if (!pending) {
      if (cart.length === 0) return;
      const paidCents = tenders.reduce(
        (sum, method) => sum + toCheckoutCents(method.amount),
        0,
      );
      if (paidCents < totalCents) {
        toast.error("El monto total pagado debe cubrir el total de la venta");
        return;
      }
      if (paymentMethods.length === 0) {
        toast.error("Debes seleccionar al menos un metodo de pago");
        return;
      }
      // Mirrors `SalesService.create` (S49). The server is the authority and
      // rejects these splits anyway; answering here turns a 400 into the sentence
      // that tells the cashier what to fix. Change is only ever cash, and on a
      // positive total card and transfer together must stay below it.
      const overpaidCents = paidCents - totalCents;
      if (overpaidCents > 0 && !tenders.some((method) => method.type === "CASH")) {
        toast.error("Las tarjetas y transferencias no dan cambio");
        return;
      }
      const nonCashCents = tenders.reduce(
        (sum, method) =>
          method.type === "CASH" ? sum : sum + toCheckoutCents(method.amount),
        0,
      );
      if (
        overpaidCents > 0 &&
        (totalCents > 0 ? nonCashCents >= totalCents : nonCashCents > 0)
      ) {
        toast.error("Sobra un pago: con los demás métodos ya se cubre el total");
        return;
      }
    }
    checkingOutRef.current = true;
    setCheckingOut(true);
    // Freeze the payload the cashier confirmed before the preflight is awaited:
    // the sale that leaves must describe this cart, this customer and these
    // tenders, never a later state that changed while it waited.
    const request = pending ?? {
      requestKey: crypto.randomUUID(),
      customerId: selectedCustomer || undefined,
      items: cart.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        // A catalog price is an assertion about the price the cashier saw,
        // not an override of the value the server derives.
        ...(cartItemPriceOverride(item)
          ? { unitPrice: item.unitPrice }
          : { expectedUnitPrice: toCheckoutCents(item.unitPrice) / 100 }),
        discountAmount: item.discountAmount,
      })),
      discountAmount,
      payments: tenders.map((method) => ({
        method: method.type,
        amount: method.amount,
      })),
    };
    try {
      if (!pending && !(await verifySiteForPayment())) return;
      if (!checkingOutRef.current || !scopeIsCurrent()) return;
      checkoutAttemptRef.current = request;
      // Server replay runs before catalog pricing or stock checks. Reuse the
      // complete request, not a repriced body with the same key.
      const result = await createSale.mutateAsync(request);
      checkoutAttemptRef.current = null;
      if (!scopeIsCurrent()) return;
      setLastSale(result);
      setCart([]);
      // A finished or paused sale must not leave an undo offer pointing at it.
      cartUndo.clearUndo();
      setDiscountAmount(0);
      setAmountPaid(undefined);
      setSelectedCustomer("");
      setSearchQuery("");
      setDebouncedSearch("");
      setCurrentPage(1);
      setPaymentMethods([]);
      setShowPaymentModal(false);
      setIsMobileCartOpen(false);
      setOpenedFromMobileCart(false);
      setShowReceiptModal(true);
    } catch (error) {
      if (!scopeIsCurrent()) return;
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const submitted = checkoutAttemptRef.current === request;
      const details = getApiErrorDetails(error, "Error al realizar la venta");
      // Only the price conflict proves the retry reached pricing after finding
      // no existing sale. A rejection before that lookup proves nothing.
      const priceChanged = status === 409 && details.code === "SALE_PRICE_CHANGED";
      const uncertainResponse = status === undefined || status === 408 || status >= 500;
      // This request was never sent, and the notice on screen tells the cashier
      // to look for the earlier attempt in Ventas (S52).
      if (details.code === SESSION_CHANGED_CODE) {
        toast.error(details.message);
        return;
      }
      if (submitted && (pending ? !priceChanged : uncertainResponse)) {
        toast.error("No se pudo confirmar el cobro. Vuelve a finalizar la venta para recuperar el comprobante.");
        return;
      }
      if (submitted) checkoutAttemptRef.current = null;
      if (!priceChanged) {
        toast.error(details.message);
        return;
      }
      // The server rejected this attempt before writing a sale. Discard its
      // payment amounts and show the current prices; never resubmit on its behalf.
      setShowPaymentModal(false);
      setPaymentMethods([]);
      setAmountPaid(undefined);
      try {
        if (await refreshCatalogPrices(cart)) toast.warning(cartPriceReviewMessage);
      } catch {
        if (scopeIsCurrent()) toast.error(cartPriceCheckError);
      }
      if (scopeIsCurrent() && openedFromMobileCart) {
        setOpenedFromMobileCart(false);
        setIsMobileCartOpen(true);
      }
    } finally {
      checkingOutRef.current = false;
      if (mounted.current) setCheckingOut(false);
    }
  };

  /**
   * The financing request for the current cart. One builder feeds both the
   * request and its identity, so a payload change can never leave the pinned
   * request key describing a different request.
   */
  const buildFinanceRequest = () => ({
    customerId: selectedCustomer,
    reason: "Venta financiada",
    discountAmount,
    items: cart.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      // Sent only for a real override, exactly like the checkout path.
      ...(cartItemPriceOverride(item) ? { unitPrice: item.unitPrice } : {}),
      discountAmount: item.discountAmount,
    })),
  });
  // The live payload identity: an in-flight response is compared against the
  // current payload, never against the closure that started the request.
  const financeSignatureRef = useRef("");
  useLayoutEffect(() => {
    financeSignatureRef.current = JSON.stringify(buildFinanceRequest());
  });

  /**
   * Initiate a financed POS sale for the current cart. The server returns the
   * agreed customer total, which is what the UI surfaces — never the
   * client-computed cart total. A failed attempt leaves the cart, customer and
   * discount untouched and retries with the same pinned requestKey. A success
   * only claims and clears the payload it financed.
   */
  const handleFinanceSale = async () => {
    // Single flight: a second confirmation must not start another initiation.
    if (cartIsLocked()) return;
    if (cart.length === 0 || !selectedCustomer) return;
    financingRef.current = true;
    setFinancing(true);
    const request = buildFinanceRequest();
    const signature = JSON.stringify(request);
    const attempt =
      posLoanAttemptRef.current?.signature === signature
        ? posLoanAttemptRef.current
        : { key: crypto.randomUUID(), signature };
    posLoanAttemptRef.current = attempt;
    try {
      if (!(await verifySiteForPayment())) return;
      const result = await createPosLoan.mutateAsync({
        ...request,
        requestKey: attempt.key,
      });
      if (!scopeIsCurrent()) return;
      const financedTotal = formatCurrency(
        Number(result.agreedCustomerTotal),
      );
      if (posLoanAttemptRef.current === attempt) posLoanAttemptRef.current = null;
      if (financeSignatureRef.current !== signature) {
        // The financed payload is no longer the sale on screen: report the
        // financing instead of claiming its amount for a different cart.
        toast.success(`Venta financiada por ${financedTotal}`);
        setOpenedFromMobileCart(false);
        financeCompletedRef.current = true;
        return;
      }
      setCart([]);
      // A finished or paused sale must not leave an undo offer pointing at it.
      cartUndo.clearUndo();
      // Nor a waiting `3*`, which would multiply the next customer's first scan.
      clearSearchInput();
      setDiscountAmount(0);
      setSelectedCustomer("");
      setOpenedFromMobileCart(false);
      financeCompletedRef.current = true;
      toast.success(
        `Venta financiada por ${financedTotal}. Puedes verla en Préstamos.`,
      );
    } catch (error) {
      if (scopeIsCurrent()) {
        toast.error(
          getApiErrorMessage(error, "Error al iniciar la venta financiada"),
        );
      }
    } finally {
      financingRef.current = false;
      if (mounted.current) setFinancing(false);
    }
  };

  const handleDownloadReceipt = async () => {
    if (lastSale) {
      try {
        await downloadReceiptPdf(lastSale.id);
      } catch (error) {
        toast.error(
          getApiErrorMessage(error, "Error al descargar el comprobante"),
        );
      }
    }
  };

  const handleOpenReceipt = async () => {
    if (lastSale) {
      try {
        await openReceiptPdf(lastSale.id);
      } catch (error) {
        toast.error(
          getApiErrorMessage(error, "Error al abrir el comprobante"),
        );
      }
    }
  };

  const handlePauseSale = () => {
    // A validation or submission in flight owns this cart: pausing it now would
    // leave the same lines both resumable later and charged by the running sale.
    if (cartIsLocked() || scansArePending()) return;
    if (cart.length === 0) {
      toast.info("No hay productos en el carrito");
      return;
    }
    try {
      const customerName = selectedCustomer
        ? (selectedCustomerName ?? undefined)
        : "Sin cliente";
      pauseSale(cart, selectedCustomer, discountAmount, customerName);
      setCart([]);
      // A finished or paused sale must not leave an undo offer pointing at it.
      cartUndo.clearUndo();
      setDiscountAmount(0);
      setAmountPaid(undefined);
      setSelectedCustomer("");
      setSearchQuery("");
      setDebouncedSearch("");
      setCurrentPage(1);
      setPaymentMethods([]);
      setEditingDiscount(null);
      toast.success("Venta pausada correctamente");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Error al pausar la venta",
      );
    }
  };

  const handleResumeSale = async (saleId: string) => {
    if (resumingRef.current || cartIsLocked()) return;
    // The live cart belongs to the cashier: answer before the repricing
    // requests go out and leave the cart, the draft, the customer and the
    // sale-wide discount exactly as they are.
    if (cartRef.current.length > 0) {
      toast.info(RESUME_NEEDS_EMPTY_CART);
      return;
    }
    resumingRef.current = true;
    try {
      const resumedSale = getPausedSale(saleId);
      // Re-derive each line's price from the product's CURRENT state so a
      // promo changed/removed while the sale sat paused reprices before
      // checkout (stale rebates shrink to the new unit price instead of
      // going negative). Mirrors the availableStock backfill precedent. The
      // active site's balance is read alongside it: the detail payload carries
      // the organization aggregate, which can hide this site's shortage.
      const freshLines = await Promise.all(
        resumedSale.cart.map(async (item) => {
          const [freshProduct, siteBalance] = await Promise.all([
            api
              .get<Product>(`/products/${item.productId}`)
              .then((res) => res.data)
              .catch(() => item.product),
            api
              .get<ProductSiteStock[]>(`/products/${item.productId}/stock-by-site`)
              .then((res) => res.data)
              .catch((error: unknown) =>
                isAxiosError(error) && error.response?.status === 404 ? [] : null,
              ),
          ]);
          return { freshProduct, siteBalance };
        }),
      );
      if (!scopeIsCurrent() || cartIsLocked()) return;
      // A grid tap or scan can fill the live cart while prices and availability
      // load. Do not apply the draft over that cart or consume it.
      if (cartRef.current.length > 0) {
        toast.info(RESUME_NEEDS_EMPTY_CART);
        return;
      }
      // A failed read keeps the draft for retry. A confirmed absence stays in
      // the restored cart at zero, so the cashier can remove just that line.
      const availability: number[] = [];
      for (const { freshProduct, siteBalance } of freshLines) {
        if (!tracksStock(freshProduct)) {
          // A service or untracked item has no ceiling and needs no site row.
          availability.push(sellableStock(freshProduct));
          continue;
        }
        if (siteBalance === null) {
          toast.error(
            "No se pudo confirmar la disponibilidad en esta sede. Intenta reanudar la venta de nuevo.",
          );
          return;
        }
        const siteRow = siteBalance.find((site) => site.locationId === activeSiteId);
        availability.push(siteRow?.availableStock ?? 0);
      }
      const repricedCart = resumedSale.cart.map((item, index) => {
        const freshProduct = freshLines[index].freshProduct;
        const unitPrice = freshProduct.effectiveSalePrice ?? freshProduct.salePrice;
        return {
          ...item,
          product: freshProduct,
          // The active site's net availability, re-read for this resume:
          // reservations taken while the sale sat paused can leave less.
          availableStock: availability[index],
          unitPrice,
          originalUnitPrice: freshProduct.salePrice,
          discountAmount: Math.min(
            Math.max(0, item.discountAmount),
            unitPrice * item.quantity,
          ),
        };
      });
      setCart(repricedCart);
      // The restored cart is a new sale: what the previous one could still take
      // back no longer belongs in it. Cleared only now, so a resume that
      // restores nothing leaves the cashier's own offer untouched.
      cartUndo.clearUndo();
      setSelectedCustomer(resumedSale.customerId);
      setPickedCustomer(
        resumedSale.customerId && resumedSale.customerName
          ? { id: resumedSale.customerId, name: resumedSale.customerName }
          : null,
      );
      setDiscountAmount(resumedSale.discountAmount);
      setShowPausedSalesModal(false);
      // The stored quantities are kept as they were: the cashier reviews the
      // shortage here, and checkout waits for that review, so a draft is never
      // silently clamped or thrown away behind their back.
      const shortages = repricedCart.filter(
        (item) => item.quantity > item.availableStock,
      );
      if (shortages.length > 0) {
        toast.warning(
          "La disponibilidad cambió desde que pausaste la venta",
          {
            description: `${shortages
              .map(
                (item) =>
                  `${item.product.name}: ${item.availableStock} disponibles de ${item.quantity}`,
              )
              .join(" ")} Revisa el carrito antes de cobrar.`,
          },
        );
      }
      // The source draft leaves its scope only once the awaited cart has been
      // restored here; an interrupted resume must keep the original draft.
      deletePausedSale(saleId);
    } catch (error) {
      if (scopeIsCurrent()) {
        toast.error(
          error instanceof Error ? error.message : "Error al reanudar la venta",
        );
      }
    } finally {
      resumingRef.current = false;
    }
  };

  const handleDeletePausedSale = (saleId: string) => {
    deletePausedSale(saleId);
    toast.success("Venta pausada eliminada");
  };

  const selectPaymentMethod = (method: typeof selectedPaymentMethod) => {
    if (!cartIsLocked()) setSelectedPaymentMethod(method);
  };

  const openPaymentModal = async () => {
    if (checkoutAttemptRef.current) {
      await handleCheckout();
      return false;
    }
    if (cartIsLocked() || scansArePending() || reviewCartBeforeCommit()) return false;
    // Keep the same cart and tender while validating the catalog for either
    // checkout entry. A changed cart total needs another deliberate click.
    checkingOutRef.current = true;
    setCheckingOut(true);
    try {
      if (!(await refreshCatalogPrices(cart))) return false;
      setPaymentMethods([
        {
          type: selectedPaymentMethod,
          amount: selectedPaymentMethod === "CASH" ? (amountPaid ?? 0) : total,
        },
      ]);
      setShowPaymentModal(true);
      return true;
    } catch {
      if (scopeIsCurrent()) toast.error(cartPriceCheckError);
      return false;
    } finally {
      checkingOutRef.current = false;
      if (mounted.current) setCheckingOut(false);
    }
  };

  /**
   * The cart panel and the phone drawer both reach the financing confirmation
   * here. It reports whether the dialog opened, so the drawer can keep itself
   * (and its origin flag) untouched when the review gate refuses.
   */
  const openFinanceConfirm = () => {
    if (cartIsLocked() || scansArePending() || reviewCartBeforeCommit()) return false;
    setShowFinanceConfirm(true);
    return true;
  };

  const selectedCustomerName = selectedCustomer
    ? pickedCustomer?.id === selectedCustomer
      ? pickedCustomer.name
      : customers.find((c) => c.id === selectedCustomer)?.name
    : null;

  const closeCustomerModal = () => {
    setShowCustomerModal(false);
    setCustomerSearch("");
    if (openedFromMobileCart) {
      setIsMobileCartOpen(true);
      setOpenedFromMobileCart(false);
    }
  };
  const pickCustomer = (customer: { id: string; name: string } | null) => {
    if (cartIsLocked()) return;
    setSelectedCustomer(customer?.id ?? "");
    setPickedCustomer(customer && { id: customer.id, name: customer.name });
    closeCustomerModal();
  };
  const customerOptionClass = (selected: boolean) =>
    cn(
      "flex w-full items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-left cursor-pointer transition-colors duration-150 border",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40",
      selected
        ? "border-primary/40 bg-primary/10 text-foreground"
        : "border-border/70 bg-muted/20 dark:bg-background/40 hover:border-foreground/25 hover:bg-muted/50",
    );

  if (!site.available) return null;

  return (
    <>
      <h1 className="sr-only">Punto de venta</h1>
      {/* At lg this page fits the viewport exactly. The height subtracts the two
          things the shell owns — the header bar and the vertical padding it
          actually applies — so the root measures the space the browser gives it
          instead of guessing. The negative vertical margin reclaims half of that
          padding: the till is a work surface, so its own gutter is 16px top and
          bottom while it still ends 16px above the viewport edge (no page
          scroll, no leftover band under the products panel). */}
      <div ref={pageRootRef} data-testid="pos-page-root" className={cn("flex flex-col gap-4 h-[var(--mobile-content-height)] lg:h-[calc(100dvh-var(--app-header-height)-var(--app-content-padding-y))] lg:-my-[calc(var(--app-content-padding-y)/2)] lg:min-h-[500px] lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,3fr)_minmax(22rem,2fr)] lg:gap-4", cart.length > 0 && "pb-28 lg:pb-0")}>
        {/* Products Panel */}
        <div className="flex min-h-0 flex-1 flex-col lg:h-full">
          {/*
            Below lg the panel fills the shell's content box exactly — the space
            between the fixed top bar and the tab bar (L3: the document scrolls,
            so a panel that guessed its own `dvh` offset pushed a second
            scrollbar onto the page). `lg:h-full` keeps the desktop split.
          */}
          <div
            data-testid="pos-products-panel"
            className="flex h-full min-h-0 flex-col rounded-2xl border border-border/70 bg-card max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent"
          >
            {/* Title, site and register share one row. On a phone the top bar
                already says POS, so only the two controls stay. */}
            <div className="@container flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2 max-lg:border-b-0 max-lg:px-0 max-lg:pb-0 max-lg:pt-4">
              <h2 className="shrink-0 text-sm font-semibold tracking-tight text-foreground max-lg:hidden">
                Productos
              </h2>
              {/* The active store is the context of every price, stock figure and
                  sale on this screen, so it reads as a control, not a footnote. */}
              {site.change ? (
                <button
                  type="button"
                  onClick={site.change}
                  disabled={cart.length > 0 || cartLocked}
                  title={site.name}
                  className={cn(
                    "inline-flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-card px-3 text-[13px] shadow-xs transition-colors",
                    "hover:border-primary/40 hover:bg-primary-light/40",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                    "disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border/70 disabled:hover:bg-card",
                  )}
                >
                  <Store className="h-4 w-4 shrink-0 text-primary-text" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate font-semibold text-foreground">{site.name}</span>
                  <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary-text">
                    <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                    {/* The words give way to the icon when the row is short; a
                        cart disables the button and the note says why. */}
                    <span className={cart.length > 0 ? "@max-[48rem]:sr-only" : "@max-[30rem]:sr-only"}>
                      Cambiar sede
                    </span>
                  </span>
                </button>
              ) : (
                <span
                  title={site.name}
                  className="inline-flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 text-[13px]"
                >
                  <Store className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate font-semibold text-foreground">{site.name}</span>
                </span>
              )}
              {siteCashRegisters.length === 1 && (
                <span
                  className="inline-flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 text-[13px]"
                  title={`Caja: ${siteCashRegisters[0].name}`}
                >
                  <Wallet className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate text-foreground">
                    {siteCashRegisters[0].name}
                  </span>
                </span>
              )}
              {siteCashRegisters.length > 1 && (
                <Select
                  value={selectedCashRegisterId ?? ""}
                  onChange={selectCashRegister}
                  placeholder="Caja"
                  disabled={cartLocked}
                  options={siteCashRegisters.map((register) => ({
                    value: register.id,
                    label: register.name,
                  }))}
                  className="min-w-[7rem] max-w-[14rem] flex-1"
                />
              )}
              {site.change && cart.length > 0 && (
                <span className="w-40 text-xs leading-4 text-muted-foreground @max-[30rem]:w-full">
                  Pausa o termina la venta para cambiar de sede
                </span>
              )}
              {cart.length > 0 && (
                <span
                  className={cn(
                    "ml-auto shrink-0 text-[13px] text-muted-foreground tabular-nums max-lg:hidden @max-[30rem]:hidden",
                    // The note takes this room; the cart header keeps the count.
                    site.change && "hidden",
                  )}
                >
                  {cart.length} en carrito
                </span>
              )}
            </div>

            {/* Unified search & scanner — types to filter the grid, Enter scans/adds */}
            <div className="@container flex shrink-0 flex-col gap-2 p-4 border-b border-border/60 bg-muted/15 max-lg:px-0 max-lg:pt-2 max-lg:bg-transparent">
              {/* Intrinsic wrap, like FilterBar: Favoritos and the category select share a row under the search when narrow. */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[14rem] flex-[999_1_16rem]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    ref={registerScannerInput}
                    placeholder="Escanear o buscar por nombre, SKU o código..."
                    value={searchQuery}
                    onChange={(e) => {
                      handleSearchChange(e.target.value);
                      if (scanFeedback.message) {
                        setScanFeedback(DEFAULT_SCAN_FEEDBACK);
                      }
                    }}
                    onKeyDown={handleScannerKeyDown}
                    disabled={isScannerBlocked}
                    className="pl-9 h-10 sm:h-9 rounded-lg text-sm"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  aria-pressed={showFavoritesOnly}
                  size="md"
                  onClick={() => {
                    setShowFavoritesOnly((c) => !c);
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "shrink-0 rounded-lg",
                    showFavoritesOnly &&
                      "border-primary/40 bg-primary/10 text-foreground hover:border-primary/50 hover:bg-primary/15 hover:text-foreground",
                  )}
                >
                  <Star
                    className={cn(
                      "w-3.5 h-3.5",
                      showFavoritesOnly && "fill-warning text-warning-text",
                    )}
                  />
                  Favoritos
                </Button>
                <Select
                  value={selectedFilter}
                  onChange={(value) => {
                    setSelectedFilter(value);
                    setCurrentPage(1);
                  }}
                  // "Todas las categorías" needs 138px of text plus the trigger's
                  // own padding and chevron: below 200px the label clipped. The
                  // floor only applies from xl, where the panel is wide enough to
                  // pay for it without starving the search field.
                  className="min-w-0 flex-[1_1_10rem] xl:min-w-[12.5rem]"
                  placeholder="Todas las categorías"
                  options={filterOptions}
                />
              </div>
              <p className="hidden text-[13px] text-muted-foreground lg:block">
                Escribe 3* antes de escanear para agregar 3 unidades.
              </p>
              {categoriesFailed && (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-danger-text">
                  <span>No se pudieron cargar las categorías.</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void refetchCategories()}>
                    Reintentar
                  </Button>
                </div>
              )}
              {scanFeedback.message && (
                <p
                  role="status"
                  className={cn(
                    "text-[13px] font-medium",
                    {
                      idle: "text-muted-foreground",
                      success: "text-success-text",
                      warning: "text-warning-text",
                      error: "text-danger-text",
                    }[scanFeedback.tone],
                  )}
                >
                  {scanFeedback.message}
                </p>
              )}
            </div>

            {/* Product Grid */}
            {/* Below lg the panel is exactly the shell's content box, so this area scrolls and the pager stays put. */}
            <div ref={capacityAreaRef} data-testid="pos-capacity-area" className="min-h-0 flex-1 overflow-y-auto p-4 max-lg:px-0 lg:overflow-visible">
              <div
                ref={productGridRef}
                style={{ gridTemplateColumns: posGridTemplateColumns(isPhoneViewport) }}
                className={cn(
                  "grid",
                  POS_GRID_ROW_CLASSES,
                  "transition-opacity duration-150",
                  isFetching && !searching ? "opacity-60" : "opacity-100",
                )}
              >
                {productsFailed ? (
                  <ErrorState
                    className="col-span-full"
                    message={getApiErrorMessage(productsError, "No se pudieron cargar los productos.")}
                    retryLabel="Reintentar"
                    onRetry={() => void refetchProducts()}
                  />
                ) : searching || isPlaceholderData ? (
                  <LoadingState icon={<Package className="w-4 h-4 text-muted-foreground" />} message="Buscando productos..." />
                ) : visibleProducts.length > 0 ? (
                  visibleProducts.map((product) => (
                    <ProductCard
                      key={product.id}
                      mode="pos"
                      product={product}
                      onClick={() => addToCart(product as Product)}
                      isFavorite={favoriteProductIds.includes(product.id)}
                      onToggleFavorite={() => toggleFavoriteProduct(product.id)}
                    />
                  ))
                ) : (
                  <div className="col-span-full flex min-h-[200px] flex-col items-center justify-center gap-3">
                    <EmptyState
                      className="min-h-0"
                      icon={<Package className="w-6 h-6 text-muted-foreground/30" />}
                      title={emptyTitle}
                    />
                    {(showFavoritesOnly || debouncedSearch || selectedFilter) && (
                      <Button type="button" variant="secondary" size="sm" onClick={clearProductFilters}>
                        {debouncedSearch && !showFavoritesOnly && !selectedFilter
                          ? "Limpiar búsqueda"
                          : "Quitar filtros"}
                      </Button>
                    )}
                  </div>
                )}
              </div>

            </div>

            {/* Always reserve the pager area so counts cannot resize the grid. */}
            <div data-testid="pos-pager" className="flex min-h-[64px] shrink-0 items-center border-t border-border/60 px-4 py-2.5">
              {totalPages > 1 && (
                <div className="w-full">
                  <Pagination
                    pinned={false}
                    className="[&>div]:flex-wrap [&>div]:justify-center"
                    currentPage={visibleCurrentPage}
                    totalPages={totalPages}
                    onPageChange={goToPage}
                    totalItems={totalProducts}
                    pageSize={pageSize}
                    itemLabel="producto"
                    isDisabled={isFetching}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Cart Panel (Desktop) */}
        <div className="hidden lg:flex min-h-0 lg:h-full flex-col">
          <div className="@container h-auto min-h-0 overflow-hidden rounded-2xl border border-border/70 bg-card lg:h-full flex flex-col">
            {/* Cart Header */}
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border/60">
              <div className="flex items-center gap-1.5 shrink-0">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  Carrito
                </h2>
                {cart.length > 0 && (
                  <span className="text-[13px] text-muted-foreground tabular-nums">
                    {cart.length}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowPausedSalesModal(true)}
                  className="h-8 px-2.5 text-xs font-medium tabular-nums"
                >
                  <Play className="w-3.5 h-3.5 @max-[20rem]:hidden" aria-hidden="true" />
                  Reanudar ({pausedSales.length})
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handlePauseSale}
                  disabled={cart.length === 0 || cartLocked}
                  className="h-8 px-2.5 text-xs font-medium"
                >
                  <Pause className="w-3.5 h-3.5 @max-[20rem]:hidden" aria-hidden="true" />
                  Pausar
                </Button>
              </div>
            </div>

            {/* Cart Items */}
            <div className="scrollbar-app max-h-[55vh] overflow-y-auto p-4 space-y-2 lg:flex-1 lg:min-h-0 lg:max-h-none">
              {cart.length === 0 ? (
                <EmptyState icon={<ShoppingCart className="w-6 h-6 text-muted-foreground/30" />} title="Carrito vacío" subtitle="Agrega productos para comenzar" />
              ) : (
                cart.map((item) => (
                  <CartLine
                    key={item.productId}
                    item={item}
                    onQuantityChange={updateQuantity}
                    onDiscount={openDiscountModal}
                    onRemove={removeFromCart}
                  />
                ))
              )}
            </div>

            {/* Cart Footer */}
            <div className="p-4 border-t border-border/60 bg-muted/10 space-y-3 shrink-0">
              {/*
                Two columns: who pays and how on the left, the bill and its
                button on the right. The 18rem panel at 1024px cannot hold both,
                so there they stack.
              */}
              <div
                data-testid="pos-checkout-block"
                className="grid gap-3 @[20rem]:grid-cols-2 @[20rem]:gap-0"
              >
                <div
                  data-testid="pos-payer"
                  className="min-w-0 space-y-2 @[20rem]:border-r @[20rem]:border-border/60 @[20rem]:pr-3"
                >
                  <button
                    type="button"
                    onClick={() => setShowCustomerModal(true)}
                    title={selectedCustomerName || undefined}
                    className={cn(
                      "flex h-10 w-full min-w-0 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors duration-150 ease-out",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                      selectedCustomer
                        ? "border-primary/40 bg-primary/10 text-foreground"
                        : "border-border/80 bg-muted/20 dark:bg-background/50 text-muted-foreground hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground",
                    )}
                  >
                    <span className={cn("shrink-0", selectedCustomer ? "text-primary-text" : "text-muted-foreground")}>
                      <User className="w-4 h-4" />
                    </span>
                    <span className="min-w-0 truncate tracking-tight">
                      {selectedCustomerName || "Sin cliente"}
                    </span>
                  </button>
                  <div className="grid grid-cols-2 @[20rem]:grid-cols-1">
                    <PaymentMethodCards
                      selectedMethod={selectedPaymentMethod}
                      onMethodChange={selectPaymentMethod}
                    />
                    <FinanceRow
                      label="Financiar"
                      onClick={openFinanceConfirm}
                      disabled={cart.length === 0 || !selectedCustomer || cartLocked}
                      title={
                        !selectedCustomer
                          ? "Selecciona un cliente para financiar"
                          : undefined
                      }
                    />
                  </div>
                </div>

                <div
                  data-testid="pos-summary"
                  className="flex min-w-0 flex-col gap-3 @[20rem]:pl-3"
                >
                  <div className="space-y-1.5 text-sm text-muted-foreground tabular-nums @[20rem]:pt-2 @[28rem]:text-base">
                    <div className="flex flex-wrap justify-between gap-x-2">
                      <span>Subtotal</span>
                      <span className="ml-auto">{formatCurrency(subtotalBeforeDiscounts)}</span>
                    </div>
                    {footerDiscount > 0 && (
                      <div className="flex flex-wrap justify-between gap-x-2 text-success-text">
                        <span>Descuento</span>
                        <span className="ml-auto font-medium">-{formatCurrency(footerDiscount)}</span>
                      </div>
                    )}
                    {Math.round(taxAmount) !== 0 && (
                      <div className="flex flex-wrap justify-between gap-x-2">
                        <span>Impuestos</span>
                        <span className="ml-auto">{formatCurrency(taxAmount)}</span>
                      </div>
                    )}
                  </div>
                  <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 border-t border-border/60 pt-3">
                    <span className="text-sm font-semibold text-foreground @[28rem]:text-base">Total</span>
                    <span
                      data-testid="pos-cart-total"
                      className="stat-number ml-auto whitespace-nowrap text-2xl font-semibold leading-none tracking-tight text-foreground tabular-nums @[28rem]:text-3xl"
                    >
                      {formatCurrency(total)}
                    </span>
                  </div>
                  <Button
                    ref={finishSaleButtonRef}
                    // The key wraps under the label where the column is narrow.
                    className="h-14 w-full flex-wrap content-center gap-y-0 whitespace-nowrap rounded-lg px-2 text-base font-semibold sm:h-14"
                    aria-keyshortcuts="F2"
                    onClick={openPaymentModal}
                    disabled={cart.length === 0 || cartLocked}
                    loading={checkingOut || createSale.isPending}
                  >
                    {/* One item, so only the key can wrap away. */}
                    <span className="flex items-center gap-2">
                      <ShoppingCart className="h-5 w-5" aria-hidden="true" />
                      Finalizar venta
                    </span>
                    <kbd
                      aria-hidden="true"
                      className="hidden shrink-0 items-center rounded border border-border/70 bg-background px-1.5 py-0.5 id-text text-xs font-medium text-muted-foreground lg:inline-flex"
                    >
                      F2
                    </kbd>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Cart Floating Bar */}
      <MobileCartFloatingBar
        cart={cart}
        total={total}
        onClick={() => setIsMobileCartOpen(true)}
      />

      {/* Mobile Cart Drawer (dynamic chunk, mounted only while open) */}
      {isMobileCartOpen && (
        <MobileCartDrawer
          isOpen={isMobileCartOpen}
          onClose={() => setIsMobileCartOpen(false)}
          cart={cart}
          subtotal={subtotal}
          taxAmount={taxAmount}
          discountAmount={discountAmount}
          total={total}
          selectedCustomerName={selectedCustomerName}
          onOpenCustomerModal={() => {
            setOpenedFromMobileCart(true);
            setIsMobileCartOpen(false);
            setShowCustomerModal(true);
          }}
          pausedSalesCount={pausedSales.length}
          onOpenPausedSales={() => {
            setOpenedFromMobileCart(true);
            setIsMobileCartOpen(false);
            setShowPausedSalesModal(true);
          }}
          onPauseSale={handlePauseSale}
          selectedPaymentMethod={selectedPaymentMethod}
          onPaymentMethodChange={selectPaymentMethod}
          onUpdateQuantity={updateQuantity}
          onOpenDiscountModal={(productId) => {
            setOpenedFromMobileCart(true);
            setIsMobileCartOpen(false);
            openDiscountModal(productId);
          }}
          onRemoveFromCart={removeFromCart}
          onCheckout={async () => {
            // Stay on the cart if a quantity or price still needs review.
            if (await openPaymentModal()) {
              setOpenedFromMobileCart(true);
              setIsMobileCartOpen(false);
            }
          }}
          onFinance={() => {
            if (!openFinanceConfirm()) return;
            setOpenedFromMobileCart(true);
            setIsMobileCartOpen(false);
          }}
          canFinance={Boolean(selectedCustomer) && !cartLocked}
          isFinancing={createPosLoan.isPending}
          isPending={checkingOut || createSale.isPending}
        />
      )}

      {/*
        Undo bar. Sits above the mobile floating bar and inside the safe area,
        because the whole point is that it is reachable with a thumb right after
        the tap that removed the line by accident.
      */}
      {cartUndo.lastRemoval && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-[calc(var(--safe-bottom)+5.5rem)] z-[80] mx-auto flex w-[min(24rem,calc(100%-2rem))] items-center justify-between gap-3 rounded-xl border border-border/80 bg-card px-4 py-3 shadow-lg animate-fade-in-up lg:bottom-[calc(var(--safe-bottom)+1.5rem)]"
        >
          <span className="min-w-0 truncate text-sm text-foreground">
            {cartUndo.lastRemoval.item.product.name} eliminado
          </span>
          <button
            type="button"
            onClick={cartUndo.undoRemove}
            className="min-h-10 shrink-0 rounded-lg px-3 text-sm font-semibold text-primary-text transition-colors hover:bg-primary-light active:bg-primary-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            Deshacer
          </button>
        </div>
      )}

      {/* Customer Modal */}
      <Modal
        isOpen={showCustomerModal}
        onClose={closeCustomerModal}
        title="Seleccionar cliente"
        size="md"
      >
        <div className="space-y-3">
          <SearchField
            value={customerSearch}
            onChange={setCustomerSearch}
            placeholder="Buscar cliente por nombre o documento..."
            inputClassName="h-9 text-sm"
          />
          <div className="scrollbar-app max-h-[26rem] overflow-y-auto space-y-1.5 pr-1">
            <button
              type="button"
              aria-pressed={selectedCustomer === ""}
              className={customerOptionClass(selectedCustomer === "")}
              onClick={() => pickCustomer(null)}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="text-sm font-medium text-foreground truncate">
                  Sin cliente
                </span>
                {selectedCustomer === "" && (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                  />
                )}
              </span>
              <span className="text-[13px] text-muted-foreground shrink-0">
                Sin cliente asignado
              </span>
            </button>
            {customersFailed ? (
              <ErrorState
                className="min-h-0 py-4"
                message={getApiErrorMessage(customersError, "No se pudieron cargar los clientes.")}
                retryLabel="Reintentar"
                onRetry={() => void refetchCustomers()}
              />
            ) : customersPending ? (
              <p role="status" className="py-6 text-center text-[13px] text-muted-foreground">
                Buscando clientes…
              </p>
            ) : customers.length > 0 ? (
              customers.map((customer) => {
                const isSelected = selectedCustomer === customer.id;
                return (
                  <button
                    key={customer.id}
                    type="button"
                    aria-pressed={isSelected}
                    className={customerOptionClass(isSelected)}
                    onClick={() => pickCustomer(customer)}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium text-foreground truncate">
                        {customer.name}
                      </span>
                      {isSelected && (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                        />
                      )}
                    </span>
                    <span className="text-[13px] text-muted-foreground tabular-nums shrink-0">
                      {customer.documentNumber}
                    </span>
                  </button>
                );
              })
            ) : appliedCustomerSearch ? (
              <div className="flex flex-col items-center gap-3 py-6 text-center">
                <p className="text-[13px] text-muted-foreground">
                  No encontramos clientes con «{appliedCustomerSearch}»
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={() => setCustomerSearch("")}>
                  Ver todos los clientes
                </Button>
              </div>
            ) : (
              <p className="py-6 text-center text-[13px] text-muted-foreground">
                No hay clientes registrados
              </p>
            )}
          </div>
        </div>
      </Modal>

      {showPaymentModal && (
        <PaymentConfirmationModal
          isOpen={showPaymentModal}
          onClose={() => {
            // A validation or submission already owns this cart: dismissing the
            // dialog would hide the only surface that reports the outcome.
            if (checkingOutRef.current || createSale.isPending) return;
            setShowPaymentModal(false);
            setOpenedFromMobileCart(false);
          }}
          onConfirm={handleCheckout}
          cart={cart}
          subtotal={subtotalBeforeDiscounts}
          discountTotal={discountTotal}
          taxAmount={taxAmount}
          total={total}
          selectedMethod={selectedPaymentMethod}
          paymentMethods={paymentMethods}
          onPaymentMethodChange={(methods) => {
            if (!cartIsLocked()) setPaymentMethods(methods);
          }}
          loading={checkingOut || createSale.isPending}
          customerName={
            selectedCustomer ? (selectedCustomerName ?? undefined) : "Sin cliente"
          }
          saleNumber={lastSale?.saleNumber}
        />
      )}

      {/* Receipt Success Modal */}
      {lastSale && (
        <Modal
          isOpen={showReceiptModal}
          onClose={() => setShowReceiptModal(false)}
          title="Venta registrada"
          size="lg"
        >
          <div className="space-y-5">
            <div className="text-center py-5 rounded-xl border border-success/30 bg-success/10">
              <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-success flex items-center justify-center">
                <Printer className="w-7 h-7 text-white" />
              </div>
              <p className="text-sm text-muted-foreground tabular-nums">
                Comprobante #{lastSale.saleNumber}
              </p>
            </div>

            <dl className="divide-y divide-border/60">
              {[
                {
                  label: "Cliente",
                  value: lastSale.customer?.name || "Sin cliente",
                },
                { label: "Método", value: receiptMethodLabel(lastSale) },
                {
                  label: "Productos",
                  value: `${lastSale.items.length} producto(s)`,
                },
                { label: "Total", value: formatCurrency(lastSale.total), strong: true },
                ...(lastSale.amountPaid != null && lastSale.amountPaid > 0
                  ? [
                      { label: "Pagado", value: formatCurrency(lastSale.amountPaid) },
                      ...(lastSale.change != null && Number(lastSale.change) !== 0
                        ? [{ label: "Cambio", value: formatCurrency(lastSale.change), strong: true }]
                        : []),
                    ]
                  : []),
              ].map(({ label, value, strong }) => (
                <div key={label} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd
                    className={cn(
                      "min-w-0 text-right tabular-nums [overflow-wrap:anywhere]",
                      strong
                        ? "stat-number text-lg font-semibold text-primary-text"
                        : "font-medium text-foreground",
                    )}
                  >
                    {value}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="flex flex-col sm:flex-row gap-3 justify-end pt-2 border-t border-primary/20">
              <Button
                variant="secondary"
                onClick={() => {
                  setShowReceiptModal(false);
                  setLastSale(null);
                }}
                className="sm:w-auto"
              >
                Cerrar
              </Button>
              <Button variant="secondary" onClick={handleDownloadReceipt}>
                <FileDown className="w-4 h-4" /> Descargar PDF
              </Button>
              <Button onClick={handleOpenReceipt}>
                <Printer className="w-4 h-4" /> Ver / imprimir
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Discount Modal */}
      {editingDiscount && (
        <DiscountModal
          isOpen
          item={cart.find((item) => item.productId === editingDiscount) ?? null}
          canOverridePrice={canOverridePrice}
          onClose={handleCloseDiscountModal}
          onApplyDiscount={updateItemDiscount}
          onApplyDiscountPercent={updateItemDiscountPercent}
          onApplyPrice={updateItemPrice}
        />
      )}

      {/* Paused Sales Modal */}
      <PausedSalesModal
        isOpen={showPausedSalesModal}
        onClose={() => {
          setShowPausedSalesModal(false);
          if (openedFromMobileCart) {
            setIsMobileCartOpen(true);
            setOpenedFromMobileCart(false);
          }
        }}
        pausedSales={pausedSales}
        onResume={handleResumeSale}
        onDelete={handleDeletePausedSale}
      />

      <ConfirmDialog
        isOpen={showFinanceConfirm}
        onClose={() => {
          // A pending initiation must not be abandoned: the request is already
          // on its way and the debt may exist without the cart that started it.
          if (financingRef.current) return;
          setShowFinanceConfirm(false);
          if (financeCompletedRef.current) {
            financeCompletedRef.current = false;
            return;
          }
          if (openedFromMobileCart) {
            setIsMobileCartOpen(true);
            setOpenedFromMobileCart(false);
          }
        }}
        onConfirm={handleFinanceSale}
        title="Confirmar venta financiada"
        message={`Se iniciará una venta financiada a nombre de ${
          selectedCustomerName ?? "el cliente seleccionado"
        }. Monto a financiar: ${formatCurrency(total)} (calculado en el POS; el total final lo confirma el servidor).`}
        confirmText="Financiar venta"
      />
    </>
  );
}
