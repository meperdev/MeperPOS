"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Lock, Plus, Wallet } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/Button";
import { COLLECTION_GRID_CLASSES } from "@/components/ui/collectionGrid";
import { CardSkeleton } from "@/components/ui/CardSkeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  FilterBar,
  FilterClearButton,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { MetricCard } from "@/components/ui/MetricCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { RowActions } from "@/components/ui/RowActions";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import { useEffectiveViewMode } from "@/hooks/useEffectiveViewMode";
import { useAuth } from "@/contexts/AuthContext";
import { useEmployees } from "@/hooks/useEmployees";
import { useResponsivePageSize } from "@/hooks/useResponsivePageSize";
import {
  COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
  COLLECTION_CARD_MIN_WIDTH,
  COLLECTION_GRID_GAP,
  MAX_COLLECTION_PAGE_SIZE,
  remapPageForPageSize,
} from "@/lib/collection-grid";
import { cn } from "@/lib/utils";
import {
  usePayrollObligations,
  type PayrollInstallment,
  type PayrollObligation,
} from "@/hooks/usePayroll";
import {
  CashReturnDialog,
  CorrectionDialog,
  CreatePaymentDialog,
  InstallmentDialog,
  ReplacementPaymentDialog,
} from "./dialogs";
import { ObligationCard, buildObligationActions } from "./ObligationCard";
import { payrollDateShort, payrollMoney, sumServerAmounts } from "./format";

type PayrollFilter = "all" | "pending" | "completed" | "shifts";

function periodLabel(obligation: PayrollObligation): string {
  if (obligation.kind === "FIXED_PERIOD" && obligation.periodStart && obligation.periodEnd) {
    return `${payrollDateShort(obligation.periodStart)} – ${payrollDateShort(obligation.periodEnd)}`;
  }
  const shifts = obligation.shiftMemberships.length;
  return `${shifts} ${shifts === 1 ? "jornada" : "jornadas"}`;
}

const TABLE_PAGE_SIZE = 10;
/** The floor of a card page; the grid rounds it up to whole rows. */
const CARD_PAGE_SIZE = 9;

// The segmented filter is the one view control of the list: the three states a
// payment can be read in, plus the payments paid by shifts.
const FILTERS: ReadonlyArray<{ value: PayrollFilter; label: string }> = [
  { value: "all", label: "Todos" },
  { value: "pending", label: "Pendientes" },
  { value: "completed", label: "Completados" },
  { value: "shifts", label: "Por jornadas" },
];

// One discriminant for every dialog instead of one flag per dialog, so a dialog
// can never be open twice and closing is a single assignment.
type DialogState =
  | { kind: "create" }
  | { kind: "installment"; obligation: PayrollObligation }
  | { kind: "correction"; obligation: PayrollObligation }
  | {
      kind: "return";
      obligation: PayrollObligation;
      installment: PayrollInstallment;
    }
  | { kind: "replacement"; obligation: PayrollObligation };

