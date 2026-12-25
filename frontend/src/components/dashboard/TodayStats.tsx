"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useDashboard, useDailySales } from "@/hooks/useReports";
import { useExpenses } from "@/hooks/useExpenses";
import {
  cn,
  formatCurrency,
  getBogotaDateInputValue,
  shiftDateInputValue,
} from "@/lib/utils";
import {
  buildDailyMetricSeries,
  buildDateWindow,
  computeDelta,
  computeTodayMetrics,
  sumExpensesOnDate,
} from "@/lib/dashboard";
import { Card } from "@/components/ui/Card";
import { MetricCard, type MetricCardTone } from "@/components/ui/MetricCard";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";

/**
 * KPI window: the last 7 days ending today. Yesterday — the delta baseline —
 * already sits inside that window, so no extra day is needed.
 */
const WINDOW_DAYS = 7;
/** Sparkline length — the newest 7 days of the window. */
const SPARKLINE_DAYS = 7;

const LOW_STOCK_HREF = "/inventory?filter=lowStock";

/** Stands for a figure that has not arrived: a zero would read as real data. */
const UNAVAILABLE = "—";

function unavailableReason(failed: boolean) {
  return failed ? "No se pudo cargar" : "Cargando…";
}

function TodayCard({
  label,
  tone,
  loaded,
  failed,
  value,
  series,
  delta,
  neutralDelta,
}: {
  label: string;
  tone: MetricCardTone;
  loaded: boolean;
  failed: boolean;
  value: string;
  series: number[];
  delta: { percentage: number | null };
  neutralDelta?: boolean;
}) {
  // Without a baseline there is nothing the figure is compared with.
  const comparison = delta.percentage === null ? "" : "vs. ayer";

  return (
    <MetricCard
      label={label}
      value={loaded ? value : UNAVAILABLE}
      helper={loaded ? comparison : unavailableReason(failed)}
      tone={tone}
      sparkline={loaded ? series : []}
      delta={loaded ? { ...delta, neutral: neutralDelta } : undefined}
      animateValue={loaded}
    />
  );
}

export function TodayStats({ siteId }: { siteId?: string }) {
  return <TodayStatsInner today={getBogotaDateInputValue()} siteId={siteId} />;
}

