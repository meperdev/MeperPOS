"use client";

import { useState } from "react";
import { Building2, Plus, Store, Warehouse } from "lucide-react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { SiteCard } from "@/components/locations/SiteCard";
import { SiteTable } from "@/components/locations/SiteTable";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CollectionSkeleton } from "@/components/ui/CollectionSkeleton";
import {
  COLLECTION_CONTENT_ENTER_CLASSES,
  COLLECTION_GRID_CLASSES,
} from "@/components/ui/collectionGrid";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { PageHeader } from "@/components/ui/PageHeader";
import { ViewModeToggle } from "@/components/ui/ViewModeToggle";
import { useCashRegisters } from "@/hooks/useCashRegisters";
import { useEffectiveViewMode } from "@/hooks/useEffectiveViewMode";
import { useLocations } from "@/hooks/useLocations";
import { usePlanLimits } from "@/hooks/usePlanLimits";
import { cn } from "@/lib/utils";
import type { LocationSite } from "@/types";
import { SiteFormDialog } from "./SiteFormDialog";
import { SitePlanChoiceDialog } from "./SitePlanChoiceDialog";

/** Plan-limit sentinel: -1 means unlimited — that limit type has no cap. */
const UNLIMITED_LIMIT = -1;

/**
 * Site management (S2): every store and warehouse of the organization, each one
 * labelled and editable. Creating a site grants nobody access to it (S3) — the
 * per-person assignment lives in the team screen.
 */
