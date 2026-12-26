"use client";

import { useState } from "react";
import { BarChart3 } from "lucide-react";
import { categoryShares } from "@/lib/reportPresentation";
import { formatCurrency } from "@/lib/utils";
import type { ReportEnvelope, SaleByCategory } from "@/types";
import { CHART_OTHER_COLOR, chartSeriesColor } from "./chartColors";
import { QuerySection, type ReportQuery } from "./QuerySection";
import { SegmentedBar } from "./SegmentedBar";

/**
 * One 100%-stacked bar plus a descending legend: the five biggest categories
 * and everything else as "Otras". A ranking of thin bars per category was
 * unreadable past the third row — the share of the total is the question here.
 * The card runs full width, so the legend uses two columns on wide screens.
 */
export function CategoriesBlock({
  query,
  className,
}: {
  query: ReportQuery<ReportEnvelope<SaleByCategory[]>>;
  className?: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const shares = categoryShares(query.data?.data ?? []).map((slice, index) => ({
    ...slice,
    color: slice.label === "Otras" ? CHART_OTHER_COLOR : chartSeriesColor(index),
  }));

  return (
    <QuerySection
      query={query}
      title="Categorías"
      icon={BarChart3}
      loadingLabel="Cargando categorías…"
      loadingRows={5}
      loadingColumns={2}
      errorMessage="No se pudieron cargar categorías"
      isEmpty={shares.length === 0}
      emptyText="Sin ventas por categoría en el período."
      className={className}
    >
      <div className="space-y-3">
        <SegmentedBar
          label="Mezcla de ventas por categoría"
          active={active}
          segments={shares.map((slice) => ({
            key: slice.label,
            value: slice.total,
            color: slice.color,
            title: `${slice.label}: ${slice.percentage}%`,
          }))}
        />

        <ul data-category-legend className="grid gap-x-8 lg:grid-cols-2">
          {shares.map((slice) => (
            <li
              key={slice.label}
              tabIndex={0}
              onMouseEnter={() => setActive(slice.label)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(slice.label)}
              onBlur={() => setActive(null)}
              className="flex items-center justify-between gap-3 border-b border-border/40 py-1.5 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: slice.color }}
                />
                <span className="truncate text-[13px] text-foreground">{slice.label}</span>
              </span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="text-[13px] text-muted-foreground tabular-nums">
                  {slice.percentage}%
                </span>
                <span className="text-[13px] font-semibold text-foreground tabular-nums">
                  {formatCurrency(slice.total)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </QuerySection>
  );
}
