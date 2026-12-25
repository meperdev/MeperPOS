"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, UserCheck, UserPlus, UserX, Users } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { COLLECTION_GRID_CLASSES } from "@/components/ui/collectionGrid";
import { Card } from "@/components/ui/Card";
import { CardSkeleton } from "@/components/ui/CardSkeleton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  FilterBar,
  FilterClearButton,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { RowActions, type RowActionItem } from "@/components/ui/RowActions";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import { useEffectiveViewMode } from "@/hooks/useEffectiveViewMode";
import { useResponsivePageSize } from "@/hooks/useResponsivePageSize";
import {
  COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
  COLLECTION_CARD_MIN_WIDTH,
  COLLECTION_GRID_GAP,
  MAX_COLLECTION_PAGE_SIZE,
  remapPageForPageSize,
} from "@/lib/collection-grid";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/contexts/ToastContext";
import { getApiErrorMessage } from "@/lib/api";
import { cn, formatCalendarDayShort, formatCurrency, toFiniteNumber } from "@/lib/utils";
import {
  useEmployees,
  useSetEmployeeActive,
  type Employee,
  type EmployeeModality,
} from "@/hooks/useEmployees";
import { EmployeeFormDialog } from "./EmployeeFormDialog";
import { ShiftDialog } from "./ShiftDialog";

const MODALITY_LABELS: Record<EmployeeModality, string> = {
  FIXED: "Salario fijo",
  BY_DAY: "Por día",
  OTHER: "Otro acuerdo",
};

const STATUS_FILTERS = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Activos" },
  { value: "inactive", label: "Inactivos" },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]["value"];

