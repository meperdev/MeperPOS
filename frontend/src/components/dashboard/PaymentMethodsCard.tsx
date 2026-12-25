"use client";

import { useMemo } from "react";
import { Cell, Pie, PieChart } from "recharts";
import { ErrorState } from "@/components/ui/ErrorState";
import { useSalesByPaymentMethod } from "@/hooks/useReports";
import { cn, formatCurrency, formatPaymentMethod } from "@/lib/utils";

/**
 * The dashboard only ever reports three payment methods. There is no "Otros"
 * bucket: an unknown method is simply not invented here. Inks come from the
 * series tokens — terracotta, sand and sage — so the ring stays warm instead of
 * borrowing the status green and blue.
 */
const PAYMENT_METHODS = [
  { method: "CASH", label: formatPaymentMethod("CASH"), color: "var(--primary)" },
  { method: "CARD", label: formatPaymentMethod("CARD"), color: "var(--chart-ink)" },
  { method: "TRANSFER", label: formatPaymentMethod("TRANSFER"), color: "var(--chart-ink-muted)" },
] as const;

interface PaymentSlice {
  method: string;
  name: string;
  value: number;
  color: string;
  percentage: number;
  [key: string]: string | number;
}

/**
 * Whole percentages that add up to exactly 100 when anything was collected:
 * every share is rounded down and the points left over go to the largest
 * remainders.
 */
function roundShares(values: number[], total: number): number[] {
  if (total <= 0) return values.map(() => 0);

  const exact = values.map((value) => (value * 100) / total);
  const shares = exact.map(Math.floor);
  const leftover = 100 - shares.reduce((sum, share) => sum + share, 0);
  exact
    .map((share, index) => ({ index, remainder: share - shares[index] }))
    .sort((a, b) => b.remainder - a.remainder)
    .slice(0, leftover)
    .forEach(({ index }) => {
      shares[index] += 1;
    });

  return shares;
}

/**
 * One donut at one size. Recharts takes pixel numbers, so the two compositions
 * (compact and wide) each own a chart instance; only the compact one carries
 * the testids so the queries stay unique.
 */
function Donut({
  slices,
  px,
  innerRadius,
  outerRadius,
  className,
  testId,
}: {
  slices: PaymentSlice[];
  px: number;
  innerRadius: number;
  outerRadius: number;
  className?: string;
  testId?: string;
}) {
  return (
    // A picture of the list beside it. Recharts makes the svg and every sector
    // focusable, and the sectors' tabindex is not configurable: `inert` keeps
    // the click and the keyboard off all of them.
    <div
      data-testid={testId}
      aria-hidden="true"
      inert
      className={cn("shrink-0", className)}
    >
      <PieChart width={px} height={px} accessibilityLayer={false}>
        <Pie
          data={slices}
          dataKey="value"
          nameKey="name"
          innerRadius={innerRadius}
          outerRadius={outerRadius}
          paddingAngle={3}
          cornerRadius={3}
          stroke="var(--card)"
          strokeWidth={2}
          isAnimationActive={false}
          rootTabIndex={-1}
        >
          {slices.map((slice) => (
            <Cell key={slice.method} fill={slice.color} />
          ))}
        </Pie>
      </PieChart>
    </div>
  );
}

/**
 * Donut of revenue by payment method for the selected window, with the legend
 * beside it. The card is its own container: the dashboard drops it into a wide
 * phone column and into a narrow 2/5 desktop cell alike, so the card's width —
 * not the viewport's — decides the composition. Narrow keeps the donut at 96px
 * and gives each method two lines (full name, then amount + share), which is
 * what keeps "Transferencia" whole instead of collapsing to one letter inside
 * the ~245px desktop cell.
 */
