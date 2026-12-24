"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useSales } from "@/hooks/useSales";
import { useLocations } from "@/hooks/useLocations";
import { downloadReceiptPdf, openReceiptPdf } from "@/hooks/useReceipt";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { ErrorState } from "@/components/ui/ErrorState";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Modal } from "@/components/ui/Modal";
import {
  COLLECTION_CONTENT_ENTER_CLASSES,
  COLLECTION_GRID_CLASSES,
  COLLECTION_PENDING_CLASSES,
  COLLECTION_PENDING_OPACITY_CLASS,
} from "@/components/ui/collectionGrid";
import { Pagination } from "@/components/ui/Pagination";
import { CollectionSkeleton, CollectionViewSkeleton } from "@/components/ui/CollectionSkeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  FilterBar,
  FilterClearButton,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { Table, TableHeader, TableRow, TableCell } from "@/components/ui/Table";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import { useEffectiveViewMode, useMediaQuery } from "@/hooks/useEffectiveViewMode";
import { useDeferredLoading } from "@/hooks/useDeferredLoading";
import { useResponsivePageSize } from "@/hooks/useResponsivePageSize";
import {
  COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
  COLLECTION_CARD_MIN_WIDTH,
  COLLECTION_GRID_GAP,
  MAX_COLLECTION_PAGE_SIZE,
  MIN_VISIBLE_ROWS,
  remapPageForPageSize,
} from "@/lib/collection-grid";
import { Download, Receipt } from "lucide-react";
import {
  cn,
  formatCurrency,
  formatDateTime,
  getBogotaDateInputValue,
  shiftDateInputValue,
} from "@/lib/utils";
import type { Sale } from "@/types";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/contexts/ToastContext";
import { getApiErrorMessage } from "@/lib/api";
import { hasAnyRole } from "@/lib/auth";
import { activationProps } from "@/lib/activation";
import { PaymentStateBadge, getPaymentState } from "@/components/sales/PaymentState";
import { SaleCardRow } from "@/components/sales/SaleCardRow";
import { StatusBadge } from "@/components/ui/StatusBadge";

/** A history is read by comparing rows, so it opens as a table; phones keep cards. */
const DEFAULT_VIEW = "table";

/** Card view floor: the fixed card page this list always had. */
const DEFAULT_CARD_PAGE_SIZE = 9;

/**
 * The columns the table shows: all of them from 1400px, where nine fit without
 * cutting the names, and the folded five below it.
 */
function useSalesColumnCount(isAdmin: boolean) {
  const isExtraWide = useMediaQuery("(min-width: 1400px)");
  if (!isExtraWide) return 5;
  return isAdmin ? 9 : 8;
}