export function TodayStatsInner({
  today,
  siteId,
}: {
  today: string;
  /** The site the sales half is read for; the rest of the tiles stay organization-wide. */
  siteId?: string;
}) {
  const yesterday = useMemo(() => shiftDateInputValue(today, -1), [today]);
  const windowDays = useMemo(() => buildDateWindow(today, WINDOW_DAYS), [today]);
  const windowStart = windowDays[0] ?? today;

  const { data: dailySales, isError: salesFailed } = useDailySales(windowStart, today, siteId);
  const { data: dashboard } = useDashboard(undefined, undefined, siteId);
  const todayMonth = useMemo(() => today.slice(0, 7), [today]);
  const { data: expensesResponse, isError: expensesFailed } = useExpenses({
    month: todayMonth,
    limit: 100,
  });

  const salesRecords = dailySales?.data;
  const expenses = expensesResponse?.data;

  const todayMetrics = computeTodayMetrics(
    salesRecords?.find((entry) => entry.date === today),
  );
  const yesterdayMetrics = computeTodayMetrics(
    salesRecords?.find((entry) => entry.date === yesterday),
  );

  const expensesToday = sumExpensesOnDate(expenses, today);
  const expensesYesterday = sumExpensesOnDate(expenses, yesterday);

  const salesSeries = buildDailyMetricSeries(
    salesRecords,
    windowDays,
    (record) => record.total,
  ).slice(-SPARKLINE_DAYS);
  const transactionsSeries = buildDailyMetricSeries(
    salesRecords,
    windowDays,
    (record) => record.count,
  ).slice(-SPARKLINE_DAYS);
  const ticketSeries = buildDailyMetricSeries(
    salesRecords,
    windowDays,
    (record) => computeTodayMetrics(record).ticket,
  ).slice(-SPARKLINE_DAYS);
  const expensesSeries = windowDays
    .map((day) => sumExpensesOnDate(expenses, day))
    .slice(-SPARKLINE_DAYS);

  const lowStockCount = dashboard?.lowStockProducts ?? 0;
  const lowStockLabel = lowStockCount === 1
    ? "1 producto"
    : `${lowStockCount.toLocaleString("es-CO")} productos`;
  const totals = [
    { label: "Ventas completadas", value: dashboard?.totalSales },
    { label: "Productos totales", value: dashboard?.totalProducts },
    { label: "Clientes totales", value: dashboard?.totalCustomers },
  ].map(({ label, value }) => ({ label, value: value?.toLocaleString("es-CO") }));
  const salesLoaded = dailySales !== undefined;

  return (
    <div className="space-y-3">
      {/* Today's KPIs — sparkline + real delta vs yesterday */}
      <div
        data-testid="kpi-row-1"
        className="grid grid-cols-2 gap-3 xl:grid-cols-4"
      >
        <TodayCard
          label="Ventas hoy"
          tone="green"
          loaded={salesLoaded}
          failed={salesFailed}
          value={formatCurrency(todayMetrics.sales)}
          series={salesSeries}
          delta={computeDelta(todayMetrics.sales, yesterdayMetrics.sales)}
        />
        {/* Spending is not an alarm: neutral ink, and a delta with no verdict. */}
        <TodayCard
          label="Salidas hoy"
          tone="accent"
          loaded={expenses !== undefined}
          failed={expensesFailed}
          value={formatCurrency(expensesToday)}
          series={expensesSeries}
          delta={computeDelta(expensesToday, expensesYesterday)}
          neutralDelta
        />
        <TodayCard
          label="Transacciones"
          tone="accent"
          loaded={salesLoaded}
          failed={salesFailed}
          value={String(todayMetrics.transactions)}
          series={transactionsSeries}
          delta={computeDelta(todayMetrics.transactions, yesterdayMetrics.transactions)}
        />
        <TodayCard
          label="Ticket promedio"
          tone="blue"
          loaded={salesLoaded}
          failed={salesFailed}
          value={formatCurrency(todayMetrics.ticket)}
          series={ticketSeries}
          delta={computeDelta(todayMetrics.ticket, yesterdayMetrics.ticket)}
        />
      </div>

      {/* All-time totals — one compact card, three divided cells, no sparkline
          and no footer. Three columns hold at every width, mobile included.
          Low stock is a condition to act on, so it joins as a fourth cell that
          is a link (a full row below md), and disappears when nothing needs reordering. */}
      <Card
        role="region"
        data-testid="kpi-totals"
        aria-label="Totales"
        className="overflow-hidden"
      >
        <div className={cn("grid grid-cols-3", lowStockCount > 0 && "md:grid-cols-4")}>
          {totals.map((total, index) => (
            <div key={total.label} className={cn("flex min-w-0 flex-col px-3 py-3", index > 0 && "border-l border-border")}>
              <p className="text-[13px] font-medium text-muted-foreground">
                {total.label}
              </p>
              {/* `mt-auto` keeps the three values on one baseline when a label
                  wraps to two lines and its neighbours do not (390px). */}
              <p
                className="mt-auto pt-1 truncate text-lg font-semibold text-foreground tabular-nums"
                title={total.value}
              >
                {total.value === undefined ? UNAVAILABLE : <AnimatedNumber value={total.value} />}
              </p>
            </div>
          ))}
          {lowStockCount > 0 && (
            <Link
              href={LOW_STOCK_HREF}
              data-testid="kpi-low-stock"
              aria-label={`${lowStockLabel} en stock crítico, reordenar`}
              className="group col-span-3 flex min-w-0 items-center justify-between gap-3 border-t border-border bg-danger/10 px-3 py-3 text-danger-text transition-colors hover:bg-danger/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 md:col-span-1 md:border-l md:border-t-0"
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-[13px] font-medium">Stock crítico</span>
                <span className="mt-auto truncate pt-1 text-lg font-semibold tabular-nums">
                  {lowStockLabel}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="h-4 w-4 shrink-0 transition-transform duration-150 ease-out group-hover:translate-x-0.5"
              />
            </Link>
          )}
        </div>
      </Card>

      {siteId && (
        <p className="text-[13px] text-muted-foreground">
          Gastos, productos, clientes y stock crítico son de toda la organización.
        </p>
      )}
    </div>
  );
}