function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function Meta({
  label,
  children,
  className,
  mono = false,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[13px] font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "wrap-break-word text-[13px] text-foreground",
          mono && "tabular-nums",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function cardActions(
  employee: Employee,
  pending: boolean,
  onToggle: () => void,
): RowActionItem[] {
  return [
    {
      label: employee.active ? "Desactivar" : "Activar",
      icon: employee.active ? (
        <UserX className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
      ),
      onSelect: onToggle,
      disabled: pending,
    },
  ];
}

function EmployeeCard({
  employee,
  pending,
  onEdit,
  onShifts,
  onToggle,
}: {
  employee: Employee;
  pending: boolean;
  onEdit: () => void;
  onShifts: () => void;
  onToggle: () => void;
}) {
  return (
    <Card className="relative flex cursor-pointer flex-col hover:border-border hover:bg-muted/20 active:bg-muted/40">
      {/* The card's edit target: a real button stretched over the card; controls below sit above it. */}
      <button
        type="button"
        aria-label={`Editar ${employee.name}`}
        onClick={onEdit}
        className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
      />
      <div className="flex items-start gap-3 p-4 pb-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/60 text-xs font-semibold text-foreground">
          {initials(employee.name)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="min-w-0 wrap-break-word text-sm font-semibold text-foreground">
              {employee.name}
            </h2>
            {!employee.active && (
              <Badge variant="default" dot>
                Inactivo
              </Badge>
            )}
          </div>
          {employee.jobTitle && (
            <p className="wrap-break-word text-[13px] text-muted-foreground">
              {employee.jobTitle}
            </p>
          )}
        </div>
      </div>

      <dl className="grid flex-1 grid-cols-2 content-start gap-x-3 gap-y-2 px-4 pb-4">
        {employee.identification && (
          <Meta label="Identificación" mono>
            {employee.identification}
          </Meta>
        )}
        {employee.startDate && (
          <Meta label="Ingreso">{formatCalendarDayShort(employee.startDate)}</Meta>
        )}
        {employee.remunerationModality && (
          <Meta label="Modalidad">
            {MODALITY_LABELS[employee.remunerationModality]}
          </Meta>
        )}
        {employee.referenceAmount !== null && (
          <Meta label="Valor base" mono>
            {formatCurrency(toFiniteNumber(employee.referenceAmount))}
          </Meta>
        )}
        {(employee.phone || employee.email) && (
          <Meta label="Contacto" className="col-span-2">
            {employee.phone && (
              <span className="block whitespace-nowrap tabular-nums">{employee.phone}</span>
            )}
            {employee.email && (
              <span className="block wrap-anywhere">{employee.email}</span>
            )}
          </Meta>
        )}
      </dl>

      <div className="relative z-10 mt-auto flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2.5">
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Jornadas ${employee.name}`}
          onClick={(event) => {
            event.stopPropagation();
            onShifts();
          }}
        >
          <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
          Jornadas
        </Button>
        <RowActions
          label={`Acciones de ${employee.name}`}
          items={cardActions(employee, pending, onToggle)}
        />
      </div>
    </Card>
  );
}

export default function EmployeesPage() {
  const { user } = useAuth();
  const allowed = user?.role === "ADMIN";
  const employees = useEmployees(allowed);
  const setActive = useSetEmployeeActive();
  const toast = useToast();

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [dialog, setDialog] = useState<
    { mode: "create" } | { mode: "edit"; employee: Employee } | null
  >(null);
  const [shiftFor, setShiftFor] = useState<Employee | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Employee | null>(null);
  const [changingId, setChangingId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useEffectiveViewMode("employees");
  const [page, setPage] = useState(1);
  // Card view asks for whole rows; the table keeps its fixed page.
  const {
    pageSize: gridPageSize,
    containerRef: gridRef,
    footerRef,
  } = useResponsivePageSize({
    minCardWidth: COLLECTION_CARD_MIN_WIDTH,
    gap: COLLECTION_GRID_GAP,
    rowHeight: COLLECTION_CARD_FALLBACK_ROW_HEIGHT,
    min: 9,
    max: MAX_COLLECTION_PAGE_SIZE,
    enabled: viewMode === "grid",
  });
  const pageSize = viewMode === "table" ? 10 : gridPageSize;

  // A resize changes the page size: stay on the employee already on screen.
  const previousPageSize = useRef(pageSize);
  useEffect(() => {
    const previous = previousPageSize.current;
    if (previous === pageSize) return;
    previousPageSize.current = pageSize;
    const nextPage = remapPageForPageSize({ page, previousSize: previous, nextSize: pageSize });
    if (nextPage !== page) setPage(nextPage);
  }, [pageSize, page]);

  const filtered = useMemo(() => {
    const list = employees.data ?? [];
    const needle = query.trim().toLowerCase();
    return list.filter((employee) => {
      const matchesStatus =
        status === "all" || (status === "active" ? employee.active : !employee.active);
      if (!matchesStatus) return false;
      if (!needle) return true;
      const haystack = [
        employee.name,
        employee.jobTitle,
        employee.identification,
        employee.email,
        employee.phone,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [employees.data, query, status]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));

  async function setEmployeeActive(employee: Employee, active: boolean) {
    if (changingId) return;
    setChangingId(employee.id);
    try {
      await setActive.mutateAsync({ id: employee.id, active });
      toast.success(
        active ? `${employee.name} quedó activo` : `${employee.name} quedó inactivo`,
      );
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo cambiar el estado"));
    } finally {
      setChangingId(null);
    }
  }

  function requestToggle(employee: Employee) {
    if (employee.active) {
      setDeactivateTarget(employee);
      return;
    }
    void setEmployeeActive(employee, true);
  }

  if (!allowed) {
    return (
      <DashboardLayout>
        <div className="flex min-h-[60vh] items-center justify-center">
          <EmptyState
            icon={<Users className="h-5 w-5 text-muted-foreground" />}
            title="Sección privada"
            subtitle="Solo el propietario o un administrador gestionan los empleados."
          />
        </div>
      </DashboardLayout>
    );
  }

  const total = employees.data?.length ?? 0;

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        <PageHeader
          title="Empleados"
          subtitle="Datos, jornadas y estado del equipo"
          count={employees.data ? `${total} ${total === 1 ? "empleado" : "empleados"}` : undefined}
          actions={
            <Button onClick={() => setDialog({ mode: "create" })}>
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Nuevo empleado
            </Button>
          }
        />

        <FilterBar
          searchValue={query}
          onSearchChange={(value) => {
            setQuery(value);
            setPage(1);
          }}
          searchPlaceholder="Buscar por nombre, cargo o documento…"
          filterControls={
            <>
              <FilterGroup label="Estado">
                {STATUS_FILTERS.map((option) => (
                  <FilterOptionButton
                    key={option.value}
                    active={status === option.value}
                    onClick={() => {
                      setStatus(option.value);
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

        {employees.isLoading ? (
          <CardSkeleton count={6} label="Cargando empleados…" />
        ) : employees.isError && !employees.data ? (
          <ErrorState
            message="No se pudieron cargar los empleados"
            retryLabel="Reintentar"
            onRetry={() => void employees.refetch()}
          />
        ) : total === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5 text-muted-foreground" />}
            title="No hay empleados"
            subtitle="Agrega tu primer empleado para registrar jornadas y pagos"
          />
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2">
            <EmptyState
              icon={<Users className="h-5 w-5 text-muted-foreground" />}
              title="Sin coincidencias"
              subtitle="Ajusta la búsqueda o el filtro de estado"
            />
            <FilterClearButton
              label="Limpiar filtros"
              onClick={() => {
                setQuery("");
                setStatus("all");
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
                          <TableCell as="th">Contacto</TableCell>
                          <TableCell as="th" className="hidden xl:table-cell">
                            Modalidad
                          </TableCell>
                          <TableCell as="th" numeric>
                            Valor base
                          </TableCell>
                          <TableCell as="th">Estado</TableCell>
                          <TableCell as="th" className="text-right">
                            <span className="sr-only">Acciones</span>
                          </TableCell>
                        </TableRow>
                      </TableHeader>
                      <tbody>
                        {paged.map((employee) => (
                          <TableRow
                            key={employee.id}
                            className="cursor-pointer active:bg-muted/40"
                            onClick={() => setDialog({ mode: "edit", employee })}
                          >
                            <TableCell>
                              <div className="flex items-center gap-2.5">
                                <span className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/60 text-xs font-semibold text-foreground xl:flex">
                                  {initials(employee.name)}
                                </span>
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-foreground">
                                    <button
                                      type="button"
                                      aria-label={`Editar ${employee.name}`}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setDialog({ mode: "edit", employee });
                                      }}
                                      className="text-left font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background rounded-sm"
                                    >
                                      {employee.name}
                                    </button>
                                  </p>
                                  {employee.jobTitle && (
                                    <p className="text-[13px] text-muted-foreground">
                                      {employee.jobTitle}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="space-y-0.5 text-[13px] text-muted-foreground">
                                {employee.phone && (
                                  <p className="whitespace-nowrap tabular-nums">{employee.phone}</p>
                                )}
                                {employee.email && (
                                  <p className="max-w-[9rem] truncate xl:max-w-[16rem]" title={employee.email}>
                                    {employee.email}
                                  </p>
                                )}
                                {!employee.phone && !employee.email && <p>—</p>}
                              </div>
                            </TableCell>
                            <TableCell className="hidden xl:table-cell">
                              <span className="text-[13px] text-muted-foreground">
                                {employee.remunerationModality
                                  ? MODALITY_LABELS[employee.remunerationModality]
                                  : "—"}
                              </span>
                            </TableCell>
                            <TableCell numeric>
                              <p className="whitespace-nowrap">
                                {employee.referenceAmount !== null
                                  ? formatCurrency(toFiniteNumber(employee.referenceAmount))
                                  : "—"}
                              </p>
                              {employee.remunerationModality && (
                                <p className="whitespace-nowrap text-[13px] text-muted-foreground xl:hidden">
                                  {MODALITY_LABELS[employee.remunerationModality]}
                                </p>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant={employee.active ? "success" : "default"} dot>
                                {employee.active ? "Activo" : "Inactivo"}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <div
                                className="flex items-center justify-end gap-1"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <RowActions
                                  label={`Acciones de ${employee.name}`}
                                  items={cardActions(
                                    employee,
                                    changingId === employee.id,
                                    () => requestToggle(employee),
                                  )}
                                />
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:hidden">
                  {paged.map((employee) => (
                    <EmployeeCard
                      key={employee.id}
                      employee={employee}
                      pending={changingId === employee.id}
                      onEdit={() => setDialog({ mode: "edit", employee })}
                      onShifts={() => setShiftFor(employee)}
                      onToggle={() => requestToggle(employee)}
                    />
                  ))}
                </div>
              </>
            ) : (
              <div ref={gridRef} className={COLLECTION_GRID_CLASSES}>
                {paged.map((employee) => (
                  <EmployeeCard
                    key={employee.id}
                    employee={employee}
                    pending={changingId === employee.id}
                    onEdit={() => setDialog({ mode: "edit", employee })}
                    onShifts={() => setShiftFor(employee)}
                    onToggle={() => requestToggle(employee)}
                  />
                ))}
              </div>
            )}
            {/* `contents` keeps the pager a direct flex child while the sizing hook measures it. */}
            <div ref={footerRef} className="contents">
              <Pagination
                className="mt-auto"
                currentPage={page}
                totalPages={totalPages}
                onPageChange={setPage}
                totalItems={filtered.length}
                pageSize={pageSize}
                itemLabel="empleado"
              />
            </div>
          </>
        )}
      </div>

      {dialog && (
        <EmployeeFormDialog
          key={dialog.mode === "edit" ? dialog.employee.id : "create"}
          employee={dialog.mode === "edit" ? dialog.employee : null}
          onClose={() => setDialog(null)}
        />
      )}

      {shiftFor && (
        <ShiftDialog employee={shiftFor} onClose={() => setShiftFor(null)} />
      )}

      <ConfirmDialog
        isOpen={deactivateTarget !== null}
        onClose={() => setDeactivateTarget(null)}
        onConfirm={async () => {
          if (deactivateTarget) {
            await setEmployeeActive(deactivateTarget, false);
            setDeactivateTarget(null);
          }
        }}
        title="Desactivar empleado"
        message={`${deactivateTarget?.name ?? "El empleado"} deja de aparecer al crear pagos nuevos. Su historial se conserva y puedes activarlo de nuevo cuando quieras.`}
        confirmText="Desactivar"
        cancelText="Cancelar"
      />
    </DashboardLayout>
  );
}
