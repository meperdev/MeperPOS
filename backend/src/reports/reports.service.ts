import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, ProductType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CacheService,
  reportCachePrefix,
} from '../common/services/cache.service';
import {
  formatDateInBogota,
  parseBogotaEndOfDay,
  parseBogotaStartOfDay,
} from '../common/utils/bogota-date';
import {
  ExpensesService,
  buildStoredDateWindow,
} from '../expenses/expenses.service';
import { normalizeStock } from '../products/product-type.logic';
import {
  aggregateFinancialSales,
  compareFinancialReports,
  serializeFinancialReport,
} from './financial-aggregator';
import type {
  FinancialDelta,
  FinancialReport,
  FinancialSale,
  FinancialSaleItem,
} from './financial-aggregator';

// ─── Local types ──────────────────────────────────────────────────────────────

type SaleStatusType = 'COMPLETED' | 'CANCELLED' | 'RETURNED_PARTIAL';

interface DateFilter {
  gte?: Date;
  lte?: Date;
}

interface FinancialSaleRecord extends FinancialSale {
  createdAt: Date;
  cancelledAt: Date | null;
  status: string;
  inventoryMovements: Array<{
    type: string;
    quantity: number;
    productId: string;
    createdAt: Date;
  }>;
}

interface SaleWhereInput {
  organizationId: string;
  status?: SaleStatusType;
  createdAt?: DateFilter;
  userId?: {
    in: string[];
  };
  originSite?: { locationId: string };
}

interface SaleNestedWhere {
  organizationId: string;
  status?: SaleStatusType;
  createdAt?: DateFilter;
  originSite?: { locationId: string };
}

interface SaleItemWhereInput {
  sale?: SaleNestedWhere;
}

interface CustomerSaleWhereInput {
  organizationId: string;
  createdAt?: DateFilter;
  originSite?: { locationId: string };
}

/**
 * A sale whose return event is partially or fully realized, as the operational
 * reports need it: the item rows on the tax-inclusive bill (what those reports
 * already added up) and the RETURN movements that took stock back inside the
 * period. Cancellations are a different event and never reach this shape.
 */
interface PartiallyReturnedSale {
  createdAt: Date;
  total: Prisma.Decimal;
  customerId: string | null;
  items: Array<{
    productId: string;
    quantity: number;
    total: Prisma.Decimal;
    categoryName: string;
  }>;
  inventoryMovements: Array<{
    productId: string;
    quantity: number;
    createdAt: Date;
  }>;
}

/** A signed sale-item contribution, dated by the event that produced it. */
interface OperationalSaleItemEvent {
  productId: string;
  categoryName: string;
  quantity: number;
  total: Prisma.Decimal;
  date: Date;
}

interface DaySummary {
  total: number;
  subtotal: number;
  tax: number;
  count: number;
}

interface ComparisonPeriod {
  current: DateFilter;
  previous: DateFilter;
}

export interface UserPerformanceComparison {
  revenuePct: number | null;
  salesPct: number | null;
}

export interface UserPerformanceRow {
  userId: string;
  userName: string;
  salesCount: number;
  revenue: number;
  avgTicket: number;
  uniqueCustomers: number;
  comparison?: UserPerformanceComparison;
}

export interface UserPerformanceReport {
  data: UserPerformanceRow[];
  appliedRange: AppliedRangeMeta;
  comparisonRange?: AppliedRangeMeta;
}

interface UserAggregation {
  salesCount: number;
  revenue: number;
  customerIds: Set<string>;
}

export interface AppliedRangeMeta {
  startDate: string | null;
  endDate: string | null;
  timezone: 'America/Bogota';
}

const DEFAULT_COMPARISON_DAYS = 30;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_REPORT_RANGE_DAYS = 366;