function SalesPageContent() {
  const { user: currentUser } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const isAdmin = hasAnyRole(currentUser?.role, ["ADMIN"]);
  const columnCount = useSalesColumnCount(isAdmin);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [siteId, setSiteId] = useState("");
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useEffectiveViewMode("sales", DEFAULT_VIEW);
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const customerId = searchParams.get("customerId") ?? "";
  const customerLabel = searchParams.get("customerName") ?? "";
  // Only a multi-site organization gets the filter: with one readable site it
  // would narrow nothing. The directory already applies the access rule.
  const sites = useLocations();
  const siteOptions = sites.data ?? [];
  const showSiteFilter = siteOptions.length > 1;

  // Card view fills the viewport with the cards that fit; table view fits whole
  // rows between the table's top edge and the pager (see useResponsivePageSize).
  const {
    pageSize: gridPageSize,
    containerRef: gridRef,
    footerRef,
    tableRef,
  } = useResponsivePageSize({
    minCardWidth: COLLECTION_CARD_MIN_WIDTH,
    gap: COLLECTION_GRID_GAP,
    rowHeight: COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
    minRows: MIN_VISIBLE_ROWS,
    min: DEFAULT_CARD_PAGE_SIZE,
    max: MAX_COLLECTION_PAGE_SIZE,
    enabled: viewMode === "grid",
  });
  const pageSize = gridPageSize;

  // Re-anchor on the item the user was already looking at when a resize changes
  // the page size, instead of leaving them on a page that now starts elsewhere.
  const previousPageSize = useRef(pageSize);
  useEffect(() => {
    const previous = previousPageSize.current;
    if (previous === pageSize) return;
    previousPageSize.current = pageSize;
    const nextPage = remapPageForPageSize({ page, previousSize: previous, nextSize: pageSize });
    if (nextPage !== page) setPage(nextPage);
  }, [pageSize, page]);

  const todayValue = getBogotaDateInputValue();
  const weekStartValue = shiftDateInputValue(todayValue, -6);
  const monthStartValue = shiftDateInputValue(todayValue, -29);
  const isAllDatesActive = !startDate && !endDate;
  const isTodayActive = startDate === todayValue && endDate === todayValue;
  const isWeekActive = startDate === weekStartValue && endDate === todayValue;
  const isMonthActive = startDate === monthStartValue && endDate === todayValue;

  const setAllDates = () => {
    setPage(1);
    setStartDate("");
    setEndDate("");
  };

  const setToday = () => {
    const today = getBogotaDateInputValue();
    setPage(1);
    setStartDate(today);
    setEndDate(today);
  };

  const setThisWeek = () => {
    const today = getBogotaDateInputValue();
    setPage(1);
    setStartDate(shiftDateInputValue(today, -6));
    setEndDate(today);
  };

  const setLast30Days = () => {
    const today = getBogotaDateInputValue();
    setPage(1);
    setStartDate(shiftDateInputValue(today, -29));
    setEndDate(today);
  };

  const {
    data,
    isLoading,
    isFetching,
    isError: salesFailed,
    error: salesError,
    refetch: refetchSales,
  } = useSales({
    page,
    limit: pageSize,
    status: status || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    search: search.trim() || undefined,
    customerId: customerId || undefined,
    locationId: siteId || undefined,
  });
  // Only the first load paints a skeleton, and only after a short grace period.
  const showSkeleton = useDeferredLoading(isLoading);
  const sales = data?.data ?? [];
  const meta = data?.meta;

  useEffect(() => {
    if (meta && meta.totalPages > 0 && page > meta.totalPages) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPage(1);
    }
  }, [meta, page]);

  const isFiltered = Boolean(
    search.trim() || status || siteId || startDate || endDate || customerId,
  );
  const clearFilters = () => {
    setSearch("");
    setStatus("");
    setSiteId("");
    setAllDates();
    if (customerId) router.replace("/sales");
  };
  const emptyState = isFiltered ? (
    <div className="col-span-full flex w-full flex-col items-center pb-4">
      <EmptyState
        icon={<Receipt className="w-6 h-6 text-muted-foreground/30" />}
        title="Sin resultados para los filtros aplicados"
        className="min-h-0 pb-3"
      />
      <Button size="sm" variant="secondary" onClick={clearFilters}>
        Limpiar filtros
      </Button>
    </div>
  ) : (
    <EmptyState
      icon={<Receipt className="w-6 h-6 text-muted-foreground/30" />}
      title="No hay ventas registradas"
    />
  );

  const handleViewDetails = (sale: Sale) => {
    setSelectedSale(sale);
    setShowDetailModal(true);
  };

  const handleDownloadReceipt = async (saleId: string) => {
    try {
      await downloadReceiptPdf(saleId);
    } catch (error) {
      toast.error(
        getApiErrorMessage(error, "Error al descargar el comprobante"),
      );
    }
  };

  const handleOpenReceipt = async (saleId: string) => {
    try {
      await openReceiptPdf(saleId);
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Error al abrir el comprobante"));
    }
  };




  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        {/* Page Header */}
