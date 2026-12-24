"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useCustomers, useCreateCustomer, useUpdateCustomer, useDeleteCustomer } from "@/hooks/useCustomers";
import type { CustomerPayload } from "@/hooks/useCustomers";
import { useVehiclesModule } from "@/hooks/useBusinessModules";
import { CustomerVehicles } from "./customer-vehicles";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import {
  COLLECTION_CONTENT_ENTER_CLASSES,
  COLLECTION_GRID_CLASSES,
  COLLECTION_PENDING_CLASSES,
  COLLECTION_PENDING_OPACITY_CLASS,
} from "@/components/ui/collectionGrid";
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
  FilterClearButton,
  FilterGroup,
  FilterOptionButton,
} from "@/components/ui/FilterBar";
import { Table, TableHeader, TableRow, TableCell } from "@/components/ui/Table";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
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
import { cn } from "@/lib/utils";
import {
  Plus,
  Trash2,
  Phone,
  Mail,
  MapPin,
  Users,
  ShoppingBag,
  Bookmark,
  Bike,
} from "lucide-react";
import type { Customer } from "@/types";
import { useToast } from "@/contexts/ToastContext";
import { useAuth } from "@/contexts/AuthContext";
import { getApiErrorMessage } from "@/lib/api";
import { hasAnyRole } from "@/lib/auth";

// A segment is not a status: only VIP stands out, in the brand tint.
const segmentConfig: Record<string, { variant: "primary" | "default"; label: string; className?: string }> = {
  VIP:        { variant: "primary", label: "VIP" },
  FREQUENT:   { variant: "default", label: "Frecuente" },
  OCCASIONAL: { variant: "default", label: "Ocasional" },
  INACTIVE:   { variant: "default", label: "Inactivo", className: "text-muted-foreground" },
};

/** Table view: a dense list keeps the page it always had. */
const TABLE_PAGE_SIZE = 10;

/** A group of the customer form under its quiet title. */
function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={title} className="space-y-3 border-t border-border/60 pt-3 first:border-t-0 first:pt-0">
      <h3 className="text-[13px] font-semibold text-muted-foreground">{title}</h3>
      {children}
    </div>
  );
}

function CustomerAvatar({ name }: { name: string }) {
  const initials = name
    .split(" ")
    .filter(Boolean)
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <div className="w-9 h-9 rounded-lg bg-muted/60 border border-border/70 flex items-center justify-center shrink-0">
      <span className="text-xs font-semibold text-foreground tracking-tight">
        {initials}
      </span>
    </div>
  );
}