function validateReportDuration(durationMs: number): void {
  if (durationMs > MAX_REPORT_RANGE_DAYS * ONE_DAY_MS) {
    throw new BadRequestException(
      `El rango del reporte no puede superar ${MAX_REPORT_RANGE_DAYS} días.`,
    );
  }
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function validateDateRange(startDate?: string, endDate?: string): void {
  const start = parseBogotaStartOfDay(startDate);
  const end = parseBogotaEndOfDay(endDate);

  if (!start || !end) return;
  if (end < start) {
    throw new BadRequestException(
      'La fecha de fin no puede ser anterior a la fecha de inicio.',
    );
  }
  validateReportDuration(end.getTime() - start.getTime() + 1);
}

function buildAppliedRange(
  startDate?: string,
  endDate?: string,
): AppliedRangeMeta {
  const parsedStartDate = parseBogotaStartOfDay(startDate);
  const parsedEndDate = parseBogotaEndOfDay(endDate);

  return {
    startDate: parsedStartDate ? formatDateInBogota(parsedStartDate) : null,
    endDate: parsedEndDate ? formatDateInBogota(parsedEndDate) : null,
    timezone: 'America/Bogota',
  };
}

function buildFinancialRangeMeta(dateFilter: DateFilter): AppliedRangeMeta {
  return {
    startDate: dateFilter.gte ? formatDateInBogota(dateFilter.gte) : null,
    endDate: dateFilter.lte ? formatDateInBogota(dateFilter.lte) : null,
    timezone: 'America/Bogota',
  };
}

function buildComparisonRangeMeta(
  comparisonPeriod: ComparisonPeriod,
): AppliedRangeMeta {
  return {
    startDate: formatDateInBogota(comparisonPeriod.previous.gte!),
    endDate: formatDateInBogota(comparisonPeriod.previous.lte!),
    timezone: 'America/Bogota',
  };
}

function buildDateFilter(
  startDate?: string,
  endDate?: string,
): DateFilter | undefined {
  if (!startDate && !endDate) return undefined;

  const filter: DateFilter = {};

  const startDateFilter = parseBogotaStartOfDay(startDate);
  if (startDateFilter) {
    filter.gte = startDateFilter;
  }

  const endDateFilter = parseBogotaEndOfDay(endDate);
  if (endDateFilter) {
    filter.lte = endDateFilter;
  }

  return filter;
}

function buildComparisonPeriod(
  startDate?: string,
  endDate?: string,
): ComparisonPeriod {
  const now = new Date();
  const parsedStart = parseBogotaStartOfDay(startDate);
  const parsedEnd = parseBogotaEndOfDay(endDate);

  let currentEnd = parsedEnd ?? now;
  let currentStart =
    parsedStart ??
    new Date(currentEnd.getTime() - DEFAULT_COMPARISON_DAYS * ONE_DAY_MS + 1);

  if (currentStart.getTime() > currentEnd.getTime()) {
    const temp = currentStart;
    currentStart = currentEnd;
    currentEnd = temp;
  }

  const durationMs = Math.max(
    ONE_DAY_MS,
    currentEnd.getTime() - currentStart.getTime() + 1,
  );
  // A start-only comparison ends today; bound it as well as explicit ranges.
  if (parsedStart && !parsedEnd) validateReportDuration(durationMs);

  const previousEnd = new Date(currentStart.getTime() - 1);
  const previousStart = new Date(previousEnd.getTime() - durationMs + 1);

  return {
    current: {
      gte: currentStart,
      lte: currentEnd,
    },
    previous: {
      gte: previousStart,
      lte: previousEnd,
    },
  };
}

function buildFinancialComparisonPeriod(
  startDate?: string,
  endDate?: string,
): ComparisonPeriod {
  if (startDate || endDate) {
    return buildComparisonPeriod(startDate, endDate);
  }

  const today = formatDateInBogota(new Date());
  const [year, month] = today.split('-').map(Number);
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const nextMonthStart = new Date(Date.UTC(year, month, 1, 5));
  const currentEnd = new Date(nextMonthStart.getTime() - 1);
  const currentStart = parseBogotaStartOfDay(monthStart)!;
  const durationMs = currentEnd.getTime() - currentStart.getTime() + 1;
  const previousEnd = new Date(currentStart.getTime() - 1);

  return {
    current: { gte: currentStart, lte: currentEnd },
    previous: {
      gte: new Date(previousEnd.getTime() - durationMs + 1),
      lte: previousEnd,
    },
  };
}

/**
 * Inclusive filter for a `@db.Date` column inside a Bogotá period.
 *
 * `PayrollCashOutflow.date` is a DATE column, so Prisma represents every day as
 * its UTC midnight. The Bogotá timestamp window (`gte` 05:00 UTC of the first
 * day, `lte` 04:59:59.999 UTC of the day after the last one) can never match
 * those values: it drops the whole first requested day and pulls in the day
 * after the last one. This recovers the same calendar days from the Bogotá
 * bounds and compares them at UTC midnight, which is what a DATE column stores.
 */
function buildDateOnlyWindow(dateFilter: DateFilter): DateFilter {
  const atUtcMidnight = (value: Date) =>
    new Date(`${formatDateInBogota(value)}T00:00:00.000Z`);

  return {
    gte: dateFilter.gte ? atUtcMidnight(dateFilter.gte) : undefined,
    lte: dateFilter.lte ? atUtcMidnight(dateFilter.lte) : undefined,
  };
}

function calculatePercentageChange(
  currentValue: number,
  previousValue: number,
): number | null {
  if (previousValue === 0) {
    return currentValue === 0 ? 0 : 100;
  }

  return ((currentValue - previousValue) / previousValue) * 100;
}

function normalizeUserIds(userIds?: string[]): string[] | undefined {
  if (!userIds || userIds.length === 0) {
    return undefined;
  }

  const normalized = Array.from(
    new Set(userIds.map((userId) => userId.trim()).filter(Boolean)),
  );

  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Restricts a sale query to the sales whose *stored* origin is that site.
 *
 * A sale without an origin row (recorded before attribution existed) never
 * matches, so a site view never guesses where the money was made; the same sale
 * keeps counting in the organization-wide view. The controller has already
 * authorized the site through `LocationsService.findAccessible`, so this helper
 * is only the data filter.
 */
function saleOriginFilter(locationId?: string) {
  return locationId ? { originSite: { locationId } } : {};
}

export interface FinancialOverviewResponse {
  current: FinancialReport;
  previous: FinancialReport;
  deltas: Record<string, FinancialDelta>;
  appliedRange: AppliedRangeMeta;
  comparisonRange: AppliedRangeMeta;
}

function aggregateCashPayments(
  payments: Array<{ amount: Prisma.Decimal; method: string }>,
  returns: Array<{ amount: Prisma.Decimal; returnMethod: string }> = [],
) {
  const byMethod = new Map<string, { total: Prisma.Decimal; count: number }>();
  for (const payment of payments) {
    const current = byMethod.get(payment.method) ?? {
      total: new Prisma.Decimal(0),
      count: 0,
    };
    current.total = current.total.add(payment.amount);
    current.count += 1;
    byMethod.set(payment.method, current);
  }
  for (const returned of returns) {
    const current = byMethod.get(returned.returnMethod) ?? {
      total: new Prisma.Decimal(0),
      count: 0,
    };
    current.total = current.total.sub(returned.amount);
    byMethod.set(returned.returnMethod, current);
  }

  return {
    total: Array.from(byMethod.values())
      .reduce((sum, entry) => sum.add(entry.total), new Prisma.Decimal(0))
      .toFixed(2),
    byPaymentMethod: Array.from(byMethod.entries()).map(
      ([paymentMethod, entry]) => ({
        paymentMethod,
        total: entry.total.toFixed(2),
        count: entry.count,
      }),
    ),
  };
}

// S49.1: payment rows keep what was handed over, so the money that stayed in
// cash is those rows minus the change of their sales.
function withoutChange<
  Group extends { method: string; _sum: { amount: Prisma.Decimal | null } },
>(groups: Group[], change: Prisma.Decimal) {
  return groups.map((group) =>
    group.method === 'CASH'
      ? {
          ...group,
          _sum: {
            amount: new Prisma.Decimal(group._sum.amount ?? 0).sub(change),
          },
        }
      : group,
  );
}

// Maps payment.groupBy rows (D7 — S5 perf-refactor #98) to the aggregateCashPayments
// shape; group order is the query's explicit `orderBy: { method: 'asc' }` (decision obs #411).
function aggregatePaymentGroups(
  groups: Array<{
    method: string;
    _sum: { amount: Prisma.Decimal | null };
    _count: { method: number };
  }>,
) {
  let total = new Prisma.Decimal(0);
  const byPaymentMethod = groups.map((group) => {
    const amount = group._sum.amount ?? new Prisma.Decimal(0);
    total = total.add(amount);
    return {
      paymentMethod: group.method,
      total: amount.toFixed(2),
      count: group._count.method,
    };
  });

  return { total: total.toFixed(2), byPaymentMethod };
}

function isInDateFilter(
  date: Date | null | undefined,
  filter: DateFilter,
): boolean {
  return Boolean(
    date &&
    (!filter.gte || date >= filter.gte) &&
    (!filter.lte || date <= filter.lte),
  );
}

function signedSale(
  sale: FinancialSaleRecord,
  items: FinancialSaleItem[],
  sign: 1 | -1,
): FinancialSale {
  const itemSubtotal = items.reduce(
    (sum, item) => sum.add(item.subtotal),
    new Prisma.Decimal(0),
  );
  const ratio = sale.subtotal.isZero()
    ? new Prisma.Decimal(1)
    : itemSubtotal.div(sale.subtotal);

  return {
    subtotal: sale.subtotal.mul(sign).mul(ratio),
    discountAmount: sale.discountAmount.mul(sign).mul(ratio),
    taxAmount: sale.taxAmount.mul(sign).mul(ratio),
    items: items.map((item) => ({
      ...item,
      quantity: item.quantity * sign,
      subtotal: item.subtotal.mul(sign),
      discountAmount: item.discountAmount.mul(sign),
    })),
  };
}

function expandFinancialSale(
  sale: FinancialSaleRecord,
  dateFilter: DateFilter,
): FinancialSale[] {
  const records: FinancialSale[] = [];

  if (isInDateFilter(sale.createdAt, dateFilter)) {
    records.push(sale);
  }

  if (isInDateFilter(sale.cancelledAt, dateFilter)) {
    records.push(signedSale(sale, sale.items, -1));
  }

  if (sale.status !== 'CANCELLED') {
    const returnedByProduct = new Map<string, number>();
    for (const movement of sale.inventoryMovements) {
      if (
        movement.type === 'RETURN' &&
        isInDateFilter(movement.createdAt, dateFilter)
      ) {
        returnedByProduct.set(
          movement.productId,
          (returnedByProduct.get(movement.productId) ?? 0) + movement.quantity,
        );
      }
    }

    const returnedItems = sale.items
      .map((item) => {
        const returnedQuantity = returnedByProduct.get(item.productId) ?? 0;
        if (!returnedQuantity || item.quantity === 0) return null;
        const ratio = new Prisma.Decimal(returnedQuantity).div(item.quantity);
        return {
          ...item,
          quantity: returnedQuantity,
          subtotal: item.subtotal.mul(ratio),
          discountAmount: item.discountAmount.mul(ratio),
        };
      })
      .filter((item): item is FinancialSaleItem => item !== null);

    if (returnedItems.length > 0) {
      records.push(signedSale(sale, returnedItems, -1));
    }
  }

  return records;
}

/**
 * Signed operational item contributions of the partially returned sales, on the
 * same tax-inclusive `SaleItem.total` basis the operational reports already use.
 *
 * The rule is Economía's rule, not a second one: the positive part belongs to
 * the day the sale was registered, and every returned unit belongs to the day
 * its RETURN movement happened, even when that day falls in a later period.
 */
function expandPartialReturnItems(
  sales: PartiallyReturnedSale[],
  dateFilter: DateFilter,
): OperationalSaleItemEvent[] {
  const events: OperationalSaleItemEvent[] = [];

  for (const sale of sales) {
    const itemsByProduct = new Map(
      sale.items.map((item) => [item.productId, item]),
    );

    if (isInDateFilter(sale.createdAt, dateFilter)) {
      for (const item of sale.items) {
        events.push({
          productId: item.productId,
          categoryName: item.categoryName,
          quantity: item.quantity,
          total: item.total,
          date: sale.createdAt,
        });
      }
    }

    for (const movement of sale.inventoryMovements) {
      const item = itemsByProduct.get(movement.productId);
      if (!item || item.quantity === 0) continue;
      const ratio = new Prisma.Decimal(movement.quantity).div(item.quantity);
      events.push({
        productId: movement.productId,
        categoryName: item.categoryName,
        quantity: -movement.quantity,
        total: item.total.mul(ratio).neg(),
        date: movement.createdAt,
      });
    }
  }

  return events;
}

/**
 * The part of a partially returned sale's billed total that the period's RETURN
 * movements gave back, kept on the `Sale.total` basis the customer report sums.
 *
 * A return is dated by its own movement, like Economía does, so it lowers the
 * period it happened in even when the sale itself belongs to an earlier one.
 * `findPartiallyReturnedSales` already loads only the period's movements.
 */
function returnedSaleRevenue(sale: PartiallyReturnedSale): Prisma.Decimal {
  const itemTotal = sale.items.reduce(
    (sum, item) => sum.add(item.total),
    new Prisma.Decimal(0),
  );
  if (itemTotal.isZero()) {
    return new Prisma.Decimal(0);
  }

  const returnedByProduct = new Map<string, number>();
  for (const movement of sale.inventoryMovements) {
    returnedByProduct.set(
      movement.productId,
      (returnedByProduct.get(movement.productId) ?? 0) + movement.quantity,
    );
  }

  const returnedItemTotal = sale.items.reduce((sum, item) => {
    const returned = returnedByProduct.get(item.productId) ?? 0;
    if (!returned || item.quantity === 0) return sum;
    return sum.add(item.total.mul(returned).div(item.quantity));
  }, new Prisma.Decimal(0));

  return sale.total.mul(returnedItemTotal).div(itemTotal);
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class ReportsService {
  constructor(
    private prisma: PrismaService,
    private cache: CacheService,
    private expensesService?: ExpensesService,
  ) {}

  async getFinancialOverview(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
  ): Promise<FinancialOverviewResponse> {
    if (!organizationId) {
      throw new BadRequestException('Organization ID is required for reports');
    }
    validateDateRange(startDate, endDate);

    const period = buildFinancialComparisonPeriod(startDate, endDate);
    const cacheKey = `${reportCachePrefix('financial', organizationId)}${period.current.gte?.toISOString()}:${period.current.lte?.toISOString()}`;
    return this.cache.getOrLoad(cacheKey, () =>
      this.loadFinancialOverview(organizationId, period),
    );
  }

  private async loadFinancialOverview(
    organizationId: string,
    period: ComparisonPeriod,
  ): Promise<FinancialOverviewResponse> {
    const [currentSales, previousSales, currentExpenses] = await Promise.all([
      this.findFinancialSales(organizationId, period.current),
      this.findFinancialSales(organizationId, period.previous),
      this.findFinancialExpenses(organizationId, period.current),
    ]);
    const current = serializeFinancialReport(
      aggregateFinancialSales(currentSales, currentExpenses),
    );
    const previous = serializeFinancialReport(
      aggregateFinancialSales(
        previousSales,
        await this.findFinancialExpenses(organizationId, period.previous),
      ),
    );

    return {
      current,
      previous,
      deltas: compareFinancialReports(current, previous),
      appliedRange: buildFinancialRangeMeta(period.current),
      comparisonRange: buildComparisonRangeMeta(period),
    };
  }

  async getCashFlow(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
  ) {
    const orgId = this.requireOrganizationId(organizationId);
    validateDateRange(startDate, endDate);
    const period = buildFinancialComparisonPeriod(startDate, endDate);
    // Payroll cash is stored as a DATE, so it needs the DATE-column window of the
    // same Bogotá days instead of the timestamp window used by the other reads.
    const payrollCashDayWindow = buildDateOnlyWindow(period.current);
    const collected = {
      organizationId: orgId,
      createdAt: period.current,
      sale: { status: 'COMPLETED' as const },
    };
    const [
      paymentGroups,
      expensePayments,
      payrollCashOutflows,
      payrollCashReturns,
      cashChange,
    ] = await Promise.all([
      this.prisma.payment.groupBy({
        by: ['method'],
        where: collected,
        _sum: { amount: true },
        _count: { method: true },
        orderBy: { method: 'asc' },
      }),
      this.prisma.expensePayment.findMany({
        where: {
          organizationId: orgId,
          // Expense payments store the calendar day the money left, so they use
          // the same day-aligned window as the expenses themselves (S5.1).
          date: buildStoredDateWindow(period.current),
          // A payroll obligation's generated expense mirrors cash that its
          // PayrollCashOutflow rows already report on the outflows aggregate
          // below. Counting the mirror too would count the same payroll cash
          // twice. Only the payroll-linked expense is skipped; every other
          // expense payment keeps its current (deliberately inactive-blind)
          // behaviour.
          expense: { payrollObligationExpense: { is: null } },
        },
        // The per-method breakdown keeps first-seen order, so the rows need a
        // stable order or the breakdown follows whatever plan the database picks.
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
        select: { amount: true, method: true },
      }),
      // Payroll cash is cash even when completion generated no expense at all
      // (S8), so the outflows come from the cash facts themselves, on the day
      // they happened, and are merged into the same aggregate.
      this.prisma.payrollCashOutflow.findMany({
        where: { organizationId: orgId, date: payrollCashDayWindow },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
        select: { amount: true, method: true },
      }),
      this.prisma.payrollCashReturn.findMany({
        where: { organizationId: orgId, returnDate: payrollCashDayWindow },
        select: { amount: true, returnMethod: true },
      }),
      this.getCashChange(collected),
    ]);

    const collections = aggregatePaymentGroups(
      withoutChange(paymentGroups, cashChange),
    );
    const expensePaymentsByMethod = aggregateCashPayments(
      [...expensePayments, ...payrollCashOutflows],
      payrollCashReturns,
    );

    return {
      accountingBasis: 'CASH_BY_PAYMENT_DATE',
      collections,
      expensePayments: expensePaymentsByMethod,
      // The page used to subtract these two totals in the browser (S5.6); the
      // report owns the number now, in Decimal, with the same money format as its
      // siblings.
      netFlow: new Prisma.Decimal(collections.total)
        .sub(new Prisma.Decimal(expensePaymentsByMethod.total))
        .toFixed(2),
      appliedRange: buildFinancialRangeMeta(period.current),
    };
  }

  async getInventorySnapshot(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    const orgId = this.requireOrganizationId(organizationId);
    validateDateRange(startDate, endDate);
    const period = buildFinancialComparisonPeriod(startDate, endDate);

    /** One row of what the report values: a quantity and its two prices. */
    type ValuedBalance = {
      stock: number;
      costPrice: Prisma.Decimal;
      salePrice: Prisma.Decimal;
      type: ProductType;
      tracksStock: boolean;
    };

    const [products, movements] = await Promise.all([
      // A site view values what that site holds. `ProductStock` is the ledger
      // the organization aggregate follows, so the site figure is its own
      // balance instead of a share of the total. Without a site the report
      // keeps reading the aggregate it always read.
      locationId
        ? this.prisma.productStock
            .findMany({
              where: {
                organizationId: orgId,
                locationId,
                // The same rule as the organization view: a service is sold
                // labour and an untracked item is merchandise nobody counts, so
                // neither is valued at any site.
                product: {
                  active: true,
                  type: ProductType.PRODUCT,
                  tracksStock: true,
                },
              },
              select: {
                stock: true,
                product: { select: { costPrice: true, salePrice: true } },
              },
            })
            .then((rows): ValuedBalance[] =>
              rows.map((row) => ({
                stock: row.stock,
                costPrice: row.product.costPrice,
                salePrice: row.product.salePrice,
                type: ProductType.PRODUCT,
                tracksStock: true,
              })),
            )
        : this.prisma.product.findMany({
            where: {
              organizationId: orgId,
              active: true,
              // A service is sold labour, not merchandise, so it has no place in the
              // inventory valuation. An untracked item has no stock to value either.
              type: ProductType.PRODUCT,
              tracksStock: true,
            },
            select: {
              stock: true,
              costPrice: true,
              salePrice: true,
              type: true,
              tracksStock: true,
            },
          }),
      this.prisma.inventoryMovement.findMany({
        where: {
          organizationId: orgId,
          // Movements carry their site since attribution; the ones recorded
          // before it belong to no site and never enter a site view.
          ...(locationId && { locationId }),
          createdAt: period.current,
          // Historical service sales left phantom movements behind; they belong to
          // the workshop, not to the merchandise ledger. Movements of merchandise
          // nobody counts stay out too.
          product: { type: ProductType.PRODUCT, tracksStock: true },
        },
        select: { type: true, quantity: true },
      }),
    ]);

    const current = products.reduce(
      (totals, product) => {
        // The query already asks only for products. Normalising again here makes the
        // valuation structurally incapable of counting sold labour, whatever a
        // caller feeds it.
        const stockedQuantity = normalizeStock(product, product.stock);
        return {
          stockQuantity: totals.stockQuantity + stockedQuantity,
          stockValue: totals.stockValue.add(
            product.costPrice.mul(stockedQuantity),
          ),
          retailValue: totals.retailValue.add(
            product.salePrice.mul(stockedQuantity),
          ),
        };
      },
      {
        stockQuantity: 0,
        stockValue: new Prisma.Decimal(0),
        retailValue: new Prisma.Decimal(0),
      },
    );
    const movementTotals = movements.reduce(
      (totals, movement) => {
        totals.totalQuantity += movement.quantity;
        totals.byType[movement.type] =
          (totals.byType[movement.type] ?? 0) + movement.quantity;
        return totals;
      },
      { totalQuantity: 0, byType: {} as Record<string, number> },
    );

    return {
      isCurrentSnapshot: true,
      valuationBasis: 'CURRENT_STOCK_AT_CURRENT_COST',
      current: {
        stockQuantity: current.stockQuantity,
        stockValue: current.stockValue.toFixed(2),
        retailValue: current.retailValue.toFixed(2),
        potentialProfit: current.retailValue.sub(current.stockValue).toFixed(2),
      },
      movements: movementTotals,
      appliedRange: buildFinancialRangeMeta(period.current),
    };
  }

  async getEconomicExport(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
  ) {
    const [financial, cash, inventory] = await Promise.all([
      this.getFinancialOverview(organizationId, startDate, endDate),
      this.getCashFlow(organizationId, startDate, endDate),
      this.getInventorySnapshot(organizationId, startDate, endDate),
    ]);

    return { financial, cash, inventory };
  }

  /**
   * The change handed back out of the cash rows that `where` selects (S49.1):
   * once per sale, and never more than that sale's own cash, which older sales
   * accepted before the payment rule can exceed.
   */
  private async getCashChange(
    where: Omit<Prisma.PaymentWhereInput, 'sale'> & {
      sale: Prisma.SaleWhereInput;
    },
  ) {
    const rows = await this.prisma.payment.findMany({
      where: {
        ...where,
        method: 'CASH',
        sale: { ...where.sale, change: { gt: 0 } },
      },
      select: {
        saleId: true,
        amount: true,
        sale: { select: { change: true } },
      },
    });

    const bySale = new Map<
      string,
      { cash: Prisma.Decimal; change: Prisma.Decimal }
    >();
    for (const row of rows) {
      const sale = bySale.get(row.saleId) ?? {
        cash: new Prisma.Decimal(0),
        change: new Prisma.Decimal(row.sale.change ?? 0),
      };
      sale.cash = sale.cash.add(row.amount);
      bySale.set(row.saleId, sale);
    }

    return Array.from(bySale.values()).reduce(
      (sum, { cash, change }) => sum.add(Prisma.Decimal.min(cash, change)),
      new Prisma.Decimal(0),
    );
  }

  private requireOrganizationId(organizationId: string | undefined): string {
    if (!organizationId) {
      throw new BadRequestException('Organization ID is required for reports');
    }
    return organizationId;
  }

  private async findFinancialSales(
    organizationId: string,
    dateFilter: DateFilter,
  ) {
    const sales = await this.prisma.sale.findMany({
      where: {
        organizationId,
        OR: [
          { createdAt: dateFilter },
          { cancelledAt: dateFilter },
          {
            inventoryMovements: {
              some: { type: 'RETURN', createdAt: dateFilter },
            },
          },
        ],
      },
      select: {
        createdAt: true,
        cancelledAt: true,
        status: true,
        subtotal: true,
        discountAmount: true,
        taxAmount: true,
        items: {
          select: {
            productId: true,
            quantity: true,
            subtotal: true,
            discountAmount: true,
            costPriceSnapshot: true,
            product: {
              select: { name: true, category: { select: { name: true } } },
            },
          },
        },
        inventoryMovements: {
          where: { type: 'RETURN', createdAt: dateFilter },
          select: {
            type: true,
            quantity: true,
            productId: true,
            createdAt: true,
          },
        },
      },
    });

    return sales.flatMap((sale) =>
      expandFinancialSale(
        {
          createdAt: sale.createdAt,
          cancelledAt: sale.cancelledAt,
          status: sale.status,
          subtotal: sale.subtotal,
          discountAmount: sale.discountAmount,
          taxAmount: sale.taxAmount,
          items: sale.items.map((item) => ({
            productId: item.productId,
            productName: item.product.name,
            categoryName: item.product.category.name,
            quantity: item.quantity,
            subtotal: item.subtotal,
            discountAmount: item.discountAmount,
            costPriceSnapshot: item.costPriceSnapshot,
          })),
          inventoryMovements: sale.inventoryMovements,
        },
        dateFilter,
      ),
    );
  }

  private async findFinancialExpenses(
    organizationId: string,
    dateFilter: DateFilter,
  ) {
    if (!dateFilter.gte || !dateFilter.lte) return [];
    if (this.expensesService) {
      return this.expensesService.findForReports(
        organizationId,
        dateFilter.gte,
        dateFilter.lte,
      );
    }
    return this.prisma.expense.findMany({
      where: {
        organizationId,
        active: true,
        // Same day-aligned window as `ExpensesService.findForReports` (S5.1).
        date: buildStoredDateWindow(dateFilter),
      },
      select: { total: true, purchaseOrderId: true },
    });
  }

  /**
   * The partially returned sales whose own creation or whose RETURN movements
   * touch the requested period, with the item rows the operational reports add up
   * and the RETURN movements that must be taken back out of them (S5.5).
   *
   * `organizationId` stays optional for the SuperAdmin report path, mirroring the
   * operational queries themselves.
   */
  private async findPartiallyReturnedSales(
    organizationId: string | undefined,
    dateFilter: DateFilter | undefined,
    locationId?: string,
  ): Promise<PartiallyReturnedSale[]> {
    const returnMovementWhere: Prisma.InventoryMovementWhereInput = dateFilter
      ? { type: 'RETURN', createdAt: dateFilter }
      : { type: 'RETURN' };
    // Without a range every return counts, so only the movement branch is needed.
    const touchedInPeriod: Prisma.SaleWhereInput[] = dateFilter
      ? [
          { createdAt: dateFilter },
          { inventoryMovements: { some: returnMovementWhere } },
        ]
      : [{ inventoryMovements: { some: returnMovementWhere } }];

    const sales = await this.prisma.sale.findMany({
      where: {
        ...(organizationId ? { organizationId } : {}),
        status: 'RETURNED_PARTIAL',
        OR: touchedInPeriod,
        ...saleOriginFilter(locationId),
      },
      select: {
        createdAt: true,
        total: true,
        customerId: true,
        items: {
          select: {
            productId: true,
            quantity: true,
            total: true,
            product: { select: { category: { select: { name: true } } } },
          },
        },
        inventoryMovements: {
          where: returnMovementWhere,
          select: { productId: true, quantity: true, createdAt: true },
        },
      },
    });

    return sales.map((sale) => ({
      createdAt: sale.createdAt,
      total: sale.total,
      customerId: sale.customerId,
      items: sale.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        total: item.total,
        categoryName: item.product.category.name,
      })),
      inventoryMovements: sale.inventoryMovements,
    }));
  }

  private dashboardCacheKey(
    orgId: string,
    startDate?: string,
    endDate?: string,
    locationId?: string,
    view?: 'summary',
  ) {
    validateDateRange(startDate, endDate);
    const prefix = reportCachePrefix('dashboard', orgId);
    if (view === 'summary') {
      // Full keys always contain a colon after the org prefix. Keep the
      // summary suffix colon-free even when a date itself contains one.
      const filters = JSON.stringify([startDate, endDate, locationId]);
      return `${prefix}summary|${encodeURIComponent(filters)}`;
    }
    const range = `${startDate || ''}:${endDate || ''}`;
    const site = locationId ? `:${locationId}` : '';
    return `${prefix}${range}${site}`;
  }

  private dashboardFilters(
    orgId: string,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    const dateFilter = buildDateFilter(startDate, endDate);
    const salesWhere: SaleWhereInput = {
      organizationId: orgId,
      ...(dateFilter && { createdAt: dateFilter }),
      ...saleOriginFilter(locationId),
      status: 'COMPLETED',
    };
    // Both views enforce the duration limit for an open-ended start date.
    const comparisonPeriod = buildComparisonPeriod(startDate, endDate);
    return { salesWhere, comparisonPeriod };
  }

  async getDashboardSummary(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    const orgId = this.requireOrganizationId(organizationId);
    const args = [orgId, startDate, endDate, locationId] as const;
    const cacheKey = this.dashboardCacheKey(...args, 'summary');
    return this.cache.getOrLoad(cacheKey, () => {
      const { salesWhere } = this.dashboardFilters(...args);
      return this.loadDashboardCounts(salesWhere);
    });
  }

  async getDashboardKPIs(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    const orgId = this.requireOrganizationId(organizationId);
    const args = [orgId, startDate, endDate, locationId] as const;
    return this.cache.getOrLoad(this.dashboardCacheKey(...args), () => {
      const { salesWhere, comparisonPeriod } = this.dashboardFilters(...args);
      return this.loadDashboardKPIs(
        salesWhere,
        comparisonPeriod,
        startDate,
        endDate,
      );
    });
  }

  private async loadDashboardCounts(salesWhere: SaleWhereInput) {
    // Only sales follow the site filter; the catalog is organization-wide.
    const orgId = salesWhere.organizationId;
    const [totalSales, totalProducts, totalCustomers, lowStockProducts] =
      await Promise.all([
        this.prisma.sale.count({ where: salesWhere }),
        this.prisma.product.count({
          where: { organizationId: orgId, active: true },
        }),
        this.prisma.customer.count({
          where: { organizationId: orgId, active: true },
        }),
        this.prisma.$queryRaw<[{ count: bigint }]>`
            SELECT COUNT(*)::bigint as count FROM "Product"
            WHERE "organizationId" = ${orgId} AND active = true AND stock <= "minStock" AND "type" = 'PRODUCT' AND "tracksStock" = true
          `.then((r) => Number(r[0].count)),
      ]);
    return { totalSales, totalProducts, totalCustomers, lowStockProducts };
  }

  private async loadDashboardKPIs(
    salesWhere: SaleWhereInput,
    comparisonPeriod: ComparisonPeriod,
    startDate?: string,
    endDate?: string,
  ) {
    const orgId = salesWhere.organizationId;
    const currentPeriodSalesWhere = {
      ...salesWhere,
      createdAt: comparisonPeriod.current,
    };
    const previousPeriodSalesWhere = {
      ...salesWhere,
      createdAt: comparisonPeriod.previous,
    };

    const [
      { totalSales, totalProducts, totalCustomers, lowStockProducts },
      totalRevenue,
      recentSales,
      currentPeriodSales,
      previousPeriodSales,
      currentPeriodRevenue,
      previousPeriodRevenue,
      currentPeriodCustomers,
      previousPeriodCustomers,
    ] = await Promise.all([
      this.loadDashboardCounts(salesWhere),
      this.prisma.sale.aggregate({
        where: salesWhere,
        _sum: { total: true },
      }),
      this.prisma.sale.findMany({
        where: salesWhere,
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          saleNumber: true,
          total: true,
          status: true,
          createdAt: true,
          customer: {
            select: {
              id: true,
              name: true,
            },
          },
          items: {
            select: {
              id: true,
              quantity: true,
              total: true,
              product: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.sale.count({ where: currentPeriodSalesWhere }),
      this.prisma.sale.count({ where: previousPeriodSalesWhere }),
      this.prisma.sale.aggregate({
        where: currentPeriodSalesWhere,
        _sum: { total: true },
      }),
      this.prisma.sale.aggregate({
        where: previousPeriodSalesWhere,
        _sum: { total: true },
      }),
      this.prisma.customer.count({
        where: {
          organizationId: orgId,
          active: true,
          createdAt: comparisonPeriod.current,
        },
      }),
      this.prisma.customer.count({
        where: {
          organizationId: orgId,
          active: true,
          createdAt: comparisonPeriod.previous,
        },
      }),
    ]);

    const currentPeriodRevenueValue = Number(
      currentPeriodRevenue._sum.total || 0,
    );
    const previousPeriodRevenueValue = Number(
      previousPeriodRevenue._sum.total || 0,
    );

    return {
      totalSales,
      totalRevenue: Number(totalRevenue._sum.total || 0),
      totalProducts,
      totalCustomers,
      lowStockProducts,
      recentSales,
      trends: {
        totalSales: calculatePercentageChange(
          currentPeriodSales,
          previousPeriodSales,
        ),
        totalRevenue: calculatePercentageChange(
          currentPeriodRevenueValue,
          previousPeriodRevenueValue,
        ),
        totalCustomers: calculatePercentageChange(
          currentPeriodCustomers,
          previousPeriodCustomers,
        ),
      },
      previousPeriod: {
        revenue: previousPeriodRevenueValue,
        sales: previousPeriodSales,
      },
      appliedRange: buildAppliedRange(startDate, endDate),
      comparisonRange: buildComparisonRangeMeta(comparisonPeriod),
    };
  }

  async getSalesByPaymentMethod(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);

    const dateFilter = buildDateFilter(startDate, endDate);

    const collected = {
      sale: {
        // A partially returned sale really collected this money: the system
        // records no refund row for it, so netting the return out of the
        // payment method would invent a refund that never happened (S5.5).
        status: { in: ['COMPLETED' as const, 'RETURNED_PARTIAL' as const] },
        ...(organizationId ? { organizationId } : ({} as any)),
        ...(dateFilter && { createdAt: dateFilter }),
        ...saleOriginFilter(locationId),
      },
    };
    const [paymentGroups, cashChange] = await Promise.all([
      this.prisma.payment.groupBy({
        by: ['method'],
        where: collected,
        _sum: { amount: true },
        _count: { method: true },
        orderBy: { method: 'asc' },
      }),
      this.getCashChange(collected),
    ]);

    return {
      data: withoutChange(paymentGroups, cashChange).map((group) => ({
        paymentMethod: group.method,
        total: Number(group._sum.amount ?? 0),
        subtotal: Number(group._sum.amount ?? 0),
        count: group._count.method,
      })),
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }

  async getSalesByCategory(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);
    const dateFilter = buildDateFilter(startDate, endDate);
    const saleNested: SaleNestedWhere = {
      status: 'COMPLETED',
      ...(organizationId ? { organizationId } : ({} as any)),
      ...(dateFilter && { createdAt: dateFilter }),
      ...saleOriginFilter(locationId),
    };
    const where: SaleItemWhereInput = { sale: saleNested };

    const productsByCategory = await this.prisma.saleItem.groupBy({
      by: ['productId'],
      where: where as never,
      _sum: { total: true, quantity: true },
    });

    const productIds = productsByCategory.map((p) => p.productId);
    const [products, partiallyReturnedSales] = await Promise.all([
      this.prisma.product.findMany({
        where: {
          id: { in: productIds },
          ...(organizationId ? { organizationId } : {}),
        },
        select: {
          id: true,
          category: {
            select: {
              name: true,
            },
          },
        },
      }),
      this.findPartiallyReturnedSales(organizationId, dateFilter, locationId),
    ]);

    const categorySales = new Map<
      string,
      { total: Prisma.Decimal; quantity: number }
    >();

    products.forEach((product) => {
      const saleData = productsByCategory.find(
        (p) => p.productId === product.id,
      );
      if (saleData) {
        const categoryName = product.category.name;
        const existing = categorySales.get(categoryName) ?? {
          total: new Prisma.Decimal(0),
          quantity: 0,
        };
        categorySales.set(categoryName, {
          total: existing.total.add(
            new Prisma.Decimal(saleData._sum.total ?? 0),
          ),
          quantity: existing.quantity + (saleData._sum.quantity ?? 0),
        });
      }
    });

    // The kept part of a partially returned sale belongs to its category; the
    // returned units are taken back out on the day they came back (S5.5).
    for (const event of expandPartialReturnItems(
      partiallyReturnedSales,
      dateFilter ?? {},
    )) {
      const existing = categorySales.get(event.categoryName) ?? {
        total: new Prisma.Decimal(0),
        quantity: 0,
      };
      categorySales.set(event.categoryName, {
        total: existing.total.add(event.total),
        quantity: existing.quantity + event.quantity,
      });
    }

    return {
      data: Array.from(categorySales.entries())
        .filter(([, data]) => data.quantity !== 0 || !data.total.isZero())
        // Highest total first: the page paints one stacked bar and a legend in
        // this order, so it must not depend on row order from the database.
        .sort((a, b) => b[1].total.comparedTo(a[1].total))
        .map(([category, data]) => ({
          category,
          total: data.total.toNumber(),
          quantity: data.quantity,
        })),
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }

  /**
   * Daily sales grouped by category (date × category). Powers the dashboard
   * stacked category chart: each row is `{ date, category, total, quantity }`,
   * with `date` being the Bogotá day of the sale and `category` the product
   * category name. Follows the same validation / scoping pattern as
   * `getSalesByCategory` (833) and `getDailySales` (1173).
   */
  async getSalesByCategoryDaily(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);
    const dateFilter = buildDateFilter(startDate, endDate);
    const saleNested: SaleNestedWhere = {
      status: 'COMPLETED',
      ...(organizationId ? { organizationId } : ({} as any)),
      ...(dateFilter && { createdAt: dateFilter }),
      ...saleOriginFilter(locationId),
    };
    const where: SaleItemWhereInput = { sale: saleNested };

    const saleItems = await this.prisma.saleItem.findMany({
      where: where as never,
      select: {
        total: true,
        quantity: true,
        sale: { select: { createdAt: true } },
        product: {
          select: {
            category: { select: { name: true } },
          },
        },
      },
    });

    const byDate = new Map<
      string,
      Map<string, { total: number; quantity: number }>
    >();

    saleItems.forEach((item) => {
      const date = formatDateInBogota(item.sale?.createdAt ?? new Date());
      const categoryName = item.product?.category?.name ?? 'Sin categoría';
      const dayMap = byDate.get(date) ?? new Map();
      const existing = dayMap.get(categoryName) ?? { total: 0, quantity: 0 };
      dayMap.set(categoryName, {
        total: existing.total + Number(item.total),
        quantity: existing.quantity + (item.quantity ?? 0),
      });
      byDate.set(date, dayMap);
    });

    const data: Array<{
      date: string;
      category: string;
      total: number;
      quantity: number;
    }> = [];

    for (const [date, dayMap] of byDate) {
      for (const [category, summary] of dayMap) {
        data.push({
          date,
          category,
          total: summary.total,
          quantity: summary.quantity,
        });
      }
    }

    return {
      data,
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }

  async getTopSellingProducts(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    limit: number = 10,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);
    const dateFilter = buildDateFilter(startDate, endDate);
    const saleNested: SaleNestedWhere = {
      status: 'COMPLETED',
      ...(organizationId ? { organizationId } : ({} as any)),
      ...(dateFilter && { createdAt: dateFilter }),
      ...saleOriginFilter(locationId),
    };
    const where: SaleItemWhereInput = { sale: saleNested };

    const [products, partiallyReturnedSales] = await Promise.all([
      this.prisma.saleItem.groupBy({
        by: ['productId'],
        where: where as never,
        _sum: { quantity: true, total: true },
      }),
      this.findPartiallyReturnedSales(organizationId, dateFilter, locationId),
    ]);

    const totals = new Map<
      string,
      { quantity: number; total: Prisma.Decimal }
    >();
    for (const product of products) {
      totals.set(product.productId, {
        quantity: product._sum.quantity ?? 0,
        total: new Prisma.Decimal(product._sum.total ?? 0),
      });
    }
    for (const event of expandPartialReturnItems(
      partiallyReturnedSales,
      dateFilter ?? {},
    )) {
      const current = totals.get(event.productId) ?? {
        quantity: 0,
        total: new Prisma.Decimal(0),
      };
      current.quantity += event.quantity;
      current.total = current.total.add(event.total);
      totals.set(event.productId, current);
    }

    // The ranking is decided after the returns are taken out, so the limit has to
    // be applied here: the best-selling product of the period can be a partially
    // returned sale that the completed-only query never saw.
    const ranked = Array.from(totals.entries())
      .filter(([, value]) => value.quantity !== 0 || !value.total.isZero())
      .sort((a, b) => b[1].total.comparedTo(a[1].total))
      .slice(0, limit);

    const productDetails = await this.prisma.product.findMany({
      where: {
        id: { in: ranked.map(([productId]) => productId) },
        ...(organizationId ? { organizationId } : {}),
      },
      select: {
        id: true,
        name: true,
        stock: true,
      },
    });

    return {
      data: ranked.map(([productId, value]) => {
        const product = productDetails.find((pd) => pd.id === productId);
        return {
          productId,
          productName: product?.name || 'Unknown',
          quantity: value.quantity,
          total: value.total.toNumber(),
          stock: product?.stock || 0,
        };
      }),
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }

  async getCustomerStatistics(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);
    const dateFilter = buildDateFilter(startDate, endDate);
    // The ranking counts the requested site's sales; the customer directory
    // itself is organization-wide and keeps counting every active customer.
    const where: CustomerSaleWhereInput = {
      ...(organizationId ? { organizationId } : ({} as any)),
      ...(dateFilter && { createdAt: dateFilter }),
      ...saleOriginFilter(locationId),
    };

    const [
      totalCustomers,
      customersWithSales,
      topCustomers,
      partiallyReturnedSales,
    ] = await Promise.all([
      this.prisma.customer.count({
        where: {
          ...(organizationId ? { organizationId } : {}),
          active: true,
        },
      }),
      this.prisma.sale.groupBy({
        by: ['customerId'],
        where: where as never,
        _count: { id: true },
        _sum: { total: true },
      }),
      this.prisma.sale.groupBy({
        by: ['customerId'],
        where: where as never,
        _count: { id: true },
        _sum: { total: true },
      }),
      this.findPartiallyReturnedSales(organizationId, dateFilter, locationId),
    ]);

    const customerIds = topCustomers
      .map((c) => c.customerId)
      .filter((id): id is string => id !== null);
    const customerDetails = await this.prisma.customer.findMany({
      where: {
        id: { in: customerIds },
        ...(organizationId ? { organizationId } : {}),
      },
    });

    // A partially returned sale stays counted, but only for the revenue the
    // customer kept (S5.5).
    const returnedRevenue = new Map<string | null, Prisma.Decimal>();
    for (const sale of partiallyReturnedSales) {
      const returned = returnedSaleRevenue(sale);
      if (returned.isZero()) continue;
      returnedRevenue.set(
        sale.customerId,
        (returnedRevenue.get(sale.customerId) ?? new Prisma.Decimal(0)).add(
          returned,
        ),
      );
    }

    return {
      totalCustomers,
      activeCustomers: customersWithSales.length,
      topCustomers: topCustomers
        // Sales without a customer are the walk-in bucket, not a customer: it
        // never occupies one of the ranked slots. The ranking therefore stays
        // complete after dropping it.
        .filter(
          (c): c is (typeof topCustomers)[number] & { customerId: string } =>
            c.customerId !== null,
        )
        .map((c) => {
          const customer = customerDetails.find((cd) => cd.id === c.customerId);
          return {
            customerId: c.customerId,
            customerName: customer?.name || 'Guest',
            totalSales: c._count.id,
            totalRevenue: new Prisma.Decimal(c._sum.total ?? 0)
              .sub(returnedRevenue.get(c.customerId) ?? 0)
              .toNumber(),
          };
        })
        // The ranking is by net revenue, so it is applied after the returns.
        .sort((a, b) => b.totalRevenue - a.totalRevenue)
        .slice(0, 10),
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }

  async getUserPerformance(
    organizationId: string | undefined,
    startDate?: string,
    endDate?: string,
    compare: boolean = true,
    userIds?: string[],
    locationId?: string,
  ): Promise<UserPerformanceReport> {
    validateDateRange(startDate, endDate);

    const comparisonPeriod = buildComparisonPeriod(startDate, endDate);
    const selectedUserIds = normalizeUserIds(userIds);
    const currentFilter = compare
      ? comparisonPeriod.current
      : buildDateFilter(startDate, endDate);
    const currentWhere: SaleWhereInput = {
      ...(organizationId ? { organizationId } : ({} as any)),
      status: 'COMPLETED',
      ...(currentFilter && { createdAt: currentFilter }),
      ...(selectedUserIds && { userId: { in: selectedUserIds } }),
      ...saleOriginFilter(locationId),
    };

    const currentSales = await this.prisma.sale.findMany({
      where: currentWhere as never,
      select: {
        userId: true,
        total: true,
        customerId: true,
      },
    });

    const aggregateSales = (
      sales: Array<{
        userId: string | null;
        total: unknown;
        customerId: string | null;
      }>,
    ): Map<string, UserAggregation> => {
      const totalsByUser = new Map<string, UserAggregation>();

      for (const sale of sales) {
        if (!sale.userId) continue; // Skip sales with deleted users

        const current = totalsByUser.get(sale.userId) ?? {
          salesCount: 0,
          revenue: 0,
          customerIds: new Set<string>(),
        };

        current.salesCount += 1;
        current.revenue += Number(sale.total);
        if (sale.customerId) {
          current.customerIds.add(sale.customerId);
        }

        totalsByUser.set(sale.userId, current);
      }

      return totalsByUser;
    };

    const currentAggregates = aggregateSales(currentSales);
    let previousAggregates = new Map<string, UserAggregation>();

    if (compare) {
      const previousSales = await this.prisma.sale.findMany({
        where: {
          ...(organizationId ? { organizationId } : {}),
          status: 'COMPLETED',
          createdAt: comparisonPeriod.previous,
          ...(selectedUserIds && {
            userId: {
              in: selectedUserIds,
            },
          }),
          ...saleOriginFilter(locationId),
        } as never,
        select: {
          userId: true,
          total: true,
          customerId: true,
        },
      });

      previousAggregates = aggregateSales(previousSales);
    }

    const relevantUserIds =
      selectedUserIds ??
      Array.from(
        new Set([...currentAggregates.keys(), ...previousAggregates.keys()]),
      );

    if (relevantUserIds.length === 0) {
      return {
        data: [],
        appliedRange: buildAppliedRange(startDate, endDate),
        ...(compare && {
          comparisonRange: buildComparisonRangeMeta(comparisonPeriod),
        }),
      };
    }

    const users = await this.prisma.user.findMany({
      where: {
        id: {
          in: relevantUserIds,
        },
        ...(organizationId && {
          OR: [
            { organizationUsers: { some: { organizationId } } },
            { sales: { some: { organizationId } } },
          ],
        }),
      },
      select: {
        id: true,
        name: true,
      },
      orderBy: {
        name: 'asc',
      },
    });

    const rows = users.map((user) => {
      const current = currentAggregates.get(user.id) ?? {
        salesCount: 0,
        revenue: 0,
        customerIds: new Set<string>(),
      };
      const previous = previousAggregates.get(user.id);

      return {
        userId: user.id,
        userName: user.name,
        salesCount: current.salesCount,
        revenue: current.revenue,
        avgTicket:
          current.salesCount > 0 ? current.revenue / current.salesCount : 0,
        uniqueCustomers: current.customerIds.size,
        comparison: compare
          ? {
              revenuePct: calculatePercentageChange(
                current.revenue,
                previous?.revenue ?? 0,
              ),
              salesPct: calculatePercentageChange(
                current.salesCount,
                previous?.salesCount ?? 0,
              ),
            }
          : undefined,
      };
    });

    return {
      data: rows.toSorted((a, b) => b.revenue - a.revenue),
      appliedRange: buildAppliedRange(
        compare ? formatDateInBogota(comparisonPeriod.current.gte!) : startDate,
        compare ? formatDateInBogota(comparisonPeriod.current.lte!) : endDate,
      ),
      ...(compare && {
        comparisonRange: buildComparisonRangeMeta(comparisonPeriod),
      }),
    };
  }

  async getDailySales(
    organizationId: string | undefined,
    startDate: string,
    endDate: string,
    locationId?: string,
  ) {
    validateDateRange(startDate, endDate);
    const startDateFilter = parseBogotaStartOfDay(startDate);
    const endDateFilter = parseBogotaEndOfDay(endDate);

    if (!startDateFilter || !endDateFilter) {
      return { data: [], appliedRange: buildAppliedRange(startDate, endDate) };
    }

    const sales = await this.prisma.sale.findMany({
      where: {
        ...(organizationId ? { organizationId } : {}),
        status: 'COMPLETED',
        createdAt: {
          gte: startDateFilter,
          lte: endDateFilter,
        },
        ...saleOriginFilter(locationId),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        createdAt: true,
        total: true,
        subtotal: true,
        taxAmount: true,
      },
    });

    const salesByDay = new Map<string, DaySummary>();

    sales.forEach((sale) => {
      const date = formatDateInBogota(sale.createdAt);
      const existing: DaySummary = salesByDay.get(date) ?? {
        total: 0,
        subtotal: 0,
        tax: 0,
        count: 0,
      };
      salesByDay.set(date, {
        total: existing.total + Number(sale.total),
        subtotal: existing.subtotal + Number(sale.subtotal),
        tax: existing.tax + Number(sale.taxAmount),
        count: existing.count + 1,
      });
    });

    return {
      data: Array.from(salesByDay.entries()).map(([date, data]) => ({
        date,
        ...data,
      })),
      appliedRange: buildAppliedRange(startDate, endDate),
    };
  }
}
