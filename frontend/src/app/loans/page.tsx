"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, HandCoins } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  useCollectLoan,
  useCompletePosLoan,
  useLoan,
  useLoanHistoryNewestFirst,
  useLoans,
} from "@/hooks/useLoans";
import { Badge } from "@/components/ui/Badge";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { Button } from "@/components/ui/Button";
import { COLLECTION_GRID_CLASSES } from "@/components/ui/collectionGrid";
import { Card } from "@/components/ui/Card";
import { CurrencyInput } from "@/components/ui/CurrencyInput";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  FilterBar,
  FilterClearButton,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { CardSkeleton } from "@/components/ui/CardSkeleton";
import { LoadingState } from "@/components/ui/LoadingState";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { Select } from "@/components/ui/Select";
import { SettledStamp } from "@/components/ui/SettledStamp";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import { useEffectiveViewMode } from "@/hooks/useEffectiveViewMode";
import { useResponsivePageSize } from "@/hooks/useResponsivePageSize";
import {
  COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
  COLLECTION_CARD_MIN_WIDTH,
  COLLECTION_GRID_GAP,
  MAX_COLLECTION_PAGE_SIZE,
  MIN_VISIBLE_ROWS,
  remapPageForPageSize,
} from "@/lib/collection-grid";
import { useToast } from "@/contexts/ToastContext";
import { TIMEZONE } from "@/lib/constants";
import { getApiErrorMessage } from "@/lib/api";
import { activationProps } from "@/lib/activation";
import {
  cn,
  formatCalendarDay,
  formatCalendarDayShort,
  formatCurrency,
  formatDateTime,
  toFiniteNumber,
} from "@/lib/utils";
import type {
  CollectLoanInput,
  Loan,
  MonetaryLoanType,
  MoneyLoanEventType,
  MoneyLoanStatus,
} from "@/types";

const TYPE_LABELS: Record<MonetaryLoanType, string> = {
  MONEY: "Efectivo",
  SERVICE: "Servicio",
};

const EVENT_LABELS: Record<MoneyLoanEventType, string> = {
  CREATED: "Creado",
  COLLECTED: "Abono",
  REVERSED: "Reversión",
  CLOSED: "Cerrado",
  CANCELLED: "Cancelado",
};

const METHOD_OPTIONS = [
  { value: "CASH", label: "Efectivo" },
  { value: "CARD", label: "Tarjeta" },
  { value: "TRANSFER", label: "Transferencia" },
];

/** The server owns these strings; the client only formats them for display. */
function money(value: string): string {
  return formatCurrency(Number(value));
}

function counterpartyName(loan: Loan): string {
  return (
    loan.customer?.name ??
    loan.supplier?.name ??
    loan.employee?.name ??
    "Sin contraparte"
  );
}

/** Only an open loan can still be collected; anything else is settled. */
function owesBalance(loan: Loan): boolean {
  return loan.status === "OPEN" && toFiniteNumber(loan.balance) > 0;
}

/**
 * A loan the projection marks as POS financing can only be completed while it is
 * still open and once its balance is fully paid. An ordinary loan carries no
 * `posFinancing`, and a closed one has nothing left to complete.
 */
function canCompletePosLoan(loan: Loan): boolean {
  return (
    loan.status === "OPEN" &&
    Boolean(loan.posFinancing) &&
    toFiniteNumber(loan.balance) === 0
  );
}

/** Table view: a dense list keeps the page it always had. */
const TABLE_PAGE_SIZE = 10;

/** One labelled fact inside the detail modal. */
function DetailField({
  label,
  value,
  testId,
  className,
}: {
  label: string;
  value: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-lg bg-muted/40 p-3", className)}>
      <dt className="text-[13px] font-medium text-muted-foreground">
        {label}
      </dt>
      <dd
        data-testid={testId}
        className="mt-1 break-words text-sm font-semibold text-foreground"
      >
        {value}
      </dd>
    </div>
  );
}

/**
 * How much of the loan is already covered, for the card's progress bar. Display
 * only: the server owns `amount`, `collected` and `balance`, so the percentage
 * never travels and never feeds a stored figure.
 */
function collectedPercentage(loan: Loan): number {
  const amount = toFiniteNumber(loan.amount);
  const collected = toFiniteNumber(loan.collected);
  if (amount <= 0) return 0;
  return Math.min(Math.max(Math.round((collected / amount) * 100), 0), 100);
}

