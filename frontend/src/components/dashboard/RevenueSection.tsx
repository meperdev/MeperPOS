"use client";

import { useMemo, useState } from "react";
import { Card } from "@/components/ui/Card";
import { Select } from "@/components/ui/Select";
import { CategoryStackedChart } from "./CategoryStackedChart";
import { PaymentMethodsCard } from "./PaymentMethodsCard";
import { TopProductsCard } from "./TopProductsCard";
import {
  DASHBOARD_RANGES,
  DEFAULT_DASHBOARD_RANGE,
  resolveDashboardRange,
  type DashboardRangeKey,
} from "@/lib/dashboard";
import { getBogotaDateInputValue } from "@/lib/utils";

const RANGE_OPTIONS = DASHBOARD_RANGES.map((range) => ({
  value: range.key,
  label: range.label,
}));

export function RevenueSection({ siteId }: { siteId?: string }) {
  return <RevenueSectionInner today={getBogotaDateInputValue()} siteId={siteId} />;
}

/**
 * One 60/40 revenue piece: a shared range selector driving three cards. The
 * piece owns the range state and hands each child the resolved `startDate` /
 * `endDate`; every child fetches its own data.
 *
 * Height is fixed on `xl` (`xl:h-[30rem]`) so switching the range — which only
 * changes the number of bars, not the number of cards — never resizes the
 * section. Below `xl` the chart takes the full row, since beside the sidebar the
 * side cards would cut their names, and those two size to their content.
 */
export function RevenueSectionInner({
  today,
  siteId,
}: {
  today: string;
  /** Every card in the piece reads the same site, so the three never disagree. */
  siteId?: string;
}) {
  const [range, setRange] = useState<DashboardRangeKey>(DEFAULT_DASHBOARD_RANGE);
  const { startDate, endDate } = useMemo(
    () => resolveDashboardRange(range, today),
    [range, today],
  );

  return (
    <section data-testid="revenue-section" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold tracking-tight text-foreground">
          Ingresos
        </p>
        <div className="w-36">
          <Select
            options={RANGE_OPTIONS}
            value={range}
            onChange={(value) => setRange(value as DashboardRangeKey)}
            placeholder="Rango"
          />
        </div>
      </div>

      <div className="mt-2.5 grid gap-3 xl:h-[30rem] xl:grid-cols-5">
        <Card className="relative flex h-[26rem] min-w-0 flex-col overflow-visible p-4 text-foreground sm:p-5 xl:col-span-3 xl:h-full xl:min-h-0">
          <CategoryStackedChart startDate={startDate} endDate={endDate} siteId={siteId} />
        </Card>

        <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:col-span-2 xl:h-full xl:min-h-0 xl:grid-cols-1 xl:grid-rows-2">
          <Card className="flex h-auto min-h-0 flex-col overflow-hidden p-4 text-foreground xl:h-full">
            <PaymentMethodsCard startDate={startDate} endDate={endDate} siteId={siteId} />
          </Card>
          <Card className="flex h-auto min-h-0 flex-col overflow-hidden p-4 text-foreground xl:h-full">
            <TopProductsCard startDate={startDate} endDate={endDate} siteId={siteId} />
          </Card>
        </div>
      </div>
    </section>
  );
}
