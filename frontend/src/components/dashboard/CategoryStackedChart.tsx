"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Rectangle,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BarChart3 } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { Modal } from "@/components/ui/Modal";
import { CategoryChartLegend } from "./CategoryChartLegend";
import { useSalesByCategoryDaily } from "@/hooks/useReports";
import { cn, formatCurrency } from "@/lib/utils";
import {
  buildCategoryColorMap,
  buildDateWindow,
  buildStackedDailySeries,
  countDaysInclusive,
  formatCategoryAmountTick,
  formatCategoryTooltipDate,
  formatChartDayTicks,
  pickChartDayTicks,
  type StackedDay,
} from "@/lib/dashboard";

/** Plot insets: the width left for the days is what these do not take. */
const MARGIN_X = 12;
const Y_AXIS_WIDTH = 44;

/** Least height a real sale is drawn with, gaps already taken. */
const MIN_SEGMENT = 2;

/** Generous width of one 12px semibold character of a total label. */
const LABEL_CHAR_WIDTH = 7.5;

/** A day's total in the few characters that fit above its bar. */
function formatTotalLabel(value: number) {
  const short = (amount: number) =>
    amount.toLocaleString("es-CO", { maximumFractionDigits: 1 });
  if (value >= 999_500) return `$${short(value / 1_000_000)}M`;
  if (value >= 1_000) return `$${Math.round(value / 1_000)}k`;
  return `$${Math.round(value)}`;
}

/**
 * Where one segment is drawn. Recharts stacks the raw amounts, so the day is
 * laid out again from the baseline up: a gap between segments, and a tiny sale
 * keeps its minimum by pushing the ones above it instead of hiding under them.
 */
function placeSegment(
  { y, height, baseline }: { y: number; height: number; baseline: number },
  amountsBelow: number[],
  gap: number,
) {
  const below = amountsBelow.filter((amount) => amount > 0);
  const sumBelow = below.reduce((sum, amount) => sum + amount, 0);
  // `y + height` stays on the stacked base of the segment, grow-in included.
  const perUnit = sumBelow > 0 ? (baseline - (y + height)) / sumBelow : 0;

  let bottom = baseline;
  let stacked = 0;
  for (const amount of below) {
    stacked += amount;
    bottom = Math.min(baseline - stacked * perUnit, bottom - MIN_SEGMENT) - gap;
  }
  const top = Math.min(y, bottom - MIN_SEGMENT);

  return { y: top, height: bottom - top };
}

/** Length of the one grow-in of a loaded range. */
const GROW_MS = 400;

/** Same calm pulse as the kit skeletons. */
const SKELETON_BAR =
  "w-full max-w-6 rounded-sm bg-muted-foreground/12 animate-pulse [animation-duration:2.4s] motion-reduce:animate-none";

/** Whole share of a day; a real sale never reads "0%". */
function formatShare(amount: number, total: number) {
  const share = total > 0 ? Math.round((amount / total) * 100) : 0;
  return share === 0 && amount > 0 ? "<1%" : `${share}%`;
}

/** One chart row: the day's total plus one numeric field per category. */
interface CategoryChartRow {
  date: string;
  total: number;
  [category: string]: number | string;
}

/** Shape Recharts hands to a custom tooltip content component. */
interface CategoryTooltipEntry {
  dataKey?: string | number;
  name?: string | number;
  value?: number | string;
  color?: string;
  payload?: CategoryChartRow;
}

interface CategoryTooltipContentProps {
  active?: boolean;
  payload?: CategoryTooltipEntry[];
  label?: string | number;
  coordinate?: { x?: number; y?: number };
  viewBox?: { x?: number; y?: number; width?: number; height?: number };
  /** Reports the highlighted day so keyboard users can open its detail. */
  onActiveDay?: (date: string | null) => void;
}

/**
 * Recharts tooltip content: the hovered day's total plus its per-category
 * breakdown in a floating card that follows the active bar dynamically.
 */