export default function PayrollPage() {
  const { user } = useAuth();
  // S5: payroll belongs to owners and administrators only. The route map and the
  // sidebar hide it from every other role; the API enforces the same rule.
  const allowed = user?.role === "ADMIN";
  const obligations = usePayrollObligations(allowed);
  const employees = useEmployees(allowed);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PayrollFilter>("all");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [viewMode, setViewMode] = useEffectiveViewMode("payroll");
  const [page, setPage] = useState(1);
  const {
    pageSize: gridPageSize,
    containerRef: gridRef,
    footerRef,
  } = useResponsivePageSize({
    minCardWidth: COLLECTION_CARD_MIN_WIDTH,
    gap: COLLECTION_GRID_GAP,
    rowHeight: COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
    // Cards grow with their abonos and the list is cut here: measuring the first
    // card of each page would resize the page as it turns.
    measureRowHeight: false,
    min: CARD_PAGE_SIZE,
    max: MAX_COLLECTION_PAGE_SIZE,
    enabled: viewMode === "grid",
  });
  const pageSize = viewMode === "table" ? TABLE_PAGE_SIZE : gridPageSize;

  // Keep the first payment on screen when a resize changes the page size.
  const previousPageSize = useRef(pageSize);
  useEffect(() => {
    const previous = previousPageSize.current;
    if (previous === pageSize) return;
    previousPageSize.current = pageSize;
    const nextPage = remapPageForPageSize({ page, previousSize: previous, nextSize: pageSize });
    if (nextPage !== page) setPage(nextPage);
  }, [pageSize, page]);

  // A payment without its employee's name is not one to act on: the list waits
  // for the directory, and says so when it cannot be read.
  const namesFailed = employees.isError && !employees.data;

  const all = useMemo(() => obligations.data ?? [], [obligations.data]);
  // Names and shift ownership are read once per render of the data instead of
  // once per card and per keystroke.
  const employeeNames = useMemo(
    () =>
      new Map(
        (employees.data ?? []).map((employee) => [
          employee.id,
          employee.name,
        ]),
      ),
    [employees.data],
  );
  const activeEmployees = useMemo(
    () => (employees.data ?? []).filter((employee) => employee.active),
    [employees.data],
  );
  const usedShiftIds = useMemo(
    () =>
      new Set(
        all.flatMap((obligation) =>
          obligation.shiftMemberships.map((membership) => membership.shiftId),
        ),
      ),
    [all],
  );

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return all.filter((obligation) => {
      if (filter === "pending" && obligation.summary.status === "completed") {
        return false;
      }
      if (filter === "completed" && obligation.summary.status !== "completed") {
        return false;
      }
      if (filter === "shifts" && obligation.kind !== "SHIFT_GROUP") {
        return false;
      }
      if (!query) return true;
      return (employeeNames.get(obligation.employeeId) ?? "")
        .toLowerCase()
        .includes(query);
    });
  }, [all, employeeNames, filter, search]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return visible.slice(start, start + pageSize);
  }, [visible, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));

  const actionHandlers = {
    onRegisterInstallment: (target: PayrollObligation) =>
      setDialog({ kind: "installment", obligation: target }),
    onCorrectInstallment: (target: PayrollObligation) =>
      setDialog({ kind: "correction", obligation: target }),
    onRegisterCashReturn: (
      target: PayrollObligation,
      installment: PayrollInstallment,
    ) => setDialog({ kind: "return", obligation: target, installment }),
    onReplacePayment: (target: PayrollObligation) =>
      setDialog({ kind: "replacement", obligation: target }),
  };

  // The strip aggregates the server's per-obligation summary. It never re-prices
  // an obligation's installments, and it adds the decimal strings exactly.
  const pendingTotal = useMemo(
    () =>
      sumServerAmounts(
        all
          .filter((obligation) => obligation.summary.status !== "completed")
          .map((obligation) => obligation.summary.balance),
      ),
    [all],
  );
  const paidTotal = useMemo(
    () => sumServerAmounts(all.map((obligation) => obligation.summary.paid)),
    [all],
  );

  const loading = obligations.isLoading || employees.isLoading;
  const count =
    loading || namesFailed || (obligations.isError && !obligations.data)
      ? undefined
      : `${visible.length} ${visible.length === 1 ? "pago" : "pagos"}`;

  return (
    <DashboardLayout>
      {allowed ? (
        <div className="flex flex-1 flex-col gap-4 lg:gap-5">
          <PageHeader
            title="Nómina"
            subtitle="Pagos y abonos de empleados"
            count={count}
            actions={
              <Button
                type="button"
                className="w-full sm:w-auto"
                onClick={() => setDialog({ kind: "create" })}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Nuevo pago
              </Button>
            }
          />

          {!obligations.isLoading &&
            all.length > 0 && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <MetricCard
                  label="Saldo pendiente"
                  value={pendingTotal}
                  helper="En pagos abiertos"
                />
                <MetricCard
                  label="Total pagado"
                  value={paidTotal}
                  helper="Abonos registrados"
                />
                {/* A third column cuts the money at 1024px, and the page title
                    already counts the payments. */}
                <div className="hidden xl:grid">
                  <MetricCard
                    label="Pagos"
                    value={String(all.length)}
                    helper="Fijos y por jornadas"
                  />
                </div>
              </div>
            )}

          <FilterBar
            searchValue={search}
            onSearchChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            searchPlaceholder="Buscar por empleado…"
            filterControls={
              <>
                <FilterGroup label="Estado">
                  {FILTERS.map((option) => (
                    <FilterOptionButton
                      key={option.value}
                      active={filter === option.value}
                      onClick={() => {
                        setFilter(option.value);
                        setPage(1);
                      }}
                    >
                      {option.label}
                    </FilterOptionButton>
                  ))}
                </FilterGroup>
                <ViewModeToggle
                  value={viewMode}
                  onChange={(mode) => {
                    setViewMode(mode);
                    setPage(1);
                  }}
                />
              </>
            }
          />

          {loading ? (
            <CardSkeleton count={4} label="Cargando pagos de nómina…" />
          ) : obligations.isError && !obligations.data ? (
            <ErrorState
              message="No se pudieron cargar los pagos"
              retryLabel="Reintentar"
              onRetry={() => void obligations.refetch()}
            />
          ) : namesFailed ? (
            <ErrorState
              message="No se pudieron cargar los empleados"
              retryLabel="Reintentar"
              onRetry={() => void employees.refetch()}
            />
          ) : !all.length ? (
            <EmptyState
              icon={<Wallet className="h-5 w-5 text-muted-foreground" />}
              title="No hay pagos registrados"
              subtitle="Crea tu primer pago fijo o por jornadas"
            />
          ) : !visible.length ? (
            <div className="flex flex-col items-center gap-2">
              <EmptyState
                icon={<Wallet className="h-5 w-5 text-muted-foreground" />}
                title="Sin resultados"
                subtitle="Ajusta la búsqueda o el filtro de estado"
              />
              <FilterClearButton
                label="Limpiar filtros"
                onClick={() => {
                  setSearch("");
                  setFilter("all");
                  setPage(1);
                }}
              />
            </div>
          ) : (
            <>
              {viewMode === "table" ? (
                <>
                  <div className="hidden overflow-hidden rounded-xl border border-border/70 bg-card sm:block">
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableCell as="th">Empleado</TableCell>
                            <TableCell as="th" className="hidden xl:table-cell">
                              Tipo
                            </TableCell>
                            <TableCell as="th" className="hidden xl:table-cell">
                              Período
                            </TableCell>
                            <TableCell as="th" numeric>
                              Total
                            </TableCell>
                            <TableCell as="th" numeric>
                              Saldo
                            </TableCell>
                            <TableCell as="th">Estado</TableCell>
                            <TableCell as="th" className="text-right">
                              <span className="sr-only">Acciones</span>
                            </TableCell>
                          </TableRow>
                        </TableHeader>
                        <tbody>
                          {paged.map((obligation) => {
                            const name =
                              employeeNames.get(obligation.employeeId) ??
                              "Empleado sin nombre";
                            const balance = Number(obligation.summary.balance);
                            const kind =
                              obligation.kind === "FIXED_PERIOD"
                                ? "Pago fijo"
                                : "Por jornadas";
                            return (
                              <TableRow key={obligation.id}>
                                <TableCell className="break-words text-sm">
                                  <span className="block font-semibold text-foreground">
                                    {name}
                                  </span>
                                  {/* Below xl the kind and the period fold here,
                                      so the row fits without sideways scroll. */}
                                  <span className="block text-[13px] text-muted-foreground xl:hidden">
                                    <span className="block">{kind}</span>
                                    <span className="block">
                                      {periodLabel(obligation)}
                                    </span>
                                  </span>
                                </TableCell>
                                <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground xl:table-cell">
                                  {kind}
                                </TableCell>
                                <TableCell className="hidden text-sm text-muted-foreground xl:table-cell">
                                  {periodLabel(obligation)}
                                </TableCell>
                                <TableCell numeric className="whitespace-nowrap text-sm">
                                  {payrollMoney(obligation.summary.total)}
                                </TableCell>
                                <TableCell
                                  numeric
                                  className={cn(
                                    "whitespace-nowrap text-sm",
                                    balance > 0
                                      ? "text-foreground"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {payrollMoney(obligation.summary.balance)}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center">
                                    <StatusBadge
                                      domain="payroll"
                                      status={obligation.summary.status.toUpperCase()}
                                    />
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">
                                  <RowActions
                                    label={`Acciones de ${name}`}
                                    items={buildObligationActions(
                                      obligation,
                                      actionHandlers,
                                    )}
                                  />
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </tbody>
                      </Table>
                    </div>
                  </div>
                  <ul className="grid grid-cols-1 gap-3 sm:hidden">
                    {paged.map((obligation) => (
                      <li key={obligation.id} className="min-w-0">
                        <ObligationCard
                          obligation={obligation}
                          employeeName={
                            employeeNames.get(obligation.employeeId) ??
                            "Empleado sin nombre"
                          }
                          {...actionHandlers}
                        />
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <ul ref={gridRef} className={COLLECTION_GRID_CLASSES}>
                  {paged.map((obligation) => (
                    <li key={obligation.id} className="min-w-0">
                      <ObligationCard
                        obligation={obligation}
                        employeeName={
                          employeeNames.get(obligation.employeeId) ??
                          "Empleado sin nombre"
                        }
                        {...actionHandlers}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {/* `contents` keeps the pager a direct flex child while the
                  sizing hook measures it. */}
              <div ref={footerRef} className="contents">
                <Pagination
                  className="mt-auto"
                  currentPage={page}
                  totalPages={totalPages}
                  onPageChange={setPage}
                  totalItems={visible.length}
                  pageSize={pageSize}
                  itemLabel="pago"
                />
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4 lg:space-y-5">
          <PageHeader title="Nómina" subtitle="Pagos y abonos de empleados" />
          <EmptyState
            icon={<Lock className="h-5 w-5 text-muted-foreground" />}
            title="No tienes acceso a la nómina"
            subtitle="Esta sección es solo para propietarios y administradores."
          />
        </div>
      )}

      {allowed && dialog?.kind === "create" && (
        <CreatePaymentDialog
          employees={activeEmployees}
          usedShiftIds={usedShiftIds}
          onClose={() => setDialog(null)}
        />
      )}
      {allowed && dialog?.kind === "installment" && (
        <InstallmentDialog
          obligation={dialog.obligation}
          onClose={() => setDialog(null)}
        />
      )}
      {allowed && dialog?.kind === "correction" && (
        <CorrectionDialog
          obligation={dialog.obligation}
          onClose={() => setDialog(null)}
        />
      )}
      {allowed && dialog?.kind === "return" && (
        <CashReturnDialog
          obligation={dialog.obligation}
          installment={dialog.installment}
          onClose={() => setDialog(null)}
        />
      )}
      {allowed && dialog?.kind === "replacement" && (
        <ReplacementPaymentDialog
          obligation={dialog.obligation}
          onClose={() => setDialog(null)}
        />
      )}
    </DashboardLayout>
  );
}
