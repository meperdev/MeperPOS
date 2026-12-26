"use client";

import { useState } from "react";
import { Download, FileDown } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { CashPaymentsBlock } from "@/components/reports/CashPaymentsBlock";
import { CategoriesBlock } from "@/components/reports/CategoriesBlock";
import { CustomersBlock } from "@/components/reports/CustomersBlock";
import { DailyReportSection } from "@/components/reports/DailyReportSection";
import { EconomySection } from "@/components/reports/EconomySection";
import { InventoryBlock } from "@/components/reports/InventoryBlock";
import { PeriodFilter } from "@/components/reports/PeriodFilter";
import { ProductProfitBlock } from "@/components/reports/ProductProfitBlock";
import { SellerPerformanceBlock } from "@/components/reports/SellerPerformanceBlock";
import { TopProductsBlock } from "@/components/reports/TopProductsBlock";
import { SiteFilter } from "@/components/reports/SiteFilter";
import { useDailyReport } from "@/hooks/useDailyReport";
import { useLocations } from "@/hooks/useLocations";
import {
  useCashFlow,
  useCustomerStatistics,
  useEconomicOverview,
  useInventorySnapshot,
  useSalesByCategory,
  useSalesByPaymentMethod,
  useTopSellingProducts,
  useUserPerformance,
} from "@/hooks/useReports";
import { useToast } from "@/contexts/ToastContext";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { api, getApiErrorMessage } from "@/lib/api";
import { customerRanking, reportPeriodPresets } from "@/lib/reportPresentation";
import { getBogotaDateInputValue } from "@/lib/utils";
import type { AppliedRange } from "@/types";

function rangeLabel(range?: AppliedRange) {
  if (!range?.startDate && !range?.endDate) return "Período completo";
  const format = (value: string | null) => {
    if (!value) return null;
    const [year, month, day] = value.split("-").map(Number);
    return new Intl.DateTimeFormat("es-CO", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "America/Bogota",
    }).format(new Date(Date.UTC(year, month - 1, day, 12)));
  };
  const start = format(range.startDate);
  const end = format(range.endDate);
  return start && end ? `${start} - ${end}` : start ? `Desde ${start}` : `Hasta ${end}`;
}

export default function ReportsPage() {
  const toast = useToast();
  const presets = reportPeriodPresets(getBogotaDateInputValue());
  const [range, setRange] = useState(() => {
    const thisMonth = presets.find((preset) => preset.id === "thisMonth")!;
    return { startDate: thisMonth.startDate, endDate: thisMonth.endDate };
  });
  const [showExporting, setShowExporting] = useState(false);
  const [isDownloadingDailyReport, setIsDownloadingDailyReport] = useState(false);
  // The site every sales figure is read for; empty means the whole
  // organization. The directory already applies the access rule.
  const [siteId, setSiteId] = useState("");
  const { startDate, endDate } = range;
  const sites = useLocations();
  const siteOptions = sites.data ?? [];
  // "Todas las sedes" is the empty value of the selector; the queries take the
  // absence of a site, never an empty id.
  const selectedSiteId = siteId || undefined;
  // Expenses and cash carry no site, so those blocks keep the organization's
  // answers and say so; only the sales figures follow the selector.
  const organizationScope = siteId !== "";

  const dailyReport = useDailyReport();
  const economic = useEconomicOverview(startDate, endDate);
  const cash = useCashFlow(startDate, endDate);
  const inventory = useInventorySnapshot(startDate, endDate, selectedSiteId);
  const paymentMethods = useSalesByPaymentMethod(startDate, endDate, selectedSiteId);
  const categories = useSalesByCategory(startDate, endDate, selectedSiteId);
  const topProducts = useTopSellingProducts(startDate, endDate, 5, selectedSiteId);
  const customers = useCustomerStatistics(startDate, endDate, selectedSiteId);
  const sellers = useUserPerformance(startDate, endDate, selectedSiteId);
  const current = economic.data?.current;
  // The filter already states the period; only a server adjustment adds to it.
  const applied = economic.data?.appliedRange;
  const adjustedLabel =
    applied && (applied.startDate !== startDate || applied.endDate !== endDate)
      ? rangeLabel(applied)
      : undefined;
  // A customer ranking of one row is a sentence, so it cannot share a row with
  // the sellers table: the table takes the full width instead of pairing with a
  // card that is not there.
  const customersAreCard =
    customers.isLoading ||
    Boolean(customers.error) ||
    customerRanking(customers.data?.topCustomers ?? []).mode === "table";

  const handleEconomicExport = async () => {
    setShowExporting(true);
    try {
      await api.exportData("/exports/economic", {
        format: "excel",
        type: "economic",
        startDate,
        endDate,
      });
      toast.success("Exportación económica generada correctamente");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo generar la exportación"));
    } finally {
      setShowExporting(false);
    }
  };

  const handleDailyReportPdf = async () => {
    setIsDownloadingDailyReport(true);
    try {
      await api.downloadData("/reports/daily-report/pdf");
      toast.success("Reporte del día descargado");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo generar el reporte del día"));
    } finally {
      setIsDownloadingDailyReport(false);
    }
  };

  return (
    <DashboardLayout>
      <div className="space-y-4 lg:space-y-5">
        <PageHeader
          title="Reportes"
          subtitle="Así va tu negocio"
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleDailyReportPdf}
                loading={isDownloadingDailyReport}
                className="shrink-0"
              >
                {!isDownloadingDailyReport && (
                  <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Reporte del día (PDF)
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleEconomicExport}
                loading={showExporting}
                className="shrink-0"
              >
                {!showExporting && <Download className="h-3.5 w-3.5" aria-hidden="true" />}
                Exportar
              </Button>
            </>
          }
        />

        <DailyReportSection
          report={dailyReport.data}
          isLoading={dailyReport.isLoading}
          error={dailyReport.error}
          onRetry={() => dailyReport.refetch()}
          onRefresh={() => dailyReport.refetch()}
          isRefreshing={dailyReport.isFetching}
        />

        <PeriodFilter
          presets={presets}
          startDate={startDate}
          endDate={endDate}
          adjustedLabel={adjustedLabel}
          onChange={setRange}
          siteFilter={
            <SiteFilter sites={siteOptions} value={siteId} onChange={setSiteId} />
          }
        />

        <div className="space-y-4 lg:space-y-5">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            Análisis del período
          </h2>

          <EconomySection query={economic} organizationScope={organizationScope} />

          {/* Money first, one card wide: cash and how it was paid. */}
          <CashPaymentsBlock
            cash={cash}
            payments={paymentMethods}
            cashOrganizationScope={organizationScope}
          />

          {/* Stock is the same kind of answer: four figures on one strip. */}
          <InventoryBlock query={inventory} />

          {/* Comparable cards share a row and stretch to the taller one. */}
          <div className="grid items-stretch gap-4 lg:gap-5 xl:grid-cols-2">
            <TopProductsBlock query={topProducts} className="h-full" />
            <ProductProfitBlock
              products={current?.products ?? []}
              isLoading={economic.isLoading}
              error={economic.error}
              onRetry={() => economic.refetch()}
              className="h-full"
            />
          </div>

          <CategoriesBlock query={categories} />

          {customersAreCard ? (
            <div className="grid items-stretch gap-4 lg:gap-5 xl:grid-cols-2">
              <CustomersBlock query={customers} className="h-full" />
              <SellerPerformanceBlock query={sellers} className="h-full" />
            </div>
          ) : (
            <>
              <CustomersBlock query={customers} />
              <SellerPerformanceBlock query={sellers} />
            </>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