/** The shop's calendar day, independent of the machine and the browser's zone. */
const BUSINESS_DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The shop's calendar day, `YYYY-MM-DD` in `America/Bogota`. Cash closes on the
 * business day, not on the UTC one: at 21:00 local UTC is already tomorrow.
 */
function businessDay(now: Date): string {
  const parts = BUSINESS_DAY_FORMAT.formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/**
 * A loan is overdue once its due day is behind the current one while it is still
 * open — the day boundary the alert feed uses (`status: OPEN` plus a due day
 * behind today), read on the shop's calendar instead of the UTC instant, so a
 * loan due today is not "Vencido" five hours early every evening.
 * `dueAt` is a calendar day (`@db.Date`), so only its first ten characters
 * matter; `formatCalendarDay` renders that same day.
 */
function isLoanOverdue(loan: Loan, now: Date = new Date()): boolean {
  if (loan.status !== "OPEN" || !loan.dueAt) return false;
  return loan.dueAt.slice(0, 10) < businessDay(now);
}

/**
 * One loan as a scannable card: the counterparty and its status up top, the
 * balance it is about, how much is paid so far, and the dates and motive that
 * make the loan legible without opening it.
 */
function LoanCard({ loan, onOpen }: { loan: Loan; onOpen: () => void }) {
  const percentage = collectedPercentage(loan);
  const owes = owesBalance(loan);
  // A loan is settled only when it is closed, or still open with nothing left
  // to collect: the bar has nothing to say and becomes the settled strip.
  // Cancelled is deliberately excluded — cancelling writes the debt off, so a
  // zero balance there is not money that came back in, and the card keeps its
  // bar.
  const settled =
    loan.status === "CLOSED" || (loan.status === "OPEN" && !owes);
  const overdue = isLoanOverdue(loan);
  // Half-width footer cells read the compact day; the prose wording the long
  // formatter owns stays reachable in each cell's `title`.
  const issuedDay = formatCalendarDayShort(loan.issuedAt);
  const issuedDayLong = formatCalendarDay(loan.issuedAt);
  const dueDay = loan.dueAt ? formatCalendarDayShort(loan.dueAt) : null;
  const dueDayLong = loan.dueAt ? formatCalendarDay(loan.dueAt) : null;

  return (
    <Card
      {...activationProps(onOpen, `Ver préstamo de ${counterpartyName(loan)}`)}
      className="flex h-full flex-col gap-3 p-4 active:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-foreground leading-tight">
            {counterpartyName(loan)}
          </p>
          <p className="mt-0.5 text-[13px] font-medium text-muted-foreground">
            {TYPE_LABELS[loan.type]}
          </p>
        </div>
        <StatusBadge domain="loan" status={loan.status} />
      </div>

      {/* A settled loan carries its stamp beside the balance, in the height the
          balance and the bar take on the other cards. */}
      <div
        className={cn(
          "flex gap-3",
          settled ? "flex-wrap items-center justify-between" : "flex-col",
        )}
      >
      <div className={cn(settled && "flex-1 basis-28")}>
        <p className="text-xs text-muted-foreground">Saldo</p>
        <p
          className={cn(
            "text-xl font-semibold tabular-nums",
            // Every open loan owes: only a late one deserves the warning.
            overdue
              ? "text-warning-text"
              : owes
                ? "text-foreground"
                : "text-muted-foreground",
          )}
        >
          {money(loan.balance)}
        </p>
      </div>

      {/* Paid so far against the agreed amount. A settled loan replaces the bar
          with the shared settled strip at the same height. */}
      {settled ? (
        <SettledStamp testId="loan-settled-line" label="Saldado" className="-mr-1" />
      ) : (
        <div className="flex h-7 items-center gap-2">
          <div
            role="progressbar"
            aria-label="Abonado"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percentage}
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <div
              data-testid="loan-progress-fill"
              className="h-full rounded-full bg-primary"
              style={{ width: `${percentage}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {percentage}%
          </span>
        </div>
      )}
      </div>

      {/* Wraps instead of cutting a long amount. */}
      <dl className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        {[
          ["Abonado", loan.collected],
          ["Monto", loan.amount],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-semibold text-foreground tabular-nums">
              {money(value)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-auto border-t border-border/60 pt-3">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Inicio</dt>
            <dd
              className="mt-0.5 truncate text-xs font-medium text-foreground"
              title={issuedDayLong}
            >
              {issuedDay}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="flex items-center gap-1 text-xs text-muted-foreground">
              Vence
              {overdue && (
                <span className="font-semibold text-danger-text">Vencido</span>
              )}
            </dt>
            <dd
              className={cn(
                "mt-0.5 truncate text-xs font-medium",
                overdue ? "text-danger-text" : "text-foreground",
              )}
              title={dueDayLong ?? undefined}
            >
              {dueDay ?? "—"}
            </dd>
          </div>
        </dl>
        {loan.reason && (
          <p
            className="mt-1.5 min-w-0 truncate text-xs text-muted-foreground"
            title={loan.reason}
          >
            Motivo · {loan.reason}
          </p>
        )}
      </div>
    </Card>
  );
}

export default function LoansPage() {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useEffectiveViewMode("loans");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | MonetaryLoanType>("");
  const [statusFilter, setStatusFilter] = useState<"" | MoneyLoanStatus>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [method, setMethod] = useState<CollectLoanInput["method"]>("CASH");
  // An attempt is pinned to the exact payload it was minted for: a retry of an
  // uncertain failure reuses its key, while a corrected amount, method or loan
  // mints a new one.
  const collectAttemptRef = useRef<{ key: string; signature: string } | null>(
    null,
  );
  const completeAttemptRef = useRef<{ key: string; signature: string } | null>(
    null,
  );

  // Card view fills the viewport: the grid reports how many cards fit, and the
  // table keeps the fixed page it always had.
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
    min: TABLE_PAGE_SIZE,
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

  const loansQuery = useLoans(
    typeFilter
      ? { page, limit: pageSize, type: typeFilter }
      : { page, limit: pageSize },
  );
  const loanQuery = useLoan(selectedId ?? "");
  const historyQuery = useLoanHistoryNewestFirst(selectedId ?? "");
  const collectLoan = useCollectLoan();
  const completePosLoan = useCompletePosLoan();

  const rawLoans = useMemo(() => loansQuery.data?.data ?? [], [loansQuery.data]);
  const loans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rawLoans.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!q) return true;
      const party = counterpartyName(item).toLowerCase();
      const reason = (item.reason ?? "").toLowerCase();
      return party.includes(q) || reason.includes(q);
    });
  }, [rawLoans, search, statusFilter]);
  const loan = loanQuery.data ?? null;
  const history = historyQuery.data ?? [];
  // The server filters by type only; status and search see the loaded page.
  const pageOnlyFilter = Boolean(search.trim() || statusFilter);
  const noneRegistered = rawLoans.length === 0 && !typeFilter;
  const total = loansQuery.data?.total;

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("");
    if (typeFilter) {
      setPage(1);
      setTypeFilter("");
    }
  };

  const handleCollect = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedId || !amount || amount <= 0) {
      toast.error("Ingresa un monto válido");
      return;
    }
    const signature = `${selectedId}|${amount}|${method}`;
    const attempt =
      collectAttemptRef.current?.signature === signature
        ? collectAttemptRef.current
        : { key: crypto.randomUUID(), signature };
    collectAttemptRef.current = attempt;
    try {
      await collectLoan.mutateAsync({
        id: selectedId,
        amount,
        method,
        requestKey: attempt.key,
      });
      if (collectAttemptRef.current === attempt) collectAttemptRef.current = null;
      setAmount(undefined);
      toast.success("Abono registrado");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo registrar el abono"));
    }
  };

  const handleComplete = async () => {
    if (!selectedId || !loan || !canCompletePosLoan(loan)) return;
    const signature = selectedId;
    const attempt =
      completeAttemptRef.current?.signature === signature
        ? completeAttemptRef.current
        : { key: crypto.randomUUID(), signature };
    completeAttemptRef.current = attempt;
    try {
      // The frozen quote already lives on the server: only the idempotency key
      // travels, never items, totals or a sale id.
      await completePosLoan.mutateAsync({
        id: selectedId,
        requestKey: attempt.key,
      });
      if (completeAttemptRef.current === attempt) completeAttemptRef.current = null;
      toast.success("Venta financiada completada");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo completar la venta"));
    }
  };

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        <PageHeader
          title="Préstamos"
          subtitle="Obligaciones activas y ventas financiadas desde caja"
          count={
            total !== undefined
              ? `${total} ${total === 1 ? "registro" : "registros"}`
              : undefined
          }
        />

        <FilterBar
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Buscar por contraparte o motivo…"
          filterControls={
            <>
              <Select
                value={statusFilter}
                onChange={(val) => setStatusFilter(val as "" | MoneyLoanStatus)}
                placeholder="Todos los estados"
                className="w-full sm:w-44 shrink-0"
                options={[
                  { value: "", label: "Todos los estados" },
                  { value: "OPEN", label: "Abierto" },
                  { value: "CLOSED", label: "Cerrado" },
                  { value: "CANCELLED", label: "Cancelado" },
                ]}
              />
              <FilterGroup label="Tipo">
                {(
                  [
                    { value: "", label: "Todos" },
                    { value: "MONEY", label: "En efectivo" },
                    { value: "SERVICE", label: "Servicios" },
                  ] as const
                ).map((opt) => (
                  <FilterOptionButton
                    key={opt.value}
                    active={typeFilter === opt.value}
                    onClick={() => {
                      setPage(1);
                      setTypeFilter(opt.value);
                    }}
                  >
                    {opt.label}
                  </FilterOptionButton>
                ))}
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

        <div className="flex flex-1 flex-col gap-4">
          {pageOnlyFilter && (
            <p role="status" className="text-[13px] text-muted-foreground">
              El estado y la búsqueda solo revisan los préstamos de esta página.
            </p>
          )}
          {loansQuery.isLoading ? (
            <CardSkeleton count={6} label="Cargando préstamos…" />
          ) : loansQuery.isError ? (
            <ErrorState
              message={getApiErrorMessage(
                loansQuery.error,
                "No se pudieron cargar los préstamos",
              )}
              retryLabel="Reintentar"
              onRetry={() => void loansQuery.refetch()}
            />
          ) : loans.length === 0 && !noneRegistered ? (
            <div className="flex flex-col items-center gap-2">
              <EmptyState
                icon={<HandCoins className="h-5 w-5 text-muted-foreground" />}
                title={
                  rawLoans.length === 0
                    ? "Sin préstamos de este tipo"
                    : "Sin coincidencias en esta página"
                }
              />
              <FilterClearButton label="Limpiar filtros" onClick={clearFilters} />
            </div>
          ) : loans.length === 0 ? (
            <EmptyState
              icon={<HandCoins className="h-5 w-5 text-muted-foreground" />}
              title="Sin préstamos registrados"
              subtitle="Las obligaciones y las ventas financiadas aparecerán aquí."
            />
          ) : viewMode === "table" ? (
            <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs">
              <div ref={tableRef} className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableCell as="th">Contraparte</TableCell>
                      <TableCell as="th">Estado</TableCell>
                      <TableCell as="th" numeric>
                        Monto
                      </TableCell>
                      <TableCell as="th" numeric>
                        Abonado
                      </TableCell>
                      <TableCell as="th" numeric>
                        Saldo
                      </TableCell>
                    </TableRow>
                  </TableHeader>
                  <tbody>
                    {loans.map((row) => (
                      <TableRow
                        key={row.id}
                        data-testid="loan-row"
                        {...activationProps(() => {
                          setSelectedId(row.id);
                          setAmount(undefined);
                        }, `Ver préstamo de ${counterpartyName(row)}`)}
                        className="cursor-pointer active:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/40"
                      >
                        <TableCell>
                          <span className="block break-words text-sm font-medium text-foreground">
                            {counterpartyName(row)}
                          </span>
                          <span className="block text-[13px] text-muted-foreground">
                            {TYPE_LABELS[row.type]}
                          </span>
                        </TableCell>
                        <TableCell>
                          <StatusBadge domain="loan" status={row.status} />
                        </TableCell>
                        <TableCell numeric className="whitespace-nowrap text-sm text-foreground">
                          {money(row.amount)}
                        </TableCell>
                        <TableCell numeric className="whitespace-nowrap text-sm text-muted-foreground">
                          {money(row.collected)}
                        </TableCell>
                        <TableCell numeric className="whitespace-nowrap text-sm font-semibold">
                          <span
                            className={
                              isLoanOverdue(row)
                                ? "text-warning-text"
                                : "text-foreground"
                            }
                          >
                            {money(row.balance)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </tbody>
                </Table>
              </div>
            </div>
          ) : (
            <ul
              data-testid="loan-cards"
              ref={gridRef}
              className={cn(COLLECTION_GRID_CLASSES, "flex-1 content-start")}
            >
              {loans.map((row) => (
                <li key={row.id} data-testid="loan-card" className="min-w-0">
                  <LoanCard
                    loan={row}
                    onOpen={() => {
                      setSelectedId(row.id);
                      setAmount(undefined);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}

          <div ref={footerRef} className="contents">
            <Pagination
              currentPage={loansQuery.data?.page ?? page}
              totalPages={loansQuery.data?.totalPages ?? 0}
              totalItems={loansQuery.data?.total}
              pageSize={pageSize}
              itemLabel="préstamo"
              onPageChange={setPage}
            />
          </div>
        </div>
      </div>

      <Modal
        isOpen={selectedId !== null}
        onClose={() => {
          setSelectedId(null);
          setAmount(undefined);
        }}
        title="Detalle del préstamo"
        size="lg"
        footer={
          loan && loan.status === "OPEN" ? (
            <form onSubmit={handleCollect} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-foreground">
                  Nuevo abono
                </span>
                {toFiniteNumber(loan.balance) > 0 && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAmount(toFiniteNumber(loan.balance))}
                  >
                    Pagar saldo restante
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <CurrencyInput
                  label="Monto del abono"
                  value={amount}
                  onChange={setAmount}
                />
                <Select
                  label="Método"
                  options={METHOD_OPTIONS}
                  value={method}
                  onChange={(value) =>
                    setMethod(value as CollectLoanInput["method"])
                  }
                />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {canCompletePosLoan(loan) && (
                  <Button
                    type="button"
                    variant="success"
                    loading={completePosLoan.isPending}
                    onClick={() => void handleComplete()}
                  >
                    Completar venta financiada
                  </Button>
                )}
                <Button
                  type="submit"
                  loading={collectLoan.isPending}
                  disabled={toFiniteNumber(loan.balance) <= 0}
                >
                  Registrar abono
                </Button>
              </div>
            </form>
          ) : undefined
        }
      >
        {loanQuery.isLoading ? (
          <LoadingState
            icon={<HandCoins className="h-4 w-4 text-muted-foreground" />}
            message="Cargando detalle…"
          />
        ) : loanQuery.isError || !loan ? (
          <ErrorState
            message={getApiErrorMessage(
              loanQuery.error,
              "No se pudo cargar el préstamo",
            )}
            retryLabel="Reintentar"
            onRetry={() => void loanQuery.refetch()}
          />
        ) : (
          <div data-testid="loan-detail" className="space-y-4">
            {/* Server-owned money triple. */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  ["Monto", loan.amount, false],
                  ["Abonado", loan.collected, false],
                  ["Saldo", loan.balance, true],
                ] as const
              ).map(([label, value, isBalance]) => {
                const late = isBalance && isLoanOverdue(loan);
                return (
                  <div
                    key={label}
                    className={cn(
                      "rounded-lg p-3.5",
                      isBalance ? "bg-muted/60" : "bg-muted/40",
                    )}
                  >
                    <p className="text-[13px] font-medium text-muted-foreground">
                      {label}
                    </p>
                    <p
                      className={cn(
                        "mt-1 text-base sm:text-lg font-semibold tabular-nums",
                        late ? "text-warning-text" : "text-foreground",
                      )}
                    >
                      {money(value)}
                    </p>
                  </div>
                );
              })}
            </div>

            {/* Everything the projection knows about the loan itself. */}
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">
                Datos del préstamo
              </h3>
              <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <DetailField
                  label="Tipo"
                  value={TYPE_LABELS[loan.type]}
                  testId="loan-type"
                />
                <DetailField
                  label="Estado"
                  value={
                    <StatusBadge domain="loan" status={loan.status} dot={false} />
                  }
                />
                <DetailField
                  label="Contraparte"
                  value={counterpartyName(loan)}
                  testId="loan-counterparty"
                />
                <DetailField
                  label="Creado por"
                  value={loan.createdBy.name}
                  testId="loan-created-by"
                />
                <DetailField
                  label="Fecha de creación"
                  value={formatDateTime(loan.createdAt)}
                  testId="loan-created-at"
                />
                {loan.dueAt && (
                  <DetailField
                    label="Vencimiento"
                    value={formatCalendarDay(loan.dueAt)}
                    testId="loan-due-at"
                  />
                )}
                <DetailField
                  label="Motivo"
                  value={loan.reason}
                  testId="loan-reason"
                  className="sm:col-span-2"
                />
              </dl>
            </section>

            {/* The additive POS financing reference, when the loan has one. */}
            {loan.posFinancing && (
              <section
                data-testid="pos-financing"
                className={cn(
                  "rounded-lg border p-3.5",
                  loan.posFinancing.finalSaleId
                    ? "border-success/30 bg-success/10"
                    : "border-warning/30 bg-warning/10",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        Venta financiada asociada
                      </h3>
                      <Badge
                        variant={loan.posFinancing.finalSaleId ? "success" : "warning"}
                        dot
                      >
                        {loan.posFinancing.finalSaleId
                          ? "Venta completada"
                          : "Pendiente de vincular"}
                      </Badge>
                    </div>
                    {loan.posFinancing.finalSaleId ? (
                      <p className="mt-1.5 text-sm text-muted-foreground">
                        Venta vinculada:{" "}
                        <span
                          data-testid="pos-financing-sale"
                          className="inline-flex items-center rounded-md border border-border/70 bg-card px-2 py-0.5 text-xs font-semibold text-foreground tabular-nums"
                        >
                          {loan.posFinancing.finalSaleNumber != null
                            ? `#${loan.posFinancing.finalSaleNumber}`
                            : "Venta vinculada"}
                        </span>
                      </p>
                    ) : (
                      <p
                        data-testid="pos-financing-pending"
                        className="mt-1 text-[13px] text-muted-foreground"
                      >
                        La venta aún no ha sido vinculada.
                      </p>
                    )}
                  </div>
                  {loan.posFinancing.finalSaleId && (
                    <Link
                      href={`/sales/${loan.posFinancing.finalSaleId}`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:border-border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                    >
                      Ver venta
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  )}
                </div>
              </section>
            )}

            {/* Each event carries its own date and author. */}
            <section>
              <h3 className="text-sm font-semibold text-foreground">
                Historial
              </h3>
              {historyQuery.isLoading ? (
                <p
                  data-testid="loan-history-loading"
                  className="mt-2 text-[13px] text-muted-foreground"
                >
                  Cargando historial…
                </p>
              ) : historyQuery.isError && !historyQuery.data ? (
                <div
                  data-testid="loan-history-error"
                  className="mt-2 flex items-center gap-2 text-[13px] text-muted-foreground"
                >
                  <span>No se pudo cargar el historial.</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void historyQuery.refetch()}
                  >
                    Reintentar
                  </Button>
                </div>
              ) : (
                <ul className="mt-2 rounded-lg bg-muted/40 divide-y divide-border/50 max-h-[min(22rem,42vh)] overflow-y-auto scrollbar-app">
                  {history.map((event) => (
                    <li
                      key={event.id}
                      data-testid="loan-history-row"
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-semibold text-foreground">
                            {EVENT_LABELS[event.type]}
                          </p>
                          {event.method && (
                            <span className="rounded-md border border-border/60 bg-card px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                              {METHOD_OPTIONS.find((m) => m.value === event.method)
                                ?.label ?? event.method}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[13px] text-muted-foreground">
                          <span>{formatDateTime(event.createdAt)}</span>
                          <span className="mx-1.5">·</span>
                          <span>{event.createdBy.name}</span>
                        </p>
                      </div>
                      <span className="shrink-0 font-semibold text-foreground tabular-nums">
                        {event.amount ? money(event.amount) : event.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {historyQuery.hasNextPage && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                  {historyQuery.isFetchNextPageError && (
                    <p role="alert" className="text-[13px] text-danger-text">
                      No se pudieron cargar los anteriores.
                    </p>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={historyQuery.isFetchingNextPage}
                    onClick={() => void historyQuery.fetchNextPage()}
                  >
                    Ver anteriores
                  </Button>
                </div>
              )}
            </section>
          </div>
        )}
      </Modal>
    </DashboardLayout>
  );
}
