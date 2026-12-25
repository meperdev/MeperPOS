"use client";

import { MapPin, Phone, Store, Warehouse } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/utils";
import type { CashRegister, LocationSite, LocationType } from "@/types";
import { SiteCashRegisters } from "./SiteCashRegisters";

/** The two kinds of site, named the way the business names them. */
export const SITE_TYPE_LABEL: Record<LocationType, string> = {
  STORE: "Sucursal",
  WAREHOUSE: "Bodega",
};

/** The warehouse counterpart of a shop counter. */
const SITE_TYPE_ICON: Record<LocationType, typeof Store> = {
  STORE: Store,
  WAREHOUSE: Warehouse,
};

/**
 * One site of the organization, as a card: the type's own glyph, the name with
 * the principal mark, and the contact lines the receipt prints. The
 * principal site carries a quiet primary tint instead of a louder chip. The
 * whole card edits the site: a real button stretched over it, with the
 * register controls above.
 */
export function SiteCard({
  site,
  onEdit,
  registers = [],
  atRegisterLimit = false,
  registersStatus,
  onRetryRegisters,
}: {
  site: LocationSite;
  onEdit: () => void;
  /** S13: the site's registers, managed on the card. */
  registers?: CashRegister[];
  atRegisterLimit?: boolean;
  registersStatus?: "loading" | "failed";
  onRetryRegisters?: () => void;
}) {
  const TypeIcon = SITE_TYPE_ICON[site.type];

  return (
    <Card
      className={cn(
        "relative flex cursor-pointer flex-col",
        site.isDefault
          ? "border-primary/30 bg-primary/[0.035] hover:border-primary/50"
          : "hover:border-border",
      )}
    >
      <button
        type="button"
        aria-label={`Editar sede ${site.name}`}
        onClick={onEdit}
        className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] transition-colors duration-150 active:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
      />
      <div className="flex items-start gap-2 p-4 pb-3">
        <TypeIcon
          className={cn(
            "mt-0.5 h-4 w-4 shrink-0",
            site.isDefault ? "text-primary-text" : "text-muted-foreground",
          )}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 break-words text-sm font-semibold text-foreground">
              {site.name}
            </h2>
            {site.isDefault && <Badge variant="primary">Principal</Badge>}
            {site.active === false && (
              <Badge variant="warning">Pausada por el plan</Badge>
            )}
          </div>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {SITE_TYPE_LABEL[site.type]}
          </p>
        </div>
      </div>

      {(site.address || site.phone) && (
        <div className="flex flex-col gap-1.5 border-t border-border/60 px-4 py-3">
          {site.address && (
            <p className="flex items-start gap-2 text-[13px]">
              <MapPin
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/70"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words text-foreground/90">
                <span className="sr-only">Dirección: </span>
                {site.address}
              </span>
            </p>
          )}
          {site.phone && (
            <p className="flex items-start gap-2 text-[13px]">
              <Phone
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/70"
                aria-hidden="true"
              />
              <span className="id-text min-w-0 break-words text-foreground/90">
                <span className="sr-only">Teléfono: </span>
                {site.phone}
              </span>
            </p>
          )}
        </div>
      )}

      {/* A3: registers belong to a store's till — a warehouse shows no
          register management, and a paused site shows its registers
          read-only until it operates again. */}
      {site.type !== "WAREHOUSE" && (
        <SiteCashRegisters
          site={site}
          registers={registers}
          atRegisterLimit={atRegisterLimit}
          readOnly={site.active === false || site.operational === false}
          registersStatus={registersStatus}
          onRetryRegisters={onRetryRegisters}
        />
      )}
    </Card>
  );
}
