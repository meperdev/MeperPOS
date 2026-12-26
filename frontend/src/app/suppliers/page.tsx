"use client";

import { useEffect, useRef, useState } from "react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import {
  useSuppliers,
  useCreateSupplier,
  useUpdateSupplier,
  useDeactivateSupplier,
  useReactivateSupplier,
  type SupplierPayload,
} from "@/hooks/useSuppliers";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Select } from "@/components/ui/Select";
import { Pagination } from "@/components/ui/Pagination";
import { CollectionSkeleton } from "@/components/ui/CollectionSkeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  FilterBar,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import {
  Table,
  TableHeader,
  TableRow,
  TableCell,
} from "@/components/ui/Table";
import { cn } from "@/lib/utils";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import {
  COLLECTION_CONTENT_ENTER_CLASSES,
  COLLECTION_GRID_CLASSES,
  COLLECTION_PENDING_CLASSES,
  COLLECTION_PENDING_OPACITY_CLASS,
} from "@/components/ui/collectionGrid";
import { useEffectiveViewMode } from "@/hooks/useEffectiveViewMode";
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
import {
  Plus,
  Phone,
  Mail,
  MapPin,
  Truck,
  Power,
  PowerOff,
  UserRound,
  CreditCard,
  Copy,
  Check,
} from "lucide-react";
import type { Supplier } from "@/types";
import { useToast } from "@/contexts/ToastContext";
import { useAuth } from "@/contexts/AuthContext";
import { getApiErrorMessage } from "@/lib/api";
import { hasAnyRole } from "@/lib/auth";

/** Table view: a dense list keeps the page it always had. */
const TABLE_PAGE_SIZE = 10;

const ACCOUNT_TYPE_LABELS = { SAVINGS: "Ahorros", CHECKING: "Corriente" };

/** Table cells give up gutter below `2xl` so the row fits beside the sidebar. */
const CELL = "px-3";

function SupplierAvatar({ name }: { name: string }) {
  const initials = name
    .split(" ")
    .filter(Boolean)
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <div className="w-9 h-9 rounded-lg bg-muted/60 border border-border/70 flex items-center justify-center shrink-0">
      <span className="text-xs font-semibold text-foreground">
        {initials}
      </span>
    </div>
  );
}

/** Bank chips keep each entity's brand hue; unknown banks fall back to neutral. */
const BANK_CHIP_STYLES: Record<string, string> = {
  Bancolombia: "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  Davivienda: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  Nequi: "border-purple-500/35 bg-purple-500/12 text-purple-700 dark:text-purple-300",
  "Bre-B": "border-teal-500/35 bg-teal-500/12 text-teal-700 dark:text-teal-300",
  "Banco de Bogotá": "border-blue-500/35 bg-blue-500/12 text-blue-700 dark:text-blue-300",
  BBVA: "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
  Nu: "border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300",
  "Lulo Bank": "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
};

function getBankChipStyle(bankName: string | null | undefined) {
  if (!bankName) return "border-border/70 bg-muted/50 text-foreground";
  const match = Object.entries(BANK_CHIP_STYLES).find(
    ([key]) => key.toLowerCase() === bankName.trim().toLowerCase(),
  );
  return match?.[1] ?? "border-border/70 bg-muted/50 text-foreground";
}

