export type ProductType = "PRODUCT" | "SERVICE";

export interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  description: string | null;
  /** Absent for a cashier: the server sends no cost to that role. */
  costPrice?: number;
  salePrice: number;
  /** Active promotion on the product (backend-computed effectiveSalePrice derives from these) */
  promotionType?: "PERCENTAGE" | "FIXED_PRICE" | null;
  promotionValue?: number | null;
  /** Backend-computed promo price (null when no active promotion) */
  effectiveSalePrice?: number | null;
  taxRate: number;
  effectiveTaxRate?: number;
  stock: number;
  /**
   * Server-computed units that can still leave (stock minus reservations). With a
   * `locationId` query it is that site's figure; absent on older payloads.
   */
  availableStock?: number;
  minStock: number;
  /** Merchandise or sold labour. Absent means merchandise. */
  type?: ProductType;
  /** Whether this item's stock is managed. Absent means yes, matching the backend default. */
  tracksStock?: boolean;
  imageUrl: string | null;
  categoryId: string;
  category?: Category;
  preferredSupplierId?: string | null;
  organizationId?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  /**
   * Backend-computed low-stock flag (products service). Absent means the payload predates
   * the field; render it as-is and never re-derive it from `stock`/`minStock`, because the
   * rule is the server's (an untracked item is never low on stock).
   */
  isLowStock?: boolean;
}