export default function LocationsPage() {
  const sites = useLocations();
  const planLimits = usePlanLimits();
  // S13: registers are managed per site on this page.
  const cashRegisters = useCashRegisters();
  const [viewMode, setViewMode] = useEffectiveViewMode("locations");

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editing, setEditing] = useState<LocationSite | null>(null);
  const [choiceDismissed, setChoiceDismissed] = useState(false);

  const rows = sites.data ?? [];
  const storeCount = rows.filter((site) => site.type === "STORE").length;
  const warehouseCount = rows.filter((site) => site.type === "WAREHOUSE").length;

  // S12: over the sites limit the admin must choose once which active sites
  // keep operating; the dialog opens on arrival and can be postponed, then
  // reopened from the strip below.
  const locationsLimit = planLimits.data?.limits.find(
    (limit) => limit.type === "locations",
  );
  const mustChoose = locationsLimit?.mustChoose === true;
  const choiceOpen = mustChoose && !choiceDismissed;
  const atSitesLimit =
    locationsLimit != null &&
    locationsLimit.limit !== UNLIMITED_LIMIT &&
    locationsLimit.current >= locationsLimit.limit;
  // Choice candidates are the ACTIVE sites, not the operational ones: over
  // the limit the non-default sites are active but not operational, and
  // the admin must choose among exactly those. (`operational` is also
  // absent from the directory payload; see `LocationSite`.)
  const activeSites = rows.filter((site) => site.active !== false);

  const registersBySite = new Map<string, NonNullable<typeof cashRegisters.data>>();
  for (const register of cashRegisters.data ?? []) {
    const rows = registersBySite.get(register.locationId) ?? [];
    rows.push(register);
    registersBySite.set(register.locationId, rows);
  }
  const registersLimit = planLimits.data?.limits.find(
    (limit) => limit.type === "cashRegisters",
  );
  const atRegisterLimit =
    registersLimit != null &&
    registersLimit.limit !== UNLIMITED_LIMIT &&
    registersLimit.current >= registersLimit.limit;
  const registersStatus = cashRegisters.data
    ? undefined
    : cashRegisters.isError
      ? ("failed" as const)
      : ("loading" as const);

  const openCreate = () => {
    setEditing(null);
    setIsFormOpen(true);
  };

  const openEdit = (site: LocationSite) => {
    setEditing(site);
    setIsFormOpen(true);
  };

  const closeForm = () => setIsFormOpen(false);

  const registerProps = (site: LocationSite) => ({
    registers: registersBySite.get(site.id) ?? [],
    atRegisterLimit,
    registersStatus,
    onRetryRegisters: () => void cashRegisters.refetch(),
  });

  return (
    <DashboardLayout>
      <div className="flex flex-1 flex-col gap-4 lg:gap-5">
        <PageHeader
          title="Sedes"
          subtitle="Sucursales y bodegas de la organización."
          count={
            rows.length > 0
              ? `${rows.length} ${rows.length === 1 ? "sede" : "sedes"}`
              : undefined
          }
          actions={
            atSitesLimit ? (
              <span className="text-[13px] text-muted-foreground">
                {`Máximo de sedes: ${locationsLimit.limit}`}
              </span>
            ) : (
              <Button onClick={openCreate}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Nueva sede
              </Button>
            )
          }
        />

        {mustChoose && !choiceOpen && (
          <Card className="flex flex-wrap items-center justify-between gap-3 border-warning/30 bg-warning/10 px-4 py-3">
            <p className="min-w-0 flex-1 text-sm text-warning-text">
              Tienes más sedes que las que permite tu plan. Elige cuáles
              conservar; hasta que elijas, solo opera la sede principal.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setChoiceDismissed(false)}
            >
              Elegir sedes a conservar
            </Button>
          </Card>
        )}

        {planLimits.isError && !planLimits.data && (
          <ErrorState
            message="No se pudo verificar el límite de sedes de tu plan."
            retryLabel="Reintentar"
            onRetry={() => void planLimits.refetch()}
          />
        )}

        {rows.length > 0 && (
          <Card className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2">
            {storeCount > 0 && (
              <SiteCount
                icon={<Store className="h-3.5 w-3.5" aria-hidden="true" />}
                value={storeCount}
                label={storeCount === 1 ? "sucursal" : "sucursales"}
              />
            )}
            {storeCount > 0 && warehouseCount > 0 && (
              <span className="h-4 w-px bg-border/70" aria-hidden="true" />
            )}
            {warehouseCount > 0 && (
              <SiteCount
                icon={<Warehouse className="h-3.5 w-3.5" aria-hidden="true" />}
                value={warehouseCount}
                label={warehouseCount === 1 ? "bodega" : "bodegas"}
              />
            )}
            <ViewModeToggle value={viewMode} onChange={setViewMode} />
          </Card>
        )}

        {sites.isLoading ? (
          <CollectionSkeleton
            viewMode={viewMode}
            columns={5}
            label="Cargando sedes…"
          />
        ) : sites.isError && !sites.data ? (
          <ErrorState
            message="No se pudieron cargar las sedes."
            retryLabel="Reintentar"
            onRetry={() => void sites.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-5 w-5 text-muted-foreground" />}
            title="Sin sedes todavía"
            subtitle="Crea la primera sucursal o bodega de la organización."
          />
        ) : viewMode === "table" ? (
          <SiteTable
            sites={rows}
            onEdit={openEdit}
            registerProps={registerProps}
          />
        ) : (
          <div
            className={cn(
              COLLECTION_GRID_CLASSES,
              // Each card ends at its own content: a warehouse has no registers.
              "content-start items-start",
              COLLECTION_CONTENT_ENTER_CLASSES,
            )}
          >
            {rows.map((site) => (
              <SiteCard
                key={site.id}
                site={site}
                onEdit={() => openEdit(site)}
                {...registerProps(site)}
              />
            ))}
          </div>
        )}
      </div>

      {isFormOpen && <SiteFormDialog site={editing} onClose={closeForm} />}

      {choiceOpen && locationsLimit && (
        <SitePlanChoiceDialog
          sites={activeSites}
          limit={locationsLimit.limit}
          onClose={() => setChoiceDismissed(true)}
        />
      )}
    </DashboardLayout>
  );
}

/** One count of the quiet summary strip: glyph, tabular number, then its noun. */
function SiteCount({
  icon,
  value,
  label,
}: {
  icon: React.ReactNode;
  value: number;
  label: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
      <span className="text-muted-foreground/70" aria-hidden="true">
        {icon}
      </span>
      <span className="font-medium tabular-nums text-foreground">{value}</span>
      {label}
    </span>
  );
}