export default function CustomersPage() {
  const toast = useToast();
  const router = useRouter();
  const { user } = useAuth();
  const { data: vehiclesModule } = useVehiclesModule();
  const vehiclesEnabled = vehiclesModule?.enabled === true;
  const canCreate = hasAnyRole(user?.role, ["ADMIN", "CASHIER"]);
  const canEdit = hasAnyRole(user?.role, ["ADMIN"]);
  const [search, setSearch] = useState("");
  const [segment, setSegment] = useState("");
  const [viewMode, setViewMode] = useEffectiveViewMode("customers");
  const [page, setPage] = useState(1);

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
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [customerToDelete, setCustomerToDelete] = useState<string | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [formData, setFormData] = useState<CustomerPayload>({});

  const {
    data,
    isLoading,
    isFetching,
    isError: customersFailed,
    error: customersError,
    refetch: refetchCustomers,
  } = useCustomers({ page, limit: pageSize, search: search || undefined, segment: segment || undefined });
  // Only the first load paints a skeleton, and only after a short grace period.
  const showSkeleton = useDeferredLoading(isLoading);
  const createCustomer = useCreateCustomer();
  const updateCustomer = useUpdateCustomer();
  const deleteCustomer = useDeleteCustomer();
  const customers = data?.data ?? [];
  const meta = data?.meta;
  const isFiltered = search !== "" || segment !== "";

  const clearFilters = () => {
    setPage(1);
    setSearch("");
    setSegment("");
  };

  const handleEdit = (customer: Customer) => {
    if (!canEdit) return;
    setEditingCustomer(customer);
    setFormData({
      name: customer.name,
      documentType: customer.documentType,
      documentNumber: customer.documentNumber,
      email: customer.email,
      phone: customer.phone,
      address: customer.address,
      referencia: customer.referencia,
      ...(vehiclesEnabled ? { placaMoto: customer.placaMoto } : {}),
      segment: customer.segment,
      active: customer.active,
    });
    setShowModal(true);
  };

  const handleCreate = () => {
    if (!canCreate) return;
    setEditingCustomer(null);
    setFormData({ name: "", documentType: "CC", documentNumber: "", email: "", phone: "", address: "", referencia: "", ...(vehiclesEnabled ? { placaMoto: "" } : {}), segment: "OCCASIONAL" });
    setShowModal(true);
  };

  const handleDelete = (id: string) => {
    if (!canEdit) return;
    setCustomerToDelete(id);
    setShowConfirmModal(true);
  };

  const confirmDelete = async () => {
    if (customerToDelete) {
      try {
        await deleteCustomer.mutateAsync(customerToDelete);
        toast.success("Cliente eliminado correctamente");
        setShowConfirmModal(false);
        setCustomerToDelete(null);
      } catch (error) {
        toast.error(getApiErrorMessage(error, "No se pudo eliminar el cliente"));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = { ...formData };
      if (!vehiclesEnabled) delete payload.placaMoto;
      if (editingCustomer) {
        await updateCustomer.mutateAsync({ id: editingCustomer.id, data: payload });
        toast.success("Cliente actualizado correctamente");
      } else {
        await createCustomer.mutateAsync(payload);
        toast.success("Cliente creado correctamente");
      }
      setShowModal(false);
      setFormData({});
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Error al guardar el cliente"));
    }
  };

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">

        {/* Page Header */}
<PageHeader
          title="Clientes"
          subtitle="Gestiona tu cartera de clientes"
          count={meta ? `${meta.total} registros` : undefined}
          actions={
            canCreate ? (
              <Button onClick={handleCreate} className="w-full sm:w-auto">
                <Plus className="w-4 h-4" /> Nuevo cliente
              </Button>
            ) : undefined
          }
        />

        {/* Filter Bar */}
        <FilterBar
          searchValue={search}
          onSearchChange={(val) => {
            setPage(1);
            setSearch(val);
          }}
          searchPlaceholder="Buscar por nombre, documento o teléfono..."
          filterControls={
            <>
              <FilterGroup label="Segmento">
                {[
                  { value: "", label: "Todos" },
                  { value: "VIP", label: "VIP" },
                  { value: "FREQUENT", label: "Frecuente" },
                  { value: "OCCASIONAL", label: "Ocasional" },
                  { value: "INACTIVE", label: "Inactivo" },
                ].map(({ value, label }) => (
                  <FilterOptionButton
                    key={value}
                    active={segment === value}
                    onClick={() => {
                      setPage(1);
                      setSegment(value);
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
        {customersFailed && !data ? (
          <ErrorState
            message={getApiErrorMessage(customersError, "No se pudieron cargar los clientes.")}
            retryLabel="Reintentar"
            onRetry={() => void refetchCustomers()}
          />
        ) : showSkeleton ? (
          <CollectionSkeleton
            viewMode={viewMode}
            columns={5}
            rows={8}
            label="Cargando clientes..."
          />
        ) : isLoading ? null : customers.length === 0 && isFiltered ? (
          <div className="flex flex-col items-center gap-2">
            <EmptyState
              icon={<Users className="w-5 h-5 text-muted-foreground" />}
              title="Sin resultados"
              subtitle="Ningún cliente coincide con la búsqueda o el segmento"
            />
            <FilterClearButton label="Limpiar filtros" onClick={clearFilters} />
          </div>
        ) : customers.length === 0 ? (
          <EmptyState icon={<Users className="w-5 h-5 text-muted-foreground" />} title="No hay clientes" subtitle="Agrega tu primer cliente" />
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
                {customers.map((customer) => {
                  const seg = segmentConfig[customer.segment] || segmentConfig.OCCASIONAL;
                  const hasOptionalContact = Boolean(
                    customer.email ||
                      customer.phone ||
                      customer.address ||
                      customer.referencia ||
                      vehiclesEnabled && customer.placaMoto,
                  );
                  return (
                    <div
                      key={customer.id}
                      className={cn(
                        // Content-flow card: no justify-between and no reserved contact
                        // height, so the details never stretch into a gap.
                        "group relative flex min-w-0 flex-col rounded-xl border border-border/70 bg-card p-4 shadow-2xs transition-colors duration-150 active:bg-muted/60",
                        "hover:border-border",
                        canEdit && "cursor-pointer",
                      )}
                    >
                      {/* The card's edit target: a real button stretched over the card; the footer controls sit above it. */}
                      {canEdit && (
                        <button
                          type="button"
                          aria-label={`Editar ${customer.name}`}
                          onClick={() => handleEdit(customer)}
                          className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                        />
                      )}
                      <div>
                        {/* Header */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <CustomerAvatar name={customer.name} />
                            <div className="min-w-0 flex-1">
                              <h3 className="text-sm font-semibold text-foreground truncate leading-tight">
                                {customer.name}
                              </h3>
                              <div className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground tabular-nums">
                                <span>{customer.documentType}</span>
                                <span>·</span>
                                <span className="text-foreground/90 font-medium whitespace-nowrap">
                                  {customer.documentNumber}
                                </span>
                              </div>
                              {/* Its own line: the badge takes no width from the name or the document. */}
                              <div className="mt-1 flex">
                                <Badge variant={seg.variant} className={seg.className}>
                                  {seg.label}
                                </Badge>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Details */}
                        <div className="mt-3 border-t border-border/50 pt-2.5">
                          {!hasOptionalContact ? (
                            <p className="text-[13px] text-muted-foreground/70">
                              Sin datos de contacto adicionales
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {(customer.phone || (vehiclesEnabled && customer.placaMoto)) && (
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
                                  {customer.phone ? (
                                    <span className="inline-flex items-center gap-1.5 min-w-0">
                                      <Phone className="w-3.5 h-3.5 shrink-0" />
                                      <span className="text-foreground/90 tabular-nums whitespace-nowrap">
                                        {customer.phone}
                                      </span>
                                    </span>
                                  ) : (
                                    <span />
                                  )}
                                  {vehiclesEnabled && customer.placaMoto && (
                                    <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-xs font-semibold text-foreground tracking-tight shrink-0">
                                      <Bike className="w-3 h-3 text-muted-foreground shrink-0" />
                                      {customer.placaMoto}
                                    </span>
                                  )}
                                </div>
                              )}
                              {customer.email && (
                                <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                                  <Mail className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate" title={customer.email}>{customer.email}</span>
                                </div>
                              )}
                              {customer.address && (
                                <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                                  <MapPin className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">{customer.address}</span>
                                </div>
                              )}
                              {customer.referencia && (
                                <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                                  <Bookmark className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">Ref: {customer.referencia}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Footer Actions */}
                      <div
                        className="relative z-10 mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            router.push(
                              `/sales?customerId=${customer.id}&customerName=${encodeURIComponent(customer.name)}`,
                            )
                          }
                        >
                          <ShoppingBag className="h-3 w-3" /> Ver historial
                        </Button>

                        {canEdit && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDelete(customer.id)}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-danger/30 hover:bg-danger/10 hover:text-danger-text"
                              aria-label={`Eliminar ${customer.name}`}
                              title="Eliminar cliente"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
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
                  <Table variant="default" className="min-w-[680px]">
                    <TableHeader>
                      <TableRow>
                        <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                          Cliente
                        </TableCell>
                        <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                          Contacto
                        </TableCell>
                        <TableCell as="th" className="hidden xl:table-cell text-left text-xs font-medium text-muted-foreground">
                          {vehiclesEnabled ? "Placa / Ref" : "Referencia"}
                        </TableCell>
                        <TableCell as="th" className="text-left text-xs font-medium text-muted-foreground">
                          Segmento
                        </TableCell>
                        <TableCell as="th" className="text-right text-xs font-medium text-muted-foreground">
                          Acciones
                        </TableCell>
                      </TableRow>
                    </TableHeader>
                    <tbody>
                      {customers.map((customer) => {
                        const seg = segmentConfig[customer.segment] || segmentConfig.OCCASIONAL;
                        return (
                          <TableRow
                            key={customer.id}
                            onClick={canEdit ? () => handleEdit(customer) : undefined}
                            className={cn(canEdit && "cursor-pointer active:bg-muted/40")}
                          >
                            <TableCell>
                              <div className="flex items-center gap-2 min-w-0">
                                <CustomerAvatar name={customer.name} />
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-foreground truncate max-w-[160px] xl:max-w-[210px]">
                                    {canEdit ? (
                                      <button
                                        type="button"
                                        aria-label={`Editar ${customer.name}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleEdit(customer);
                                        }}
                                        className="max-w-full truncate text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background rounded-sm"
                                      >
                                        {customer.name}
                                      </button>
                                    ) : (
                                      customer.name
                                    )}
                                  </p>
                                  {/* One line with the address beside it, so every row keeps the height the page size is measured from. */}
                                  <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground tabular-nums">
                                    <span>{customer.documentType}</span>
                                    <span className="font-medium text-foreground whitespace-nowrap">
                                      {customer.documentNumber}
                                    </span>
                                    {customer.address && (
                                      <>
                                        <span className="hidden xl:inline">·</span>
                                        <span className="hidden xl:inline truncate max-w-[140px]" title={customer.address}>
                                          {customer.address}
                                        </span>
                                      </>
                                    )}
                                  </p>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="space-y-0.5 text-[13px]">
                                {customer.phone && (
                                  <p className="text-foreground tabular-nums whitespace-nowrap">
                                    {customer.phone}
                                  </p>
                                )}
                                {customer.email && (
                                  <p className="text-muted-foreground truncate max-w-[150px] xl:max-w-[210px]" title={customer.email}>
                                    {customer.email}
                                  </p>
                                )}
                                {!customer.phone && !customer.email && (
                                  <span className="text-muted-foreground/60">—</span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="hidden xl:table-cell">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {vehiclesEnabled && customer.placaMoto && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-xs font-semibold text-foreground">
                                    <Bike className="w-3 h-3 text-muted-foreground" />
                                    {customer.placaMoto}
                                  </span>
                                )}
                                {customer.referencia && (
                                  <span className="text-[13px] text-muted-foreground truncate max-w-[120px]">
                                    Ref: {customer.referencia}
                                  </span>
                                )}
                                {!(vehiclesEnabled && customer.placaMoto) && !customer.referencia && (
                                  <span className="text-[13px] text-muted-foreground/60">—</span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant={seg.variant} className={seg.className}>{seg.label}</Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <div
                                className="flex items-center justify-end gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() =>
                                    router.push(
                                      `/sales?customerId=${customer.id}&customerName=${encodeURIComponent(customer.name)}`,
                                    )
                                  }
                                >
                                  <ShoppingBag className="h-3 w-3" /> Historial
                                </Button>
                                {canEdit && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleDelete(customer.id)}
                                      className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-danger/30 hover:bg-danger/10 hover:text-danger-text"
                                      aria-label={`Eliminar ${customer.name}`}
                                      title="Eliminar cliente"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </TableCell>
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
                  itemLabel="cliente"
                />
              </div>
            )}
          </>
        )}
      </div>

      <Modal isOpen={canCreate && showModal} onClose={() => setShowModal(false)} title={editingCustomer ? "Editar cliente" : "Nuevo cliente"} size="md">
        <form onSubmit={handleSubmit} className="space-y-4">
          <FormSection title="Datos personales">
            <Input label="Nombre" value={formData.name || ""} onChange={(e) => setFormData({ ...formData, name: e.target.value })} required />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select label="Tipo de documento" value={formData.documentType || "CC"} onChange={(value) => setFormData({ ...formData, documentType: value })} options={[{ value: "CC", label: "Cédula de ciudadanía" }, { value: "NIT", label: "NIT" }, { value: "CE", label: "Cédula de extranjería" }, { value: "TI", label: "Tarjeta de identidad" }]} />
              <Input label="Número de documento" value={formData.documentNumber || ""} onChange={(e) => setFormData({ ...formData, documentNumber: e.target.value })} required />
            </div>
          </FormSection>
          <FormSection title="Contacto">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Teléfono" value={formData.phone || ""} onChange={(e) => setFormData({ ...formData, phone: e.target.value })} />
              <Input label="Email" type="email" value={formData.email || ""} onChange={(e) => setFormData({ ...formData, email: e.target.value })} />
              <div className="sm:col-span-2">
                <Input label="Dirección" value={formData.address || ""} onChange={(e) => setFormData({ ...formData, address: e.target.value })} />
              </div>
            </div>
          </FormSection>
          <FormSection title="Clasificación">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Select label="Segmento" value={formData.segment || "OCCASIONAL"} onChange={(value) => setFormData({ ...formData, segment: value as Customer["segment"] })} options={[{ value: "OCCASIONAL", label: "Ocasional" }, { value: "FREQUENT", label: "Frecuente" }, { value: "VIP", label: "VIP" }, { value: "INACTIVE", label: "Inactivo" }]} />
              <Input label="Referencia" value={formData.referencia || ""} onChange={(e) => setFormData({ ...formData, referencia: e.target.value })} />
            </div>
          </FormSection>
          {/* Vehicles need a saved customer: a new one records its single plate. */}
          {vehiclesEnabled && !editingCustomer && (
            <FormSection title="Vehículos">
              <Input label="Placa de la moto" value={formData.placaMoto || ""} onChange={(e) => setFormData({ ...formData, placaMoto: e.target.value })} />
            </FormSection>
          )}
          {vehiclesEnabled && editingCustomer && (
            <CustomerVehicles key={editingCustomer.id} customerId={editingCustomer.id}>
              {/* The old single plate, only for who already has one; it stays
                  while being edited and is saved with the customer. */}
              {editingCustomer.placaMoto && (
                <div>
                  <Input label="Placa de la moto" value={formData.placaMoto || ""} onChange={(e) => setFormData({ ...formData, placaMoto: e.target.value })} />
                  <p className="mt-1 text-[13px] text-muted-foreground">Placa anterior; se conserva por compatibilidad.</p>
                </div>
              )}
            </CustomerVehicles>
          )}
          <div className="flex flex-col sm:flex-row gap-2 justify-end pt-3.5 border-t border-border/60">
            <Button type="button" variant="secondary" onClick={() => setShowModal(false)} className="w-full sm:w-auto">Cancelar</Button>
            <Button type="submit" loading={createCustomer.isPending || updateCustomer.isPending} className="w-full sm:w-auto">{editingCustomer ? "Actualizar" : "Crear"}</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog isOpen={canEdit && showConfirmModal} onClose={() => setShowConfirmModal(false)} onConfirm={confirmDelete} title="Eliminar cliente" message="¿Estás seguro? Esta acción no se puede deshacer." confirmText="Eliminar" cancelText="Cancelar" />
    </DashboardLayout>
  );
}