export interface Category {
  id: string;
  name: string;
  description: string | null;
  defaultTaxRate: number | null;
  active: boolean;
  productCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  name: string;
  documentType: string;
  documentNumber: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  referencia: string | null;
  placaMoto: string | null;
  segment: "VIP" | "FREQUENT" | "OCCASIONAL" | "INACTIVE";
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SaleUser {
  id: string;
  name: string;
  email: string;
}

export interface Sale {
  id: string;
  saleNumber: number;
  customerId: string | null;
  customer?: Customer;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  total: number;
  amountPaid: number | null;
  change: number | null;
  status: "OPEN" | "CLOSED" | "COMPLETED" | "CANCELLED" | "RETURNED_PARTIAL";
  userId: string;
  user?: SaleUser;
  items: SaleItem[];
  payments?: Payment[];
  /** A POS-financed sale: settled through the linked money loan, no cash rows. */
  financed?: boolean;
  /**
   * The site the sale was made at, stored with the sale. `null` on sales made
   * before site attribution, so the history never guesses the default site.
   */
  originSite?: { id: string; name: string } | null;
  /** S13: the register the sale was charged at; null on legacy sales. */
  cashRegisterId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Payment {
  id: string;
  saleId: string;
  method: "CASH" | "CARD" | "TRANSFER";
  amount: number;
  createdAt: string;
}

export interface SaleItem {
  id: string;
  saleId: string;
  productId: string;
  product?: Product;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  discountAmount: number;
  subtotal: number;
  total: number;
}

export interface PurchaseOrderTemplate {
  deliveryAddress: string;
  paymentTerms: string;
  terms: string;
  footer: string;
}

export interface Settings {
  organization: {
    name: string;
    logoUrl: string | null;
    taxId?: string | null;
    phone?: string | null;
    address?: string | null;
  };
  invoicing: {
    printHeader: string;
    printFooter: string;
  };
  receipt: {
    prefix: string | null;
  };
  /** The business's purchase order template; an empty delivery address means the business address. */
  purchaseOrder: PurchaseOrderTemplate;
  locale: {
    currency: string;
    locale: string;
    timezone: string;
  };
  custom: Record<string, unknown>;
}

export interface AppliedRange {
  startDate: string | null;
  endDate: string | null;
  timezone: string;
}

export interface ReportEnvelope<T> {
  data: T;
  appliedRange: AppliedRange;
  comparisonRange?: AppliedRange;
}

export interface FinancialDataQuality {
  snapshotBackedItems: number;
  excludedItems: number;
  excludedQuantity: number;
}

export interface FinancialProductMargin {
  productId: string;
  productName: string;
  categoryName: string;
  quantity: number;
  netRevenue: string;
  cogs: string;
  grossProfit: string;
  marginPercentage: number | null;
}

export interface FinancialReport {
  netIncome: string;
  /**
   * Revenue of the items that carry a cost snapshot. The profit lines below are
   * computed from it, so only this revenue reconciles with `cogs`.
   */
  attributableRevenue: string;
  tax: string;
  cogs: string;
  grossProfit: string;
  grossMarginPercentage: number | null;
  operatingExpenses: string;
  netProfit: string;
  netMarginPercentage: number | null;
  products: FinancialProductMargin[];
  dataQuality: FinancialDataQuality;
}

export interface FinancialDelta {
  absolute: string;
  percentage: number | null;
}

export interface FinancialOverview {
  current: FinancialReport;
  previous: FinancialReport;
  deltas: Record<string, FinancialDelta>;
  appliedRange: AppliedRange;
  comparisonRange: AppliedRange;
}

export interface CashFlowReport {
  accountingBasis: string;
  /**
   * Collections minus expense payments, computed by the server. Optional so a
   * response from an older deployment still renders the two totals.
   */
  netFlow?: string;
  collections: {
    total: string;
    byPaymentMethod: Array<{ paymentMethod: string; total: string; count: number }>;
  };
  expensePayments: {
    total: string;
    byPaymentMethod: Array<{ paymentMethod: string; total: string; count: number }>;
  };
  appliedRange: AppliedRange;
}

export interface InventorySnapshotReport {
  isCurrentSnapshot: boolean;
  valuationBasis: string;
  current: {
    stockQuantity: number;
    stockValue: string;
    retailValue: string;
    potentialProfit: string;
  };
  movements: { totalQuantity: number; byType: Record<string, number> };
  appliedRange: AppliedRange;
}

export interface DashboardData {
  totalSales: number;
  totalRevenue: number;
  totalProducts: number;
  totalCustomers: number;
  lowStockProducts: number;
  trends: {
    totalSales: number | null;
    totalRevenue: number | null;
    totalCustomers: number | null;
  };
  previousPeriod?: {
    revenue: number;
    sales: number;
  };
  recentSales: Array<{
    id: string;
    saleNumber: number;
    total: number;
    status: string;
    createdAt: string;
    customer?: { id: string; name: string } | null;
    items: Array<{
      id: string;
      quantity: number;
      total: number;
      product: { id: string; name: string };
    }>;
  }>;
  appliedRange: AppliedRange;
  comparisonRange?: AppliedRange;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    /**
     * Server-computed low-stock total for the same filters, independent of pagination.
     * Only the products list serves it today, so it stays optional for every other
     * paginated endpoint.
     */
    lowStockCount?: number;
  };
}

export interface CartItem {
  productId: string;
  product: Product;
  quantity: number;
  unitPrice: number;
  /** Snapshot of product.salePrice at add-to-cart time — original price before any override */
  originalUnitPrice: number;
  discountAmount: number;
  /** When set, discount scales with quantity: amount = price × qty × percent / 100 */
  discountPercent?: number;
  /** Snapshot of product.stock at add-to-cart time — used to cap quantity in POS */
  availableStock: number;
}

export interface SearchProductResult {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  salePrice: number;
  promotionType?: "PERCENTAGE" | "FIXED_PRICE" | null;
  promotionValue?: number | null;
  effectiveSalePrice?: number | null;
  stock: number;
  imageUrl: string | null;
  category: { name: string };
  isLowStock: boolean;
}

export interface SaleByPaymentMethod {
  paymentMethod: string;
  total: number;
  subtotal: number;
  count: number;
}

export interface SaleByCategory {
  category: string;
  total: number;
  quantity: number;
}

export interface SaleByCategoryDaily {
  date: string;
  category: string;
  total: number;
  quantity: number;
}

export interface TopSellingProduct {
  productId: string;
  productName: string;
  quantity: number;
  total: number;
  stock: number;
}

export interface CustomerStatistics {
  totalCustomers: number;
  activeCustomers: number;
  topCustomers: Array<{
    customerId: string;
    customerName: string;
    totalSales: number;
    totalRevenue: number;
  }>;
  appliedRange: AppliedRange;
  comparisonRange?: AppliedRange;
}

export interface DailySale {
  date: string;
  total: number;
  subtotal: number;
  tax: number;
  count: number;
}

/** `GET /reports/users/performance` — sales per seller for one period. */
export interface UserPerformanceRow {
  userId: string;
  userName: string;
  salesCount: number;
  revenue: number;
  avgTicket: number;
  uniqueCustomers: number;
  comparison?: {
    revenuePct: number | null;
    salesPct: number | null;
  };
}

export interface UserPerformanceReport {
  data: UserPerformanceRow[];
  appliedRange: AppliedRange;
  comparisonRange?: AppliedRange;
}

/**
 * `GET /reports/daily-report` — the payload the intelligence daily report sends.
 * Prisma `Decimal` values arrive as strings; the page formats them and never
 * re-derives an amount.
 */
export interface DailyReportSaleItem {
  quantity: number;
  unitPrice: string;
  total: string;
  product: { name: string; sku: string } | null;
}

export interface DailyReportSale {
  id: string;
  saleNumber: number;
  createdAt: string;
  total: string;
  customer: { name: string; documentNumber: string } | null;
  items: DailyReportSaleItem[];
}

export interface DailyReportExpense {
  id: string;
  date: string;
  description: string;
  total: string;
  status: string;
  label: { name: string } | null;
}

export interface DailyReportLowStockProduct {
  id: string;
  name: string;
  sku: string;
  type: string;
  tracksStock: boolean;
  stock: number;
  minStock: number;
}

export interface DailyReportPurchaseOrder {
  id: string;
  orderNumber: number;
  status: string;
  total: string;
  supplier: { name: string } | null;
}

export interface DailyReportLoan {
  id: string;
  type: string;
  amount: string;
  balance: string;
  dueAt: string | null;
  reason: string;
  customer: string | null;
  supplier: string | null;
}

export interface DailyReport {
  cutoff: string;
  date: string;
  timezone: string;
  salesTotal: string;
  expenseTotal: string;
  sales: DailyReportSale[];
  expenses: DailyReportExpense[];
  lowStock: DailyReportLowStockProduct[];
  purchaseOrders: DailyReportPurchaseOrder[];
  loans: DailyReportLoan[];
}

export interface ImportStartResponse {
  jobId: string;
  totalRows: number;
  detectedColumns: string[];
  columnMapping: Record<string, string>;
}

export interface ImportWarning {
  rowIndex: number;
  warningCode: string;
  message: string;
}

export interface ImportEvent {
  type: "SUCCESS" | "ERROR" | "WARNING" | "INFO";
  message: string;
  rowIndex: number;
  timestamp: string;
}

/** The four entity sheets processed by the multi-sheet importer. */
export type ImportSheetId = "productos" | "clientes" | "proveedores" | "usuarios";

/** Per-sheet lifecycle sub-status inside a job's per-sheet breakdown. */
export type ImportSheetSubStatus =
  | "PENDING"
  | "PROCESSING"
  | "COMPLETED"
  | "REJECTED"
  | "FAILED";

export interface ImportRowError {
  row?: number;
  rowIndex?: number;
  /** Originating sheet for the failed row. Present on multi-sheet imports. */
  sheetId?: ImportSheetId;
  code?: string;
  errorCode?: string;
  message: string;
  field?: string;
  retried: boolean;
  retriedSuccess?: boolean;
  editableFields: string[];
}

/** A row error from a multi-sheet import, always carrying its sheetId. */
export interface ImportSheetRowError {
  row?: number;
  rowIndex?: number;
  sheetId: ImportSheetId;
  code?: string;
  errorCode?: string;
  message: string;
  field?: string;
  /** Which record the row is. */
  subject?: string;
  /** What the failing cell said; never a password. */
  value?: string;
  /** Written editable cells of the row, by field; never a password. */
  rowData?: Record<string, string>;
  mappedData?: Record<string, unknown>;
  editableFields: string[];
  retried: boolean;
  retriedSuccess?: boolean;
  correlationId?: string;
}

/** Per-sheet counters and sub-status returned in a job's per-sheet breakdown. */
export interface ImportSheetStatus {
  sheetId: ImportSheetId;
  status: ImportSheetSubStatus;
  totalRows: number;
  processedRows: number;
  imported: number;
  skipped: number;
  errors: number;
  warnings: number;
  /** Existing products changed. */
  updated: number;
  /** Existing products the file left equal. */
  unchanged: number;
  notices: ImportNotice[];
  missingRequiredFields?: string[];
  /** Set when the missing columns alone do not say why. */
  rejectionMessage?: string;
  planLimitRejected?: boolean;
  planLimitMessage?: string;
  roleRejected?: boolean;
  roleRejectedMessage?: string;
}

export type ImportNoticeCode =
  | "UNKNOWN_COLUMNS"
  | "DUPLICATE_COLUMNS"
  | "DISABLED_COLUMNS"
  | "COST_INFERRED"
  | "SKU_GENERATED"
  | "CATEGORY_CREATED"
  | "CATEGORY_REACTIVATED"
  | "TAX_INHERITED"
  | "NOT_UPDATED_FIELDS"
  | "INVALID_IMAGE_URL";

/** Something a sheet ignored or assumed, aggregated over its rows. */
export interface ImportNotice {
  code: ImportNoticeCode;
  /** Spanish, sentence case, complete: rendered as is. */
  message: string;
  /** Rows affected, or number of columns or categories. */
  count: number;
  /** First 5 Excel row numbers; empty when it is about columns. */
  rows: number[];
  /** Column headers or category names, first 20. */
  items: string[];
}

export interface ImportPreviewSheet {
  sheetId: ImportSheetId;
  totalRows: number;
  /** 0 when the sheet is rejected. */
  willCreate: number;
  /** Rows to create with a valid photo address. */
  newImages: number;
  errorCount: number;
  rejected: boolean;
  rejectionMessage?: string;
  missingRequiredFields: string[];
  /** A null field is an ignored column. */
  columns: { header: string; field: string | null }[];
  notices: ImportNotice[];
  /** First 100 rows that would fail. */
  errors: {
    row: number;
    code: string;
    message: string;
    field?: string;
    subject?: string;
    value?: string;
  }[];
  /** First 5 creatable rows, field -> value as it will be saved. */
  sample: { row: number; values: Record<string, string> }[];
  /** Rows whose product already exists; null when there is none. */
  existing: ImportExisting | null;
}

/** What an update does with the stock the file writes. */
export type ImportStockChoice = "keep" | "add" | "replace";

/** Which existing products get the photo of the file. */
export type ImportImageChoice = "missing" | "replace";

/** What the person chose for the products that already exist. */
export interface ImportProductChoice {
  existing: "skip" | "update";
  stock: ImportStockChoice;
  /** Only set when there are several sites. */
  locationId?: string;
  /** Unset is "missing". */
  images?: ImportImageChoice;
}

export interface ImportSite {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface ImportExisting {
  matched: number;
  /** At least one written field differs, stock aside. */
  withChanges: number;
  /** Rows of `withChanges` by the field that differs. */
  changesByField?: Record<ImportStockChoice, Record<string, number>>;
  /** A written quantity on a tracked product. */
  withStock: number;
  /** Rows with a valid photo address, and how many of their products have one. */
  withImage: { total: number; alreadyHave: number };
  /** First 100 rows that would fail if updating, and with which choices. */
  blocked: {
    row: number;
    code: string;
    message: string;
    field?: string;
    subject?: string;
    value?: string;
    choices: ImportStockChoice[];
  }[];
  blockedCount: Record<ImportStockChoice, number>;
  /** Rows that would change something, at the default site. */
  willUpdate: Record<ImportStockChoice, number>;
  /** Created or reactivated only if updating; first 20. */
  newCategories: string[];
  /** Writable by the person; one entry means there is nothing to choose. */
  sites: ImportSite[];
  /** First 20 rows that change, for each site and stock choice. */
  changes: {
    row: number;
    name: string;
    sku: string;
    fields: { field: string; before: string; after: string }[];
    /** `current` is the balance by site id. */
    stock?: { file: number; current: Record<string, number> };
    /** By site id, the stock choices with which the row changes something. */
    choices: Record<string, ImportStockChoice[]>;
  }[];
}

/** What importing a file would do; nothing is written until it is confirmed. */
export interface ImportPreview {
  jobId: string;
  fileName: string;
  totalRows: number;
  willCreate: number;
  errorCount: number;
  /** Rows of products that exist. */
  existingCount: number;
  ignoredSheets: string[];
  /** Only recognised sheets. */
  sheets: ImportPreviewSheet[];
}

/** Which product a photo's file name is for, or why none. */
export type ImageMatch =
  | {
      name: string;
      product: { id: string; name: string; sku: string; hasImage: boolean };
    }
  | { name: string; reason: "NOT_FOUND" | "INACTIVE" | "AMBIGUOUS"; message: string };

export interface ImageUploadResult {
  productId: string;
  status: "saved" | "skipped" | "failed";
  imageUrl?: string;
  message?: string;
}

/** What starting a multi-sheet import answers. */
export interface ImportConfirmResponse {
  jobId: string;
  totalRows: number;
  sheets: { sheetId: ImportSheetId; status: ImportSheetSubStatus; totalRows: number }[];
}

/** The photos of the address column, loaded after the rows. */
export interface ImportImages {
  status: "RUNNING" | "COMPLETED";
  total: number;
  saved: number;
  skipped: number;
  failed: number;
  /** First 100. */
  errors: { row: number; message: string }[];
}

/** Full (multi-sheet) import job status: global counters + per-sheet breakdown. */
export interface ImportFullJobStatus {
  jobId: string;
  status: "PREVIEW" | "PARSING" | "PROCESSING" | "COMPLETED" | "FAILED";
  fileName?: string;
  totalRows: number;
  processedRows: number;
  importedCount: number;
  skippedCount: number;
  updated: number;
  unchanged: number;
  errorCount: number;
  warningCount: number;
  ignoredSheets: string[];
  sheets: ImportSheetStatus[];
  errors: ImportSheetRowError[];
  /** Null when the file brings no photo to load. */
  images?: ImportImages | null;
}

export interface ImportJobStatus {
  jobId: string;
  status: "PARSING" | "PROCESSING" | "COMPLETED" | "FAILED";
  fileName?: string;
  totalRows: number;
  processedRows: number;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
  warningCount: number;
  progress: number;
  columnMapping: Record<string, string>;
  detectedColumns: string[];
  errors: ImportRowError[];
  warnings: ImportWarning[];
  recentEvents: ImportEvent[];
  createdCategories: string[];
  startedAt: string;
  completedAt?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: "ADMIN" | "CASHIER" | "INVENTORY_USER";
  active: boolean;
  createdAt: string;
  updatedAt: string;
  /** The organization's primary owner (team list); shown as "Propietario". */
  isPrimaryOwner?: boolean;
}

export interface SaleFilters {
  page?: number;
  limit?: number;
  startDate?: string;
  endDate?: string;
  status?: string;
  search?: string;
  customerId?: string;
  /** Only sales whose stored origin is this site. */
  locationId?: string;
}

export type TaskStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED";

export type TaskEventType =
  | "CREATED"
  | "UPDATED"
  | "STATUS_CHANGED"
  | "DELETED";

export type TaskDataSource = "remote" | "local-fallback" | "local-only";

export interface TaskUserRef {
  id: string;
  name: string;
}

export interface Task {
  id: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  createdById: string;
  assignedToId?: string | null;
  dueDate?: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: TaskUserRef;
  assignedTo?: TaskUserRef | null;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  type: TaskEventType;
  fromStatus?: TaskStatus | null;
  toStatus: TaskStatus;
  note?: string | null;
  createdById: string;
  createdAt: string;
  createdBy?: TaskUserRef;
}

export interface TaskListResult {
  tasks: Task[];
  source: TaskDataSource;
}

export type PurchaseOrderStatus =
  | "DRAFT"
  | "PENDING"
  | "PARTIAL_RECEIVED"
  | "RECEIVED"
  | "CANCELLED";

/**
 * A list filter: one status, `OPEN` for every order still waiting for goods, or
 * `OVERDUE` for the open orders whose expected delivery day has passed.
 */
export type PurchaseOrderStatusFilter = PurchaseOrderStatus | "OPEN" | "OVERDUE";

/** How the order reached the supplier; `WHATSAPP` is reserved for Meper Intelligence. */
export type PurchaseOrderSendChannel = "PDF" | "WHATSAPP";

export interface Supplier {
  id: string;
  name: string;
  documentNumber: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  contactName?: string | null;
  bank?: string | null;
  accountNumber?: string | null;
  accountType?: "SAVINGS" | "CHECKING" | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseOrderItem {
  id: string;
  purchaseOrderId: string;
  productId: string;
  product?: { id: string; name: string; sku: string };
  qtyOrdered: number;
  qtyReceived: number;
  unitCost: number;
  taxRate: number;
  subtotal: number;
  taxAmount: number;
}

export interface PurchaseOrder {
  id: string;
  orderNumber: number;
  supplierId: string;
  supplier?: Supplier;
  createdById: string;
  createdBy?: { id: string; name: string };
  status: PurchaseOrderStatus;
  subtotal: number;
  taxAmount: number;
  total: number;
  notes?: string | null;
  confirmedAt?: string | null;
  receivedAt?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  /** Calendar day (`YYYY-MM-DDT00:00:00.000Z`): format it with `formatCalendarDay`. */
  expectedDeliveryDate?: string | null;
  /** First time the document went to the supplier; re-sending keeps it. */
  sentAt?: string | null;
  sentVia?: PurchaseOrderSendChannel | null;
  /** Server-computed: still waiting for goods and the expected day has passed. */
  overdue?: boolean;
  createdAt: string;
  updatedAt: string;
  items?: PurchaseOrderItem[];
}

/** A line of a repeated order that could not be ordered again. */
export interface SkippedDuplicateItem {
  productId: string;
  name: string;
  reason: "INACTIVE" | "NOT_STOCKED";
}

export interface PlanLimit {
  type: "users" | "products" | "customers" | "cashRegisters" | "locations";
  current: number;
  /** Cap for this limit type; -1 is the unlimited sentinel (no cap). */
  limit: number;
  exceeded: boolean;
  warningAt: number;
  /** Locations only (S12): active sites exceed the plan limit, so the org admin must choose which sites to keep. */
  mustChoose?: boolean;
}

export interface PlanLimitsStatus {
  organizationId: string | null;
  limits: PlanLimit[];
}

export interface PaymentRecord {
  id: string;
  organizationId: string;
  amount: number;
  method: "CASH" | "CARD" | "TRANSFER";
  date: string;
  periodStart: string;
  periodEnd: string;
  idempotencyKey: string;
  status: "PENDING" | "PAID" | "FAILED";
  createdAt: string;
  updatedAt: string;
}

export interface BillingStatus {
  id: string;
  plan: "BASIC" | "PRO";
  status: "TRIAL" | "ACTIVE" | "PAST_DUE" | "SUSPENDED";
  trialEndsAt: string | null;
  paidUntil: string | null;
  /** Fixed price per plan in COP; null while the price is pending definition. */
  planPrice: number | null;
  billingStatus: "PENDING" | "PAID" | "OVERDUE";
}

export type ExpenseStatus = "PARTIAL" | "PAID";

export interface ExpensePayment {
  id: string;
  expenseId: string;
  organizationId: string;
  amount: number;
  method: "CASH" | "CARD" | "TRANSFER";
  date: string;
  createdAt: string;
}

export interface ExpenseLabel {
  id: string;
  organizationId: string;
  groupId: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseGroup {
  id: string;
  organizationId: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  labels?: ExpenseLabel[];
}

/**
 * The linked purchase order summary the expense endpoints project: identity,
 * state, total and the order's own supplier. The full `PurchaseOrder` shape is
 * only available from `/purchase-orders/:id`.
 */
export interface ExpensePurchaseOrderSummary {
  id: string;
  orderNumber: number;
  status: PurchaseOrderStatus;
  total: number;
  supplier?: { id: string; name: string } | null;
}

export interface Expense {
  id: string;
  organizationId: string;
  labelId: string;
  label?: ExpenseLabel & { group?: ExpenseGroup };
  supplierId: string | null;
  supplier?: Supplier | null;
  purchaseOrderId: string | null;
  purchaseOrder?: ExpensePurchaseOrderSummary | null;
  description: string | null;
  date: string;
  total: number;
  status: ExpenseStatus;
  receiptUrl: string | null;
  active: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  payments?: ExpensePayment[];
}

export interface ExpenseMonthlySummary {
  month: string;
  total: number;
  groups: Array<{
    groupId: string;
    name: string;
    total: number;
    labels: Array<{ labelId: string; name: string; total: number }>;
  }>;
}

export interface ExpenseAuditEntry {
  id: string;
  userId: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  metadata: unknown;
  createdAt: string;
  organizationId: string;
  user?: { name: string; email: string } | null;
}

export type ExpenseQueryParams = {
  page?: number;
  limit?: number;
  month?: string;
  labelId?: string;
  supplierId?: string;
  status?: ExpenseStatus;
  search?: string;
};

export type MonetaryLoanType = "MONEY" | "SERVICE";

export type MoneyLoanStatus = "OPEN" | "CLOSED" | "CANCELLED";

export type LoanPaymentStatus = "UNPAID" | "PARTIAL" | "PAID";

/** Minimal party projection returned by the loans selects. */
export interface LoanParty {
  id: string;
  name: string;
}

/**
 * The POS financing behind a loan, or `null` for an ordinary loan. Mirrors the
 * additive `posFinancing` field the backend `present()` projects; `finalSaleId`
 * is `null` until the financed checkout is finalized into a sale.
 */
export interface PosLoanFinancing {
  intentId: string;
  finalSaleId: string | null;
  /** Human-facing sale number once the financed checkout is finalized. */
  finalSaleNumber?: number | null;
}

/**
 * Money loan as returned by GET /loans and GET /loans/:id. The backend omits
 * `version`/`events` and adds the server-owned `collected`/`balance` strings and
 * `paymentStatus`; the UI reads those and never recomputes them.
 */
export interface Loan {
  type: MonetaryLoanType;
  id: string;
  amount: string;
  status: MoneyLoanStatus;
  issuedAt: string;
  dueAt: string | null;
  reason: string;
  customerId: string | null;
  supplierId: string | null;
  employeeId: string | null;
  createdById: string;
  createdAt: string;
  customer: LoanParty | null;
  supplier: LoanParty | null;
  employee: LoanParty | null;
  createdBy: LoanParty;
  collected: string;
  balance: string;
  paymentStatus: LoanPaymentStatus;
  /**
   * Present on every backend projection, `null` for an ordinary loan with no
   * POS financing intent; `finalSaleId` stays `null` until the financed
   * checkout is finalized into a sale.
   */
  posFinancing: PosLoanFinancing | null;
}

export interface PosLoanItemInput {
  productId: string;
  quantity: number;
  /** Send only for a deliberate manager override; the server prices the line otherwise. */
  unitPrice?: number;
  discountAmount?: number;
}

export interface CreatePosLoanInput {
  customerId: string;
  reason: string;
  items: PosLoanItemInput[];
  /** Defaults to the current date (YYYY-MM-DD) when the caller omits it. */
  issuedAt?: string;
  dueAt?: string;
  /** Sale-wide discount. */
  discountAmount?: number;
  /** Pin a stable idempotency key so a retried attempt reuses it. */
  requestKey?: string;
}

/** POST /loans/pos-initiation response. `agreedCustomerTotal` is the server total to display. */
export interface PosLoanInitiation {
  intentId: string;
  loanId: string;
  organizationId: string;
  customerId: string;
  agreedCustomerTotal: string;
  quoteSnapshot: unknown;
}

/** The five append-only money loan event kinds (`MoneyLoanEventType`). */
export type MoneyLoanEventType =
  | "CREATED"
  | "COLLECTED"
  | "REVERSED"
  | "CLOSED"
  | "CANCELLED";

/** One event from GET /loans/:id/history (the backend `eventSelect`). */
export interface LoanHistoryEvent {
  id: string;
  loanId: string;
  type: MoneyLoanEventType;
  amount: string | null;
  method: "CASH" | "CARD" | "TRANSFER" | null;
  reversesId: string | null;
  reason: string;
  createdById: string;
  createdAt: string;
  createdBy: LoanParty;
}

/** Filters accepted by GET /loans, mirroring `QueryLoansDto`. */
export type LoanQueryParams = {
  type?: MonetaryLoanType;
  page?: number;
  limit?: number;
};

/** POST /loans/:id/collections, and /pos-completion with `intentId`/`saleId`. */
export interface LoanOperationResult {
  type: MonetaryLoanType;
  loanId: string;
  status: MoneyLoanStatus;
  collected: string;
  balance: string;
  paymentStatus: LoanPaymentStatus;
  eventId: string;
  intentId?: string;
  saleId?: string;
}

/** Body the client sends on POST /loans/:id/collections. */
export interface CollectLoanInput {
  amount: number;
  method: "CASH" | "CARD" | "TRANSFER";
  /** Pin a stable key so a retried collection stays idempotent. */
  requestKey?: string;
}

/** Flat pagination envelope returned by GET /loans and GET /loans/:id/history. */
export type LoanPage<T> = { data: T[]; total: number; page: number; limit: number; totalPages: number };

/** Provider lifecycle state of a WAHA session (`WhatsAppSessionStatus`). */
export type WhatsAppSessionStatus =
  | "STOPPED"
  | "STARTING"
  | "SCAN_QR_CODE"
  | "PASSKEY_REQUIRED"
  | "PASSKEY_CONFIRMATION_REQUIRED"
  | "WORKING"
  | "FAILED";

/**
 * GET /whatsapp/commercial/session — the channel status. `accountId` is the
 * number the session is linked to; it is present only once the provider reports
 * a working session, so the screen shows it when it is known.
 */
export interface WhatsAppSessionState {
  status: WhatsAppSessionStatus;
  accountId?: string | null;
}

/** GET /whatsapp/commercial/session/qr — base64 PNG, never cached. */
export interface WhatsAppQrImage {
  data: string;
}

/**
 * GET /whatsapp/intelligence/session — the platform-owned central channel. It
 * carries no organization: the number belongs to the deployment, not a tenant.
 */
export interface WhatsAppCentralSession {
  status: WhatsAppSessionStatus;
  accountId: string | null;
  sessionName: string;
  lastObservedAt: string | null;
}

/** One linked number (`WhatsAppIdentityStatus`). */
export type WhatsAppIdentityStatus = "PENDING" | "VERIFIED" | "REVOKED";

/** GET /whatsapp/identity — one administrative link of the calling user. */
export interface WhatsAppIdentity {
  id: string;
  phone: string;
  status: WhatsAppIdentityStatus;
  verifiedAt: string | null;
  organizationId: string | null;
}

/** POST /whatsapp/identity/challenge — the code is shown once, then worthless. */
export interface WhatsAppLinkChallenge {
  code: string;
  expiresAt: string;
}

/** One report attempt as the history shows it (`WhatsAppDeliveryKind`). */
export type WhatsAppDeliveryKind = "SCHEDULED" | "ON_DEMAND";

/** The attempt state a delivery row carries (`WhatsAppDeliveryStatus`). */
export type WhatsAppDeliveryStatus = "PENDING" | "SENT" | "FAILED";

/**
 * The closed set of failure codes the backend may record. A row never carries
 * provider text, so the screen can translate every reason it receives.
 */
export type WhatsAppDeliveryFailure =
  | "no_recipient"
  | "organization_ambiguous"
  | "report_failed"
  | "render_failed"
  | "provider_rejected"
  | "send_failed";

/** GET /whatsapp/deliveries — one attempt of the calling organization. */
export interface WhatsAppDelivery {
  id: string;
  kind: WhatsAppDeliveryKind;
  reportDate: string;
  status: WhatsAppDeliveryStatus;
  failureReason: WhatsAppDeliveryFailure | null;
  sentAt: string | null;
  attempts: number;
}

/**
 * GET /whatsapp/deliveries/automatic — whether the scheduled report will run.
 * `paused_no_recipient` covers both "no verified number" and a central channel
 * that would speak for more than one organization, because the fix is the same.
 */
export type WhatsAppAutomaticSendState =
  | "active"
  | "paused_no_recipient"
  | "paused_failures";

export interface WhatsAppAutomaticSend {
  state: WhatsAppAutomaticSendState;
  /** Failed scheduled days in the current streak; 1 or 2 while still active, pauses at the limit. */
  consecutiveFailures: number;
  /** ISO instant the failure streak reached its limit; null when not paused. */
  pausedSince: string | null;
  /** ISO instant of the next 20:00 America/Bogota run. */
  nextRunAt: string;
}

/**
 * POST /whatsapp/deliveries/report — the send outcome, exactly as the server
 * reported it. `no_identity` arrives as a 409 body: nobody is linked, so nothing
 * was sent and nothing failed.
 */
export type WhatsAppReportOutcome =
  | { status: "sent"; providerMessageId: string | null }
  | { status: "failed"; reason: WhatsAppDeliveryFailure }
  | { status: "already_attempted" }
  | { status: "no_identity"; reason: "no_recipient" };

/** A site is either a store that serves customers or a warehouse that stores. */
export type LocationType = "STORE" | "WAREHOUSE";

/** One site of the active organization, as the locations API returns it. */
export interface LocationSite {
  id: string;
  name: string;
  type: LocationType;
  isDefault: boolean;
  /**
   * Stored flag: false when the plan paused this site (S11); absent on
   * older payloads means active. This is the directory's "paused" mark,
   * not the effective gate — see `operational` for precedence.
   */
  active?: boolean;
  /**
   * True when the plan paused this site, so an upgrade reactivates it
   * (S12). A reactivation marker only: it never gates operations.
   */
  deactivatedByPlan?: boolean;
  /**
   * Server-computed effective gate (S11/S12) and the flag operations must
   * use when present: a site operates when it is active AND (within the
   * plan's sites limit OR the default site; -1 is unlimited). Precedence:
   * `operational` wins over `active`/`deactivatedByPlan` — an active
   * over-limit non-default site is NOT operational until the admin
   * chooses, and an inactive site never operates. Absent from the plain
   * directory payload; the POS context and plan-choice responses carry it.
   */
  operational?: boolean;
  /** Printed on the receipt; null until an administrator fills it in. */
  address?: string | null;
  phone?: string | null;
}

/** A cash register of a site, as the cash-registers API returns it (S13). */
export interface CashRegister {
  id: string;
  name: string;
  organizationId: string;
  locationId: string;
  isDefault: boolean;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Where a transfer stands: only an in-transit one can be received or cancelled. */
export type StockTransferStatus = "IN_TRANSIT" | "RECEIVED" | "CANCELLED";

/** One end of a transfer, embedded by the transfers API. */
export interface StockTransferSite {
  id: string;
  name: string;
  type: LocationType;
}

/** The person named on a transfer leg, embedded by the transfers API. */
export interface StockTransferUser {
  id: string;
  name: string;
}

/** One line of a transfer; the product travels named and keyed. */
export interface StockTransferItem {
  id: string;
  productId: string;
  quantity: number;
  product?: { id: string; name: string; sku: string };
}

/** One transfer document, as `GET /api/transfers` returns it. */
export interface StockTransfer {
  id: string;
  number: number;
  organizationId: string;
  status: StockTransferStatus;
  fromLocationId: string;
  toLocationId: string;
  fromLocation: StockTransferSite;
  toLocation: StockTransferSite;
  notes: string | null;
  createdById: string | null;
  createdBy?: StockTransferUser | null;
  createdAt: string;
  receivedAt: string | null;
  receivedById: string | null;
  receivedBy?: StockTransferUser | null;
  cancelledAt: string | null;
  cancelledById: string | null;
  cancelledBy?: StockTransferUser | null;
  cancelReason: string | null;
  items: StockTransferItem[];
}