export function CategoryTooltipContent({
  active,
  payload,
  label,
  onActiveDay,
}: CategoryTooltipContentProps) {
  const row = payload?.[0]?.payload;
  // From the axis label: a day without sales has an empty payload.
  const activeDate = active && typeof label === "string" ? label : null;

  useEffect(() => {
    onActiveDay?.(activeDate);
  }, [activeDate, onActiveDay]);

  if (!active || !payload || payload.length === 0) {
    return null;
  }

  const total =
    typeof row?.total === "number"
      ? row.total
      : payload.reduce((sum, entry) => sum + (Number(entry.value) || 0), 0);
  // Reversed so the list reads like the bar, top of the stack first.
  const segments = payload.filter((entry) => Number(entry.value) > 0).reverse();

  return (
    <div
      data-testid="category-tooltip"
      className="pointer-events-none min-w-[175px] rounded-lg border border-border bg-card px-3 py-2.5 shadow-lg shadow-black/10 text-foreground"
    >
      <p className="text-xs font-medium text-muted-foreground">
        {formatCategoryTooltipDate(typeof row?.date === "string" ? row.date : "")}
      </p>
      <p className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
        {formatCurrency(total)}
      </p>
      {segments.length > 0 && (
        <ul className="mt-2 divide-y divide-border/50">
          {segments.map((entry) => (
            <li
              key={String(entry.dataKey)}
              className="flex items-center justify-between gap-3 py-1 text-xs"
            >
              <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
                <span
                  className="inline-block h-2 w-2 rounded-sm"
                  style={{ backgroundColor: entry.color }}
                />
                {entry.name ?? entry.dataKey}
              </span>
              <span className="flex items-center gap-2 tabular-nums">
                <span className="font-semibold text-foreground">
                  {formatCurrency(Number(entry.value))}
                </span>
                <span className="min-w-[4ch] text-right text-muted-foreground">
                  {formatShare(Number(entry.value), total)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface CategoryDayDetailModalProps {
  day: StackedDay | null;
  onClose: () => void;
  colorMap: Map<string, string>;
}

/**
 * Day detail opened from a bar. The dialog itself (focus trap, Escape, scroll
 * lock, focus restore) is the kit Modal; this component only owns the content.
 */
export function CategoryDayDetailModal({
  day,
  onClose,
  colorMap,
}: CategoryDayDetailModalProps) {
  if (!day) return null;

  const units = day.segments.reduce((sum, segment) => sum + segment.quantity, 0);
  const sold = day.segments
    .filter((segment) => segment.total > 0)
    .sort((a, b) => b.total - a.total);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={formatCategoryTooltipDate(day.date)}
      size="lg"
    >
      {/* Takes the first focus: opened with the mouse, the browser would
          otherwise outline the close button. */}
      <div
        data-testid="category-day-detail-modal"
        data-modal-autofocus
        tabIndex={0}
        className="text-foreground outline-none"
      >
        <p className="text-[13px] font-medium text-muted-foreground">
          Total recaudado
        </p>
        <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className="text-2xl font-semibold tracking-tight tabular-nums sm:text-[28px]">
            {formatCurrency(day.total)}
          </p>
          {sold.length > 0 && (
            <p className="text-[13px] text-muted-foreground tabular-nums">
              {units} {units === 1 ? "unidad" : "unidades"} en {sold.length}{" "}
              {sold.length === 1 ? "categoría" : "categorías"}
            </p>
          )}
        </div>

        {sold.length === 0 ? (
          <p className="mt-4 border-t border-border/60 py-8 text-center text-sm text-muted-foreground">
            Sin ventas registradas en esta fecha.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
            {sold.map((segment) => {
              const share = day.total > 0 ? (segment.total / day.total) * 100 : 0;

              return (
                // Wide: one line per category. Phone: the bar and its figures
                // drop to a second line under the name and the amount.
                <li
                  key={segment.category}
                  className="grid grid-cols-[minmax(0,1fr)_3.5rem_6.5rem] items-center gap-x-3 gap-y-2 py-2.5 text-sm tabular-nums sm:grid-cols-[13rem_minmax(0,1fr)_4rem_3rem_8rem] sm:gap-x-4"
                >
                  <span className="flex min-w-0 items-center gap-2 font-medium max-sm:col-span-2">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-sm"
                      style={{ backgroundColor: colorMap.get(segment.category) }}
                    />
                    <span className="truncate" title={segment.category}>
                      {segment.category}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-2 overflow-hidden rounded-sm bg-muted max-sm:row-start-2"
                  >
                    <span
                      className="block h-full rounded-sm"
                      style={{
                        width: `${share}%`,
                        backgroundColor: colorMap.get(segment.category),
                      }}
                    />
                  </span>
                  <span className="text-right text-[13px] text-muted-foreground max-sm:row-start-2">
                    {segment.quantity} und.
                  </span>
                  <span className="text-right text-[13px] text-muted-foreground max-sm:row-start-2">
                    {formatShare(segment.total, day.total)}
                  </span>
                  <span className="text-right font-semibold max-sm:col-start-3 max-sm:row-start-1">
                    {formatCurrency(segment.total)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/**
 * Stacked daily revenue by category, rebuilt on Recharts. It fetches its own
 * window (`useSalesByCategoryDaily`) and derives the title, axis and series from
 * `startDate`/`endDate`, so it no longer hardcodes a month.
 */
export function CategoryStackedChart({
  startDate,
  endDate,
  siteId,
}: {
  startDate: string;
  endDate: string;
  /** Only the requested site's sales, when the dashboard is read for one. */
  siteId?: string;
}) {
  const { data, isError, refetch } = useSalesByCategoryDaily(
    startDate,
    endDate,
    siteId,
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState<number>(500);
  const [chartHeight, setChartHeight] = useState<number>(300);
  const [activeDate, setActiveDate] = useState<string | null>(null);
  const [pinnedCategory, setPinnedCategory] = useState<string | null>(null);
  const [previewCategory, setPreviewCategory] = useState<string | null>(null);
  // Recharts animates in JavaScript, so the CSS reduced-motion rule cannot stop
  // it. Without `matchMedia` (server, tests) nothing moves.
  const [reducedMotion] = useState(
    () =>
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const chartScope = useId();
  const [selectedDay, setSelectedDay] = useState<StackedDay | null>(null);
  const hoveredDayRef = useRef<StackedDay | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (el.clientWidth > 0) {
      setChartWidth(el.clientWidth);
    }
    if (el.clientHeight > 0) {
      setChartHeight(el.clientHeight);
    }

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0) {
        setChartWidth(Math.round(entry.contentRect.width));
      }
      if (entry && entry.contentRect.height > 0) {
        setChartHeight(Math.round(entry.contentRect.height));
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const days = useMemo(
    () => buildDateWindow(endDate, countDaysInclusive(startDate, endDate)),
    [startDate, endDate],
  );
  const axisTicks = useMemo(
    () => pickChartDayTicks(days, chartWidth),
    [days, chartWidth],
  );
  const axisLabels = useMemo(() => formatChartDayTicks(axisTicks), [axisTicks]);

  const rows = data?.data;
  const series = useMemo(() => buildStackedDailySeries(rows, days), [rows, days]);
  const colorMap = useMemo(
    () => buildCategoryColorMap(rows?.map((row) => row.category)),
    [rows],
  );
  // Best seller of the range at the base. The sort is stable, so ties keep the
  // alphabetical order of the color map.
  const categories = useMemo(() => {
    const sold = new Map<string, number>();
    for (const { category, total } of series.flatMap((day) => day.segments)) {
      sold.set(category, (sold.get(category) ?? 0) + total);
    }
    return Array.from(colorMap.keys()).sort(
      (a, b) => (sold.get(b) ?? 0) - (sold.get(a) ?? 0),
    );
  }, [colorMap, series]);

  const chartData = useMemo<CategoryChartRow[]>(
    () =>
      series.map((day) => {
        const row: CategoryChartRow = { date: day.date, total: day.total };
        for (const segment of day.segments) {
          row[segment.category] = segment.total;
        }
        return row;
      }),
    [series],
  );

  const keyboardDayRef = useRef<StackedDay | null>(null);
  const trackActiveDay = useCallback(
    (date: string | null) => {
      setActiveDate(date);
      keyboardDayRef.current = date
        ? (series.find((day) => day.date === date) ?? null)
        : null;
    },
    [series],
  );

  const windowTotal = useMemo(
    () => series.reduce((sum, day) => sum + day.total, 0),
    [series],
  );

  const status = data
    ? series.every((day) => day.total === 0)
      ? "empty"
      : "ready"
    : isError
      ? "error"
      : "loading";

  const rangeKey = `${startDate}:${endDate}:${siteId ?? ""}`;
  const [grownRange, setGrownRange] = useState<string | null>(null);
  const growing =
    status === "ready" && !reducedMotion && grownRange !== rangeKey;

  useEffect(() => {
    if (!growing) return;
    const timer = setTimeout(() => setGrownRange(rangeKey), GROW_MS);
    return () => clearTimeout(timer);
  }, [growing, rangeKey]);

  const isShortRange = days.length <= 7;
  const dayWidth =
    (chartWidth - 2 * MARGIN_X - Y_AXIS_WIDTH) / Math.max(days.length, 1);
  // All or none: the widest total decides, so neighbours never overlap.
  const showTotals =
    isShortRange &&
    series.every(
      (day) =>
        formatTotalLabel(day.total).length * LABEL_CHAR_WIDTH <= dayWidth,
    );

  // Memoized so that hovering never re-renders a bar: Recharts would remount
  // its rectangles, and the dimming below needs them to stay to fade.
  const bars = useMemo(() => {
    const gap = isShortRange ? 2 : 1;
    const corner = isShortRange ? 2 : 1;
    const barCorner = isShortRange ? 5 : 3;
    // Recharts stacks bars in the order they mounted: a new ranking remounts them.
    const order = categories.join("/");

    return categories.map((category, index) => (
      <Bar
        key={`${order}:${category}`}
        dataKey={category}
        stackId="revenue"
        fill={colorMap.get(category)}
        // No per-segment stroke: on slivers the card-coloured outline ate
        // the block and made the stack look misaligned.
        stroke="none"
        maxBarSize={52}
        isAnimationActive={growing}
        animationDuration={GROW_MS}
        cursor="pointer"
        shape={(props: unknown) => {
          const rect = props as ComponentProps<typeof Rectangle> & {
            x: number;
            y: number;
            width: number;
            height: number;
            background: { y: number; height: number };
            payload: CategoryChartRow;
          };
          const row = rect.payload;
          const amount = (name: string) => Number(row[name] ?? 0);
          // A category without sales that day draws nothing.
          if (!(amount(category) > 0)) return <g />;

          const box = placeSegment(
            {
              y: rect.y,
              height: rect.height,
              baseline: rect.background.y + rect.background.height,
            },
            categories.slice(0, index).map(amount),
            gap,
          );
          const endsBar = categories
            .slice(index + 1)
            .every((name) => !(amount(name) > 0));
          const top = endsBar ? barCorner : corner;

          return (
            <g>
              <Rectangle
                {...rect}
                {...box}
                radius={[top, top, corner, corner]}
                data-date={row.date}
                data-series={index}
                className="transition-opacity duration-150 ease-out"
              />
              {endsBar && showTotals && (
                // The screen-reader table already has every total.
                <text
                  aria-hidden="true"
                  x={rect.x + rect.width / 2}
                  y={box.y - 6}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={600}
                  fill="var(--foreground)"
                  className="tabular-nums"
                >
                  {formatTotalLabel(row.total)}
                </text>
              )}
            </g>
          );
        }}
        onClick={(barData) => {
          const date = (barData?.payload as CategoryChartRow | undefined)?.date;
          const match = series.find((s) => s.date === date);
          if (match) setSelectedDay(match);
        }}
      />
    ));
  }, [categories, colorMap, series, growing, isShortRange, showTotals]);

  // Same reason as the bars: fresh axis props make Recharts lay the bars out
  // again.
  const axes = useMemo(
    () => (
      <>
        <CartesianGrid
          vertical={false}
          stroke="var(--border)"
          strokeOpacity={0.45}
        />
        <YAxis
          width={Y_AXIS_WIDTH}
          tickLine={false}
          axisLine={false}
          tickCount={4}
          tickMargin={6}
          tickFormatter={(value: number) => formatCategoryAmountTick(Number(value))}
          tick={{
            fontSize: 12,
            fill: "var(--muted-foreground)",
            fontFamily: "var(--font-sans-face)",
          }}
        />
        <XAxis
          dataKey="date"
          ticks={axisTicks}
          interval={0}
          tickFormatter={(value: string) => axisLabels.get(value) ?? ""}
          tickLine={{ stroke: "var(--border)", strokeOpacity: 0.45 }}
          tickSize={4}
          tickMargin={6}
          height={30}
          axisLine={{ stroke: "var(--border)", strokeOpacity: 1 }}
          tick={{
            fontSize: 12,
            fill: "var(--muted-foreground)",
          }}
        />
      </>
    ),
    [axisTicks, axisLabels],
  );

  const highlighted = categories.indexOf(
    previewCategory ?? pinnedCategory ?? "",
  );
  const dimmed = [
    activeDate && `:not([data-date="${activeDate}"])`,
    highlighted >= 0 && `:not([data-series="${highlighted}"])`,
  ]
    .filter(Boolean)
    .map(
      (filter) =>
        `[data-chart-scope="${chartScope}"] .recharts-bar-rectangle path${filter}`,
    )
    .join(",");

  const tooltipOffset = Math.max(
    18,
    Math.round((chartWidth - 24) / Math.max(days.length, 1) / 2) + 8,
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-visible">
      <div className="flex items-start justify-between gap-2">
        <p
          data-testid="category-chart-title"
          className="text-sm font-semibold tracking-tight text-foreground"
        >
          Ingresos por categoría
        </p>
        <span
          data-testid="category-chart-range"
          className="shrink-0 text-[13px] text-muted-foreground tabular-nums"
        >
          Últimos {days.length} días
        </span>
      </div>

      {status === "ready" && (
        <div className="sr-only" data-testid="category-chart-summary">
          <p>
            {`Ingresos por categoría de los últimos ${days.length} días: ${formatCurrency(windowTotal)} en total.`}
          </p>
          <p>
            Usa las flechas para recorrer los días y Enter para abrir el detalle.
          </p>
          <table>
            <caption>Ventas por día</caption>
            <thead>
              <tr>
                <th scope="col">Día</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {series.map((day) => (
                <tr key={day.date}>
                  <td>{formatCategoryTooltipDate(day.date)}</td>
                  <td>{formatCurrency(day.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div
        ref={containerRef}
        data-testid="category-stacked-chart"
        data-day-count={series.length}
        data-start-date={startDate}
        data-end-date={endDate}
        data-chart-scope={chartScope}
        className={cn(
          "mt-4 min-h-0 w-full flex-1 overflow-visible relative",
          // Only the keyboard focuses the plot, and it gets the app's own ring.
          "[&_.recharts-surface]:rounded-lg [&_.recharts-surface]:outline-none [&_.recharts-surface:focus-visible]:ring-2 [&_.recharts-surface:focus-visible]:ring-primary/40",
          status === "ready" && "cursor-pointer",
        )}
        // A press would focus the plot and outline it, once more when the dialog
        // it opens gives the focus back.
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          const day = keyboardDayRef.current;
          if (!day) return;
          event.preventDefault();
          setSelectedDay(day);
        }}
        onClick={() => {
          if (hoveredDayRef.current) {
            setSelectedDay(hoveredDayRef.current);
          }
        }}
      >
        {status === "ready" && (
          <>
            {dimmed && <style>{`${dimmed}{opacity:0.3}`}</style>}
            <BarChart
              width={chartWidth}
              height={chartHeight}
              data={chartData}
              // A share of the day on each side: bars take 56% or 68% of it.
              barCategoryGap={isShortRange ? "22%" : "16%"}
              // The totals need headroom above the tallest bar.
              margin={{
                top: showTotals ? 24 : 12,
                right: MARGIN_X,
                bottom: 0,
                left: MARGIN_X,
              }}
              accessibilityLayer
              className="cursor-pointer"
              onMouseMove={(state) => {
                if (typeof state?.activeLabel === "string") {
                  const match = series.find((s) => s.date === state.activeLabel);
                  if (match) hoveredDayRef.current = match;
                } else {
                  const rawIdx = state?.activeTooltipIndex ?? state?.activeIndex;
                  if (rawIdx !== undefined && rawIdx !== null) {
                    const idx = Number(rawIdx);
                    if (!isNaN(idx) && series[idx]) {
                      hoveredDayRef.current = series[idx];
                    }
                  }
                }
              }}
              onMouseLeave={() => {
                hoveredDayRef.current = null;
              }}
              onClick={(state) => {
                if (typeof state?.activeLabel === "string") {
                  const match = series.find((s) => s.date === state.activeLabel);
                  if (match) {
                    setSelectedDay(match);
                    return;
                  }
                }
                const rawIdx = state?.activeTooltipIndex ?? state?.activeIndex;
                if (rawIdx !== undefined && rawIdx !== null) {
                  const idx = Number(rawIdx);
                  if (!isNaN(idx) && series[idx]) {
                    setSelectedDay(series[idx]);
                    return;
                  }
                }
                if (hoveredDayRef.current) {
                  setSelectedDay(hoveredDayRef.current);
                }
              }}
            >
              {axes}
              <Tooltip
                offset={tooltipOffset}
                position={{ y: 8 }}
                isAnimationActive={!reducedMotion}
                animationDuration={380}
                animationEasing="ease-out"
                allowEscapeViewBox={{ x: false, y: false }}
                wrapperStyle={{
                  zIndex: 50,
                  outline: "none",
                  pointerEvents: "none",
                  transition: reducedMotion
                    ? undefined
                    : "transform 380ms cubic-bezier(0.16, 1, 0.3, 1), opacity 260ms ease-out",
                }}
                cursor={{ fill: "var(--primary)", fillOpacity: 0.08, rx: 8, ry: 8 }}
                content={<CategoryTooltipContent onActiveDay={trackActiveDay} />}
              />
              {bars}
            </BarChart>
          </>
        )}
        {status === "loading" && (
          <div role="status" className="flex h-full items-end gap-2 px-3 pb-6">
            <span className="sr-only">Cargando ventas por categoría…</span>
            {["h-2/5", "h-3/5", "h-1/3", "h-4/5", "h-1/2", "h-2/3", "h-2/5"].map(
              (height, index) => (
                <div key={index} className="flex h-full flex-1 items-end justify-center">
                  <div className={cn(SKELETON_BAR, height)} />
                </div>
              ),
            )}
          </div>
        )}
        {status === "error" && (
          <ErrorState
            message="No pudimos cargar las ventas por categoría."
            retryLabel="Reintentar"
            onRetry={() => void refetch()}
            className="h-full min-h-0 border-0 shadow-none"
          />
        )}
        {status === "empty" && (
          <EmptyState
            icon={<BarChart3 className="h-5 w-5" />}
            title={`Sin ventas en los últimos ${days.length} días`}
            className="h-full min-h-0"
          />
        )}
      </div>

      {status === "ready" && (
        <CategoryChartLegend
          categories={categories}
          colorMap={colorMap}
          pinned={pinnedCategory}
          onPin={setPinnedCategory}
          onPreview={setPreviewCategory}
        />
      )}

      {/* Day Detail Mini Modal */}
      <CategoryDayDetailModal
        day={selectedDay}
        onClose={() => setSelectedDay(null)}
        colorMap={colorMap}
      />
    </div>
  );
}