<PageHeader
          title="Ventas"
          subtitle={isAdmin ? "Historial de transacciones" : "Mis transacciones"}
          count={meta ? `${meta.total} registros` : undefined}
        />

        {/* Filter Bar */}
        <FilterBar
          searchValue={search}
          onSearchChange={(value) => {
            setPage(1);
            setSearch(value);
          }}
          searchPlaceholder="Buscar por N° o cliente..."
          preContent={
            customerId ? (
              <div className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-1.5">
                <Badge variant="secondary" className="max-w-full truncate">
                  Historial de cliente {customerLabel ? `: ${customerLabel}` : "filtrado"}
                </Badge>
                <FilterClearButton
                  label="Quitar filtro"
                  onClick={() => {
                    setPage(1);
                    router.replace("/sales");
                  }}
                />
              </div>
            ) : undefined
          }
          filterControls={
            <>
              <Select
                value={status}
                onChange={(val) => {
                  setPage(1);
                  setStatus(val);
                }}
                placeholder="Todos los estados"
                className="w-full sm:w-44 shrink-0"
                options={[
                  { value: "", label: "Todos los estados" },
                  { value: "COMPLETED", label: "Completada" },
                  { value: "CANCELLED", label: "Cancelada" },
                ]}
              />
              {showSiteFilter && (
                <Select
                  value={siteId}
                  onChange={(val) => {
                    setPage(1);
                    setSiteId(val);
                  }}
                  placeholder="Todas las sedes"
                  className="w-full sm:w-44 shrink-0"
                  options={[
                    { value: "", label: "Todas las sedes" },
                    ...siteOptions.map((site) => ({
                      value: site.id,
                      label: site.name,
                    })),
                  ]}
                />
              )}
              <FilterGroup label="Período">
                <FilterOptionButton active={isAllDatesActive} onClick={setAllDates}>
                  Todas
                </FilterOptionButton>
                <FilterOptionButton active={isTodayActive} onClick={setToday}>
                  Hoy
                </FilterOptionButton>
                <FilterOptionButton active={isWeekActive} onClick={setThisWeek}>
                  7 días
                </FilterOptionButton>
                <FilterOptionButton active={isMonthActive} onClick={setLast30Days}>
                  30 días
                </FilterOptionButton>
              </FilterGroup>
              <ViewModeToggle
                value={viewMode}
                onChange={(mode) => {
                  setPage(1);
                  setViewMode(mode);
                }}
              />
            </>
          }
        />

        {/* Table */}
        {salesFailed && !data ? (
          <ErrorState
            message={getApiErrorMessage(salesError, "No se pudieron cargar las ventas.")}
            retryLabel="Reintentar"
            onRetry={() => void refetchSales()}
          />
        ) : showSkeleton ? (
          <CollectionSkeleton
            viewMode={viewMode}
            columns={columnCount}
            rows={6}
            label="Cargando ventas..."
          />
        ) : isLoading ? null : (
          <>
            {/* Cards View */}
            <div
              ref={gridRef}
              aria-busy={isFetching}
              className={cn(
                "flex-1",
                viewMode === "grid"
                  ? cn(COLLECTION_GRID_CLASSES, "content-start")
                  : "md:hidden space-y-2",
                COLLECTION_CONTENT_ENTER_CLASSES,
                COLLECTION_PENDING_CLASSES,
                isFetching && COLLECTION_PENDING_OPACITY_CLASS,
              )}
            >
              {sales.length === 0 ? (
                emptyState
              ) : (
                sales.map((sale) => (
                  <div
                    key={sale.id}
                    {...activationProps(() => handleViewDetails(sale), `Ver detalle de venta ${sale.saleNumber}`)}
                    className="cursor-pointer rounded-xl border border-border/70 bg-card p-4 shadow-2xs space-y-2 transition-colors hover:border-border active:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-foreground tabular-nums">
                        #{sale.saleNumber}
                      </span>
                      <StatusBadge domain="sale" status={sale.status} dot={false} />
                    </div>

                    <div>
                      <p
                        className={cn(
                          "truncate text-sm font-medium",
                          sale.customer?.name ? "text-foreground" : "text-muted-foreground",
                        )}
                        title={sale.customer?.name}
                      >
                        {sale.customer?.name || "Sin cliente"}
                      </p>
                      <p className="text-lg font-semibold text-foreground tabular-nums">
                        {formatCurrency(sale.total)}
                      </p>
                    </div>

                    <div className="space-y-1 border-t border-border/60 pt-2">
                      <SaleCardRow title={formatDateTime(sale.createdAt)}>
                        {formatDateTime(sale.createdAt)}
                      </SaleCardRow>
                      {isAdmin && sale.user?.name && (
                        <SaleCardRow title={sale.user.name}>{sale.user.name}</SaleCardRow>
                      )}
                      {sale.originSite?.name && (
                        <SaleCardRow title={sale.originSite.name}>
                          {sale.originSite.name}
                        </SaleCardRow>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <PaymentStateBadge
                          payments={sale.payments}
                          financed={sale.financed}
                          className={cn(
                            "text-[13px] font-normal",
                            !sale.financed && "text-muted-foreground",
                          )}
                        />
                        <div
                          className="flex items-center gap-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleOpenReceipt(sale.id)}
                            className="h-9 w-9 px-0"
                            title="Ver comprobante" aria-label={`Ver comprobante de venta ${sale.saleNumber}`}
                          >
                            <Receipt className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleDownloadReceipt(sale.id)}
                            className="h-9 w-9 px-0"
                            title="Descargar comprobante" aria-label={`Descargar comprobante de venta ${sale.saleNumber}`}
                          >
                            <Download className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Table View */}
            {viewMode === "table" && (
            <div
              className={cn(
                "hidden md:block w-full rounded-xl border border-border/70 bg-card shadow-2xs overflow-hidden",
                COLLECTION_CONTENT_ENTER_CLASSES,
                COLLECTION_PENDING_CLASSES,
                isFetching && COLLECTION_PENDING_OPACITY_CLASS,
              )}
            >
              <div ref={tableRef} className="overflow-x-auto">
                {/* Min width only when there are rows: an empty state must not scroll sideways. */}
                {/* Nine columns below `2xl` only fit with tighter inner gutters. */}
                <Table
                  variant="default"
                  className={cn(
                    "min-[1400px]:max-2xl:[&_:is(th,td):not(:first-child,:last-child)]:px-2",
                    sales.length > 0 && "min-w-[680px]",
                  )}
                >
                  <TableHeader>
                    <TableRow>
                      <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                        N°
                      </TableCell>
                      <TableCell as="th" className="hidden min-[1400px]:table-cell text-left text-xs font-medium text-muted-foreground">
                        Fecha
                      </TableCell>
                      <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                        Cliente
                      </TableCell>
                      {isAdmin && (
                        <TableCell as="th" className="hidden min-[1400px]:table-cell text-left text-xs font-medium text-muted-foreground">
                          Vendedor
                        </TableCell>
                      )}
                      <TableCell as="th" className="hidden min-[1400px]:table-cell text-left text-xs font-medium text-muted-foreground">
                        Sede
                      </TableCell>
                      <TableCell as="th" className="hidden min-[1400px]:table-cell text-left text-xs font-medium text-muted-foreground">
                        Método
                      </TableCell>
                      <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                        Estado
                      </TableCell>
                      <TableCell as="th" numeric className="text-xs font-medium text-muted-foreground">
                        Total
                      </TableCell>
                      <TableCell as="th" className="text-right text-xs font-medium text-muted-foreground">
                        Acciones
                      </TableCell>
                    </TableRow>
                  </TableHeader>
                  <tbody>
                    {sales.length === 0 ? (
                      <tr>
                        <td colSpan={columnCount} className="text-center py-14">
                          {emptyState}
                        </td>
                      </tr>
                    ) : (
                      sales.map((sale) => (
                        <TableRow
                          key={sale.id}
                          {...activationProps(() => handleViewDetails(sale), `Ver detalle de venta ${sale.saleNumber}`)}
                          className="cursor-pointer active:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/40"
                        >
                          <TableCell className="whitespace-nowrap">
                            <span className="text-sm font-semibold text-foreground tabular-nums">
                              #{sale.saleNumber}
                            </span>
                            <span className="block text-[13px] text-muted-foreground min-[1400px]:hidden">
                              {formatDateTime(sale.createdAt)}
                            </span>
                          </TableCell>
                          <TableCell className="hidden min-[1400px]:table-cell text-muted-foreground whitespace-nowrap">
                            {formatDateTime(sale.createdAt)}
                          </TableCell>
                          {/* `max-w-0` lets the names shrink; their widths share the spare room. */}
                          <TableCell className="w-full max-w-0 truncate min-[1400px]:w-[22%]">
                            {sale.customer?.name ? (
                              <span className="text-sm font-medium text-foreground" title={sale.customer.name}>
                                {sale.customer.name}
                              </span>
                            ) : (
                              <span className="text-[13px] text-muted-foreground">
                                Sin cliente
                              </span>
                            )}
                          </TableCell>
                          {isAdmin && (
                            <TableCell className="hidden min-[1400px]:table-cell w-[12%] max-w-0 truncate">
                              {sale.user?.name ? (
                                <span className="text-[13px] text-muted-foreground" title={sale.user.name}>
                                  {sale.user.name}
                                </span>
                              ) : (
                                <span className="text-[13px] text-muted-foreground/60">
                                  Sin asignar
                                </span>
                              )}
                            </TableCell>
                          )}
                          <TableCell className="hidden min-[1400px]:table-cell w-[10%] max-w-0 truncate">
                            {sale.originSite?.name ? (
                              <span className="text-[13px] text-foreground" title={sale.originSite.name}>
                                {sale.originSite.name}
                              </span>
                            ) : (
                              <span className="text-[13px] text-muted-foreground/60">
                                Sin sede
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="hidden min-[1400px]:table-cell">
                            {/* `flex`, not inline: an inline badge sits on the text baseline, above the row's center. */}
                            <PaymentStateBadge payments={sale.payments} financed={sale.financed} short className="flex" />
                          </TableCell>
                          <TableCell>
                            <StatusBadge domain="sale" status={sale.status} dot={false} />
                          </TableCell>
                          <TableCell numeric className="whitespace-nowrap">
                            <span className="text-sm font-semibold text-foreground tabular-nums">
                              {formatCurrency(sale.total)}
                            </span>
                            <PaymentStateBadge
                              payments={sale.payments}
                              financed={sale.financed}
                              className={cn(
                                "flex justify-end min-[1400px]:hidden",
                                !sale.financed && "text-muted-foreground",
                              )}
                            />
                          </TableCell>
                          <TableCell className="text-right">
                            <div
                              className="flex items-center justify-end gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleOpenReceipt(sale.id)}
                                className="p-1.5 h-9 w-9 rounded-md border border-transparent hover:border-border/70 hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                                title="Ver comprobante" aria-label={`Ver comprobante de venta ${sale.saleNumber}`}
                              >
                                <Receipt className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleDownloadReceipt(sale.id)}
                                className="p-1.5 h-9 w-9 rounded-md border border-transparent hover:border-border/70 hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                                title="Descargar comprobante" aria-label={`Descargar comprobante de venta ${sale.saleNumber}`}
                              >
                                <Download className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </tbody>
                </Table>
              </div>
            </div>
            )}

            {meta && (
              // `contents` keeps the pager a direct flex child (sticky bottom and
              // mt-auto still work) while the sizing hook measures it.
              <div ref={footerRef} className="contents">
                <Pagination
                  currentPage={page}
                  totalPages={meta.totalPages}
                  onPageChange={setPage}
                  totalItems={meta.total}
                  pageSize={pageSize}
                  itemLabel="venta"
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* Detail Modal */}
      <Modal
        isOpen={showDetailModal}
        onClose={() => setShowDetailModal(false)}
        title={`Detalles — Venta #${selectedSale?.saleNumber}`}
        size="lg"
      >
        {selectedSale && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {[
                {
                  label: "Cliente",
                  value: selectedSale.customer?.name || "Sin cliente",
                },
                {
                  label: "Vendedor",
                  value: selectedSale.user?.name || "Sin asignar",
                },
                {
                  label: "Sede",
                  value: selectedSale.originSite?.name || "Sin sede registrada",
                },
                {
                  label: "Fecha",
                  value: formatDateTime(selectedSale.createdAt),
                },
                {
                  label: "Estado",
                  value: <StatusBadge domain="sale" status={selectedSale.status} dot={false} />,
                  isNode: true,
                },
              ].map(({ label, value, isNode }) => (
                <div
                  key={label}
                  className="p-3 rounded-lg bg-muted/30 border border-border/60 min-w-0"
                >
                  <p className="text-[13px] font-medium text-muted-foreground mb-1">
                    {label}
                  </p>
                  {isNode ? (
                    value
                  ) : (
                    /* D7: the only numeric value here is the date, which reads
                       in proportional figures — no tabular-nums. */
                    <p className="text-sm font-semibold text-foreground truncate">
                      {value as string}
                    </p>
                  )}
                </div>
              ))}
              <div className="col-span-2 min-w-0 p-3 rounded-lg bg-muted/30 border border-border/60">
                <p className="text-[13px] font-medium text-muted-foreground mb-1">
                  Método de pago
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedSale.payments?.length ? (
                    selectedSale.payments.map((p, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-1 text-xs font-medium text-foreground"
                      >
                        <span className={getPaymentState([p]).className}>
                          {{
                            CASH: "Efectivo",
                            CARD: "Tarjeta",
                            TRANSFER: "Transferencia",
                          }[p.method] || p.method}
                          :
                        </span>
                        <span className="font-semibold tabular-nums">
                          {formatCurrency(p.amount)}
                        </span>
                      </span>
                    ))
                  ) : selectedSale.financed ? (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-2.5 py-1 text-xs font-medium text-info-text">
                      Financiado · el cobro va al préstamo asociado
                    </span>
                  ) : (
                    <span className="text-[13px] text-muted-foreground">Sin pago</span>
                  )}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <p className="text-sm font-semibold text-foreground">
                  Productos de la venta
                </p>
                <span className="text-[13px] text-muted-foreground tabular-nums">
                  {selectedSale.items.length}{" "}
                  {selectedSale.items.length === 1 ? "producto" : "productos"}
                </span>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/20 divide-y divide-border/50 max-h-56 overflow-y-auto scrollbar-app">
                {selectedSale.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between px-3.5 py-2.5"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">
                        {item.product?.name || "Producto eliminado"}
                      </p>
                      <p className="text-[13px] text-muted-foreground tabular-nums mt-0.5">
                        {formatCurrency(item.unitPrice)} × {item.quantity}
                      </p>
                    </div>
                    <span className="text-sm font-semibold text-foreground tabular-nums ml-4">
                      {formatCurrency(item.total)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-3.5 border-t border-border/60 space-y-1.5">
              {[
                {
                  label: "Subtotal",
                  value: formatCurrency(selectedSale.subtotal),
                },
                {
                  label: "Impuestos",
                  value: formatCurrency(selectedSale.taxAmount),
                },
                ...(selectedSale.discountAmount > 0
                  ? [
                      {
                        label: "Descuento",
                        value: `-${formatCurrency(selectedSale.discountAmount)}`,
                        accent: true,
                      },
                    ]
                  : []),
              ].map(({ label, value, accent }) => (
                <div key={label} className="flex justify-between text-[13px]">
                  <span className="text-muted-foreground">{label}</span>
                  <span
                    className={cn(
                      " font-medium tabular-nums",
                      accent
                        ? "text-success-text"
                        : "text-foreground",
                    )}
                  >
                    {value}
                  </span>
                </div>
              ))}
              <div className="flex justify-between items-center pt-2.5 border-t border-border/60">
                <span className="text-[13px] font-semibold text-foreground">Total</span>
                <span className="text-xl font-semibold text-foreground tabular-nums">
                  {formatCurrency(selectedSale.total)}
                </span>
              </div>
              {selectedSale.amountPaid != null && selectedSale.amountPaid > 0 && (
                <div className="flex justify-between text-[13px] pt-1">
                  <span className="text-muted-foreground">Recibido</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {formatCurrency(selectedSale.amountPaid)}
                  </span>
                </div>
              )}
              {selectedSale.change != null && selectedSale.change > 0 && (
                <div className="flex justify-between text-[13px]">
                  <span className="text-muted-foreground">Cambio</span>
                  <span className="font-semibold text-success-text tabular-nums">
                    {formatCurrency(selectedSale.change)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => handleOpenReceipt(selectedSale.id)}
              >
                <Receipt className="w-4 h-4" /> Ver comprobante
              </Button>
              <Button onClick={() => handleDownloadReceipt(selectedSale.id)}>
                <Download className="w-4 h-4" /> Descargar
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </DashboardLayout>
  );
}

function SalesPageFallback() {
  const { user } = useAuth();
  const columnCount = useSalesColumnCount(hasAnyRole(user?.role, ["ADMIN"]));
  return (
    <DashboardLayout>
      <CollectionViewSkeleton
        storageKey="sales"
        fallback={DEFAULT_VIEW}
        columns={columnCount}
        label="Cargando ventas..."
      />
    </DashboardLayout>
  );
}

export default function SalesPage() {
  return (
    <Suspense fallback={<SalesPageFallback />}>
      <SalesPageContent />
    </Suspense>
  );
}