export function PaymentMethodsCard({
  startDate,
  endDate,
  siteId,
}: {
  startDate: string;
  endDate: string;
  /** Only the requested site's collections, when the dashboard is read for one. */
  siteId?: string;
}) {
  const { data, isError, refetch } = useSalesByPaymentMethod(startDate, endDate, siteId);

  const { slices, total } = useMemo(() => {
    const totals = new Map<string, number>();
    for (const row of data?.data ?? []) {
      const key = row.paymentMethod?.toUpperCase().trim();
      if (!key) continue;
      totals.set(key, (totals.get(key) ?? 0) + (row.total ?? 0));
    }

    const grandTotal = PAYMENT_METHODS.reduce(
      (sum, entry) => sum + (totals.get(entry.method) ?? 0),
      0,
    );

    const values = PAYMENT_METHODS.map((entry) => totals.get(entry.method) ?? 0);
    const shares = roundShares(values, grandTotal);
    const built: PaymentSlice[] = PAYMENT_METHODS.map((entry, index) => ({
      method: entry.method,
      name: entry.label,
      value: values[index],
      color: entry.color,
      percentage: shares[index],
    }));

    return { slices: built, total: grandTotal };
  }, [data]);

  return (
    <div
      data-testid="payment-methods-card"
      className="@container flex h-full min-h-0 flex-col"
    >
      {/* The total lives in the header, where it has room to be read whole. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-sm font-semibold tracking-tight text-foreground">
          Métodos de pago
        </p>
        {data && (
          <p className="ml-auto text-[13px] text-muted-foreground">
            Total{" "}
            <span
              data-testid="payment-methods-total"
              className="whitespace-nowrap text-sm font-semibold text-foreground tabular-nums"
            >
              {formatCurrency(total)}
            </span>
          </p>
        )}
      </div>

      {data ? (
        <div className="mt-3 flex min-h-0 flex-1 flex-row items-center gap-3 @[26rem]:gap-4">
          <Donut
            slices={slices}
            px={96}
            innerRadius={32}
            outerRadius={46}
            className="@[26rem]:hidden"
            testId="payment-methods-chart"
          />
          <Donut
            slices={slices}
            px={136}
            innerRadius={43}
            outerRadius={64}
            className="hidden @[26rem]:block"
            testId="payment-methods-chart-wide"
          />

          <ul className="min-w-0 flex-1 space-y-2.5">
            {slices.map((slice) => (
              <li
                key={slice.method}
                data-testid="payment-method-row"
                className="grid grid-cols-[0.625rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-sm @[26rem]:grid-cols-[0.625rem_minmax(0,1fr)_auto_auto]"
              >
                <span
                  className="col-start-1 row-start-1 inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{ backgroundColor: slice.color }}
                />
                {/* Narrow: the name owns line one outright; the amount and a
                    plain-text share share line two, so no amount ever ellipsizes. */}
                <span className="col-start-2 row-start-1 min-w-0 truncate text-sm font-medium text-foreground">
                  {slice.name}
                </span>
                <span
                  data-testid="payment-method-percentage"
                  className="col-start-3 row-start-1 hidden w-11 items-center justify-center rounded-md border border-border/60 bg-muted/50 py-0.5 text-xs font-semibold text-muted-foreground tabular-nums @[26rem]:inline-flex"
                >
                  {slice.percentage}%
                </span>
                <span
                  title={formatCurrency(slice.value)}
                  className="col-start-2 row-start-2 whitespace-nowrap text-[13px] font-semibold text-foreground tabular-nums @[26rem]:col-start-4 @[26rem]:row-start-1 @[26rem]:text-right @[26rem]:text-sm"
                >
                  {formatCurrency(slice.value)}{" "}
                  <span
                    data-testid="payment-method-percentage-compact"
                    className="ml-1.5 text-xs font-normal text-muted-foreground tabular-nums @[26rem]:hidden"
                  >
                    {slice.percentage}%
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : isError ? (
        <ErrorState
          className="mt-3 min-h-0 border-0 py-4 shadow-none"
          message="No pudimos cargar los métodos de pago."
          retryLabel="Reintentar"
          onRetry={() => refetch()}
        />
      ) : (
        <div className="mt-3 space-y-2" aria-busy="true" data-testid="payment-methods-skeleton">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-8 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      )}
    </div>
  );
}