export default function SuppliersPage() {
  const toast = useToast();
  const { user } = useAuth();
  const canManage = hasAnyRole(user?.role, ["ADMIN", "INVENTORY_USER"]);

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"active" | "inactive" | "all">("active");
  const [viewMode, setViewMode] = useEffectiveViewMode("suppliers");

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

  const [showModal, setShowModal] = useState(false);
  const [showConfirmDeactivate, setShowConfirmDeactivate] = useState(false);
  const [supplierToDeactivate, setSupplierToDeactivate] = useState<string | null>(null);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [formData, setFormData] = useState<SupplierPayload>({});
  const [copiedSupplierId, setCopiedSupplierId] = useState<string | null>(null);

  const handleCopyAccount = async (e: React.MouseEvent, supplier: Supplier) => {
    e.stopPropagation();
    if (!supplier.accountNumber) return;
    try {
      await navigator.clipboard.writeText(supplier.accountNumber);
      setCopiedSupplierId(supplier.id);
      toast.success(`Cuenta ${supplier.accountNumber} copiada al portapapeles`);
      setTimeout(() => {
        setCopiedSupplierId((prev) => (prev === supplier.id ? null : prev));
      }, 1800);
    } catch {
      toast.error("No se pudo copiar el número de cuenta");
    }
  };

  const {
    data,
    isLoading,
    isFetching,
    isPlaceholderData,
    isError: suppliersFailed,
    error: suppliersError,
    refetch: refetchSuppliers,
  } = useSuppliers({
    page,
    limit: pageSize,
    search: search || undefined,
    status: statusFilter,
  });
  // Only the first load paints a skeleton, and only after a short grace period.
  const showSkeleton = useDeferredLoading(isLoading);
  const createSupplier = useCreateSupplier();
  const updateSupplier = useUpdateSupplier();
  const deactivateSupplier = useDeactivateSupplier();
  const reactivateSupplier = useReactivateSupplier();

  const suppliers = data?.data ?? [];
  const meta = data?.meta;

  const handleEdit = (supplier: Supplier) => {
    if (!canManage) return;
    setEditingSupplier(supplier);
    setFormData({
      name: supplier.name,
      documentNumber: supplier.documentNumber,
      email: supplier.email,
      phone: supplier.phone,
      address: supplier.address,
      contactName: supplier.contactName,
      bank: supplier.bank,
      accountNumber: supplier.accountNumber,
      accountType: supplier.accountType,
    });
    setShowModal(true);
  };

  const handleCreate = () => {
    if (!canManage) return;
    setEditingSupplier(null);
    setFormData({
      name: "",
      documentNumber: "",
      email: "",
      phone: "",
      address: "",
      contactName: "",
      bank: null,
      accountNumber: "",
      accountType: null,
    });
    setShowModal(true);
  };

  const handleAskDeactivate = (id: string) => {
    if (!canManage) return;
    setSupplierToDeactivate(id);
    setShowConfirmDeactivate(true);
  };

  const confirmDeactivate = async () => {
    if (!supplierToDeactivate) return;
    try {
      await deactivateSupplier.mutateAsync(supplierToDeactivate);
      toast.success("Proveedor desactivado correctamente");
      setShowConfirmDeactivate(false);
      setSupplierToDeactivate(null);
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo desactivar el proveedor"));
    }
  };

  const handleReactivate = async (id: string) => {
    if (!canManage) return;
    try {
      await reactivateSupplier.mutateAsync(id);
      toast.success("Proveedor reactivado correctamente");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo reactivar el proveedor"));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: SupplierPayload = {
      name: formData.name?.trim(),
      documentNumber: formData.documentNumber?.trim(),
      email: formData.email?.trim() || null,
      phone: formData.phone?.trim() || null,
      address: formData.address?.trim() || null,
      contactName: formData.contactName?.trim() || null,
      bank: formData.bank?.trim() || null,
      accountNumber: formData.accountNumber?.trim() || null,
      accountType: formData.accountType || null,
    };
    try {
      if (editingSupplier) {
        await updateSupplier.mutateAsync({ id: editingSupplier.id, data: payload });
        toast.success("Proveedor actualizado correctamente");
      } else {
        await createSupplier.mutateAsync(payload);
        toast.success("Proveedor creado correctamente");
      }
      setShowModal(false);
      setFormData({});
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo guardar el proveedor"));
    }
  };

  // "Activos" is the default, so an empty answer under it alone does not prove
  // that nothing is registered: inactive suppliers may exist.
  const emptyState = search
    ? {
        title: "Sin resultados para tu búsqueda",
        subtitle: "Prueba con otro término o limpia los filtros activos.",
        action: "Limpiar filtros",
        status: "active" as const,
      }
    : statusFilter === "inactive"
      ? {
          title: "No hay proveedores inactivos",
          subtitle: "Limpia el filtro para volver a los proveedores activos.",
          action: "Limpiar filtros",
          status: "active" as const,
        }
      : statusFilter === "active"
        ? {
            title: "No hay proveedores activos",
            subtitle: "Puede que haya proveedores inactivos.",
            action: "Ver todos",
            status: "all" as const,
          }
        : {
            title: "No hay proveedores registrados",
            subtitle: "Agrega tu primer proveedor para registrar órdenes de compra.",
          };

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        {/* Page Header */}
<PageHeader
          title="Proveedores"
          subtitle="Gestiona tu red de proveedores, contactos comerciales y cuentas de pago"
          count={
            meta
              ? `${meta.total} ${meta.total === 1 ? "proveedor" : "proveedores"}`
              : undefined
          }
          actions={
            canManage ? (
              <Button onClick={handleCreate} className="w-full sm:w-auto">
                <Plus className="w-4 h-4" /> Nuevo proveedor
              </Button>
            ) : undefined
          }
        />

        {/* Filter Bar */}
        <FilterBar
          searchValue={search}
          onSearchChange={(value) => {
            setPage(1);
            setSearch(value);
          }}
          searchPlaceholder="Buscar por razón social, NIT, contacto o correo..."
          filterControls={
            <>
              <FilterGroup label="Estado">
                {[
                  { value: "all" as const, label: "Todos" },
                  { value: "active" as const, label: "Activos" },
                  { value: "inactive" as const, label: "Inactivos" },
                ].map(({ value, label }) => (
                  <FilterOptionButton
                    key={value}
                    active={statusFilter === value}
                    onClick={() => {
                      setPage(1);
                      setStatusFilter(value);
                    }}
                  >
                    {label}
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

        {/* Content */}
        {suppliersFailed && !data ? (
          <ErrorState
            message={getApiErrorMessage(suppliersError, "No se pudieron cargar los proveedores.")}
            retryLabel="Reintentar"
            onRetry={() => void refetchSuppliers()}
          />
        ) : showSkeleton ? (
          <CollectionSkeleton
            viewMode={viewMode}
            columns={6}
            rows={6}
            label="Cargando proveedores…"
          />
        ) : // An empty answer kept from the previous filter proves nothing yet.
        isLoading || (isPlaceholderData && !search && suppliers.length === 0) ? null : suppliers.length === 0 ? (
          <div className="flex min-h-[200px] flex-col items-center justify-center gap-3">
            <EmptyState
              icon={<Truck className="w-5 h-5 text-muted-foreground" />}
              title={emptyState.title}
              subtitle={emptyState.subtitle}
              className="min-h-0"
            />
            {emptyState.status && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPage(1);
                  setSearch("");
                  setStatusFilter(emptyState.status);
                }}
              >
                {emptyState.action}
              </Button>
            )}
          </div>
        ) : (
          <>
            {viewMode === "grid" ? (
              <div
                ref={gridRef}
                aria-busy={isFetching}
                className={cn(
                  COLLECTION_GRID_CLASSES,
                  "flex-1 content-start",
                  COLLECTION_CONTENT_ENTER_CLASSES,
                  COLLECTION_PENDING_CLASSES,
                  isFetching && COLLECTION_PENDING_OPACITY_CLASS,
                )}
              >
                {suppliers.map((supplier) => {
                  const hasContactInfo = Boolean(
                    supplier.contactName ||
                      supplier.phone ||
                      supplier.email ||
                      supplier.address,
                  );
                  const hasBankInfo = Boolean(
                    supplier.bank ||
                      supplier.accountNumber ||
                      supplier.accountType,
                  );

                  return (
                    <div
                      key={supplier.id}
                      className={cn(
                        "group relative flex flex-col rounded-xl border border-border/70 bg-card p-4 shadow-2xs transition-colors hover:border-border active:bg-muted/60",
                        canManage && "cursor-pointer",
                        !supplier.active && "opacity-70",
                      )}
                    >
                      {/* The card's edit target: a real button stretched over the card; its action controls sit above it. */}
                      {canManage && (
                        <button
                          type="button"
                          aria-label={`Editar ${supplier.name}`}
                          onClick={() => handleEdit(supplier)}
                          className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                        />
                      )}
                      <div>
                        {/* Card Header: Avatar + Name + NIT + Status */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <SupplierAvatar name={supplier.name} />
                            <div className="min-w-0">
                              <h3 className="text-sm font-semibold text-foreground truncate leading-snug">
                                {supplier.name}
                              </h3>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground id-text tabular-nums">
                                <span>NIT</span>
                                <span>·</span>
                                <span className="text-foreground/90 font-medium whitespace-nowrap">
                                  {supplier.documentNumber}
                                </span>
                              </div>
                            </div>
                          </div>
                          {!supplier.active && (
                            <Badge variant="danger" dot className="shrink-0">
                              Inactivo
                            </Badge>
                          )}
                        </div>

                        {/* Contact Details */}
                        <div className="mt-3 border-t border-border/50 pt-2.5">
                          {!hasContactInfo ? (
                            <p className="text-[13px] text-muted-foreground/50">
                              Sin datos de contacto adicionales
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {(supplier.contactName || supplier.phone) && (
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
                                  {supplier.contactName ? (
                                    <span className="inline-flex items-center gap-1.5 min-w-0">
                                      <UserRound className="w-3.5 h-3.5 shrink-0 text-muted-foreground/70" />
                                      <span className="text-foreground/90 font-medium truncate">
                                        {supplier.contactName}
                                      </span>
                                    </span>
                                  ) : (
                                    <span />
                                  )}
                                  {supplier.phone && (
                                    <span className="inline-flex items-center gap-1 id-text text-foreground/90 tabular-nums shrink-0">
                                      <Phone className="w-3 h-3 shrink-0 text-muted-foreground/70" />
                                      {supplier.phone}
                                    </span>
                                  )}
                                </div>
                              )}
                              {supplier.email && (
                                <div className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                                  <Mail className="w-3.5 h-3.5 shrink-0 text-muted-foreground/70" />
                                  <span className="truncate">
                                    {supplier.email}
                                  </span>
                                </div>
                              )}
                              {supplier.address && (
                                <div className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                                  <MapPin className="w-3.5 h-3.5 shrink-0 text-muted-foreground/70" />
                                  <span className="truncate">
                                    {supplier.address}
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Card Footer: bank identity and actions, then the account on its own line. */}
                      <div className="mt-3 border-t border-border/50 pt-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
                            <CreditCard className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                            {supplier.bank ? (
                              <span
                                className={cn(
                                  "block max-w-[9rem] shrink-0 truncate rounded-md border px-2 py-0.5 text-xs font-medium",
                                  getBankChipStyle(supplier.bank),
                                )}
                              >
                                {supplier.bank}
                              </span>
                            ) : (
                              <span className="text-[13px] text-muted-foreground/50">
                                {hasBankInfo ? "Sin banco" : "Sin cuenta bancaria"}
                              </span>
                            )}
                          </div>

                          {canManage && (
                            <div className="relative z-10 flex shrink-0 items-center gap-1">
                              {supplier.active ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleAskDeactivate(supplier.id);
                                  }}
                                  className="flex h-9 w-9 items-center justify-center rounded-md border border-transparent text-muted-foreground hover:text-danger-text hover:border-danger/30 hover:bg-danger/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                                  title="Desactivar"
                                  aria-label={`Desactivar ${supplier.name}`}
                                >
                                  <PowerOff className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleReactivate(supplier.id);
                                  }}
                                  className="text-success-text"
                                >
                                  <Power className="w-3 h-3" /> Reactivar
                                </Button>
                              )}
                            </div>
                          )}
                        </div>

                        {(supplier.accountType || supplier.accountNumber) && (
                          <div className="mt-1 flex min-w-0 items-center gap-1 pl-5">
                            {/* Type, number and copy share one line under the bank chip, indented to it,
                                with the copy action hugging the number instead of the card's edge. */}
                            <span className="shrink-0 text-[13px] text-muted-foreground">
                              {supplier.accountType
                                ? ACCOUNT_TYPE_LABELS[supplier.accountType]
                                : "Cuenta"}
                            </span>
                            {supplier.accountNumber && (
                              <>
                                <span className="min-w-0 wrap-anywhere text-sm tabular-nums text-foreground/90">
                                  {supplier.accountNumber}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => handleCopyAccount(e, supplier)}
                                  className="relative z-10 -my-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                                  title="Copiar número de cuenta"
                                  aria-label={`Copiar cuenta de ${supplier.name}`}
                                >
                                  {copiedSupplierId === supplier.id ? (
                                    <Check className="w-3.5 h-3.5 text-success-text" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className={cn(
                  "w-full rounded-xl border border-border/70 bg-card shadow-2xs overflow-hidden",
                  COLLECTION_CONTENT_ENTER_CLASSES,
                  COLLECTION_PENDING_CLASSES,
                  isFetching && COLLECTION_PENDING_OPACITY_CLASS,
                )}
              >
                <div ref={tableRef} className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableCell as="th" className={CELL}>Proveedor</TableCell>
                        <TableCell as="th" className={CELL}>Contacto</TableCell>
                        <TableCell as="th" className={cn(CELL, "hidden xl:table-cell")}>Ubicación</TableCell>
                        <TableCell as="th" className={CELL}>Cuenta bancaria</TableCell>
                        <TableCell as="th" className={CELL}>Estado</TableCell>
                        {canManage && (
                          <TableCell as="th" className={cn(CELL, "text-right")}>
                            Acciones
                          </TableCell>
                        )}
                      </TableRow>
                    </TableHeader>
                    <tbody>
                      {suppliers.map((supplier) => {
                    const hasBankInfo = Boolean(
                      supplier.bank ||
                        supplier.accountNumber ||
                        supplier.accountType,
                    );
                    return (
                      <TableRow
                        key={supplier.id}
                        className={cn(
                          canManage && "cursor-pointer",
                          !supplier.active && "opacity-70",
                        )}
                        onClick={
                          canManage ? () => handleEdit(supplier) : undefined
                        }
                      >
                        <TableCell className={CELL}>
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="hidden xl:block">
                              <SupplierAvatar name={supplier.name} />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-foreground">
                                {canManage ? (
                                  <button
                                    type="button"
                                    aria-label={`Editar ${supplier.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleEdit(supplier);
                                    }}
                                    className="text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background rounded-sm"
                                  >
                                    {supplier.name}
                                  </button>
                                ) : (
                                  supplier.name
                                )}
                              </p>
                              <p className="id-text whitespace-nowrap text-[13px] text-muted-foreground tabular-nums">
                                NIT · {supplier.documentNumber}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className={CELL}>
                          {supplier.contactName ||
                          supplier.phone ||
                          supplier.email ? (
                            <div className="space-y-0.5 text-[13px]">
                              {supplier.contactName && (
                                <p className="font-medium text-foreground">
                                  {supplier.contactName}
                                </p>
                              )}
                              {supplier.phone && (
                                <p className="id-text whitespace-nowrap text-muted-foreground tabular-nums">
                                  {supplier.phone}
                                </p>
                              )}
                              {supplier.email && (
                                <p
                                  title={supplier.email}
                                  className="max-w-[8rem] truncate text-muted-foreground xl:max-w-[11rem] 2xl:max-w-[16rem]"
                                >
                                  {supplier.email}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-[13px] text-muted-foreground/45">
                              Sin contacto
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={cn(CELL, "hidden max-w-[220px] xl:table-cell")}>
                          {supplier.address ? (
                            <span className="text-[13px] text-muted-foreground line-clamp-1">
                              {supplier.address}
                            </span>
                          ) : (
                            <span className="text-[13px] text-muted-foreground/45">
                              Sin dirección
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={CELL}>
                          {hasBankInfo ? (
                            <div className="flex flex-col items-start gap-1">
                              {supplier.bank && (
                                <span
                                  className={cn(
                                    "block max-w-[9rem] shrink-0 truncate rounded-md border px-2 py-0.5 text-xs font-medium",
                                    getBankChipStyle(supplier.bank),
                                  )}
                                >
                                  {supplier.bank}
                                </span>
                              )}
                              {(supplier.accountType || supplier.accountNumber) && (
                                <div className="flex items-center gap-1 text-[13px] text-muted-foreground">
                                  <span>
                                    {supplier.accountType
                                      ? ACCOUNT_TYPE_LABELS[supplier.accountType]
                                      : "Cuenta"}
                                  </span>
                                  {supplier.accountNumber && (
                                    <>
                                      <span
                                        className={cn(
                                          "id-text tabular-nums",
                                          // A long key (Bre-B email) wraps: nowrap would widen the table past 704px.
                                          supplier.accountNumber.length > 12
                                            ? "w-[11ch] wrap-anywhere 2xl:w-auto"
                                            : "whitespace-nowrap",
                                        )}
                                      >
                                        {supplier.accountNumber}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) =>
                                          handleCopyAccount(e, supplier)
                                        }
                                        className="relative z-10 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                                        title="Copiar número de cuenta"
                                        aria-label={`Copiar cuenta de ${supplier.name}`}
                                      >
                                        {copiedSupplierId === supplier.id ? (
                                          <Check className="w-3.5 h-3.5 text-success-text" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[13px] text-muted-foreground/45">
                              Sin cuenta
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={CELL}>
                          <Badge
                            variant={supplier.active ? "success" : "danger"}
                            dot
                          >
                            {supplier.active ? "Activo" : "Inactivo"}
                          </Badge>
                        </TableCell>
                        {canManage && (
                          <TableCell className={cn(CELL, "text-right")}>
                            <div
                              className="inline-flex items-center justify-end gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {supplier.active ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAskDeactivate(supplier.id)
                                  }
                                  className="flex h-9 w-9 items-center justify-center rounded-md border border-transparent text-muted-foreground hover:text-danger-text hover:border-danger/30 hover:bg-danger/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                                  title="Desactivar"
                                  aria-label={`Desactivar ${supplier.name}`}
                                >
                                  <PowerOff className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleReactivate(supplier.id)}
                                  className="h-9 w-9 px-0 text-success-text xl:h-8 xl:w-auto xl:px-3"
                                  title="Reactivar"
                                >
                                  <Power className="w-3 h-3" />
                                  <span className="sr-only xl:not-sr-only">Reactivar</span>
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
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
                  itemLabel="proveedor"
                />
              </div>
            )}
          </>
        )}
      </div>

      <Modal
        isOpen={canManage && showModal}
        onClose={() => setShowModal(false)}
        title={editingSupplier ? "Editar proveedor" : "Nuevo proveedor"}
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Commercial & Contact Info */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-foreground">
              Datos comerciales y contacto
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Nombre / Razón social"
                placeholder="Ej: Tostadora de Café San Alberto S.A.S."
                value={formData.name || ""}
                onChange={(e) =>
                  setFormData({ ...formData, name: e.target.value })
                }
                required
                className="sm:col-span-2"
              />
              <Input
                label="NIT / Documento"
                placeholder="Ej: 900.412.889-1"
                value={formData.documentNumber || ""}
                onChange={(e) =>
                  setFormData({ ...formData, documentNumber: e.target.value })
                }
                required
              />
              <Input
                label="Persona de contacto"
                placeholder="Nombre del asesor o ejecutivo comercial"
                value={formData.contactName || ""}
                onChange={(e) =>
                  setFormData({ ...formData, contactName: e.target.value })
                }
              />
              <Input
                label="Email"
                type="email"
                placeholder="pedidos@proveedor.com.co"
                value={formData.email || ""}
                onChange={(e) =>
                  setFormData({ ...formData, email: e.target.value })
                }
              />
              <Input
                label="Teléfono"
                placeholder="Ej: 310 445 8920"
                value={formData.phone || ""}
                onChange={(e) =>
                  setFormData({ ...formData, phone: e.target.value })
                }
              />
              <Input
                label="Dirección"
                placeholder="Dirección de bodega o sede principal"
                value={formData.address || ""}
                onChange={(e) =>
                  setFormData({ ...formData, address: e.target.value })
                }
                className="sm:col-span-2"
              />
            </div>
          </div>

          {/* Bank Info */}
          <div className="space-y-3 pt-4 border-t border-border/60">
            <h3 className="text-sm font-semibold text-foreground">
              Datos bancarios y pagos
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select
                label="Banco / Entidad"
                value={formData.bank || ""}
                onChange={(value) =>
                  setFormData({
                    ...formData,
                    bank: value || null,
                  })
                }
                options={[
                  { value: "", label: "Seleccionar..." },
                  { value: "Bancolombia", label: "Bancolombia" },
                  { value: "Davivienda", label: "Davivienda" },
                  { value: "Nequi", label: "Nequi" },
                  { value: "Bre-B", label: "Bre-B (Llave / Transfiya)" },
                  { value: "Banco de Bogotá", label: "Banco de Bogotá" },
                  { value: "BBVA", label: "BBVA" },
                  { value: "Nu", label: "Nu Colombia" },
                  { value: "Lulo Bank", label: "Lulo Bank" },
                ]}
              />
              <Select
                label="Tipo de cuenta"
                value={formData.accountType || ""}
                onChange={(value) =>
                  setFormData({
                    ...formData,
                    accountType: (value || null) as Supplier["accountType"],
                  })
                }
                options={[
                  { value: "", label: "Seleccionar..." },
                  { value: "SAVINGS", label: "Ahorros" },
                  { value: "CHECKING", label: "Corriente" },
                ]}
              />
              <Input
                label="Número de cuenta o Llave"
                placeholder="Ej: 031-884920-14 o @llavebreb"
                value={formData.accountNumber || ""}
                onChange={(e) =>
                  setFormData({ ...formData, accountNumber: e.target.value })
                }
                className="sm:col-span-2"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-end pt-4 border-t border-border/60">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowModal(false)}
              className="w-full sm:w-auto sm:min-w-[132px] px-6"
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              loading={createSupplier.isPending || updateSupplier.isPending}
              className="w-full sm:w-auto sm:min-w-[132px] px-6"
            >
              {editingSupplier ? "Actualizar" : "Crear"}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={canManage && showConfirmDeactivate}
        onClose={() => setShowConfirmDeactivate(false)}
        onConfirm={confirmDeactivate}
        title="Desactivar proveedor"
        message="El proveedor quedará inactivo y no podrá usarse en nuevas órdenes de compra. Podrás reactivarlo cuando quieras."
        confirmText="Desactivar"
        cancelText="Cancelar"
      />
    </DashboardLayout>
  );
}
