"use client";

import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/Badge";
import { COLLECTION_CONTENT_ENTER_CLASSES } from "@/components/ui/collectionGrid";
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/Table";
import { cn } from "@/lib/utils";
import type { LocationSite } from "@/types";
import { SiteCashRegisters } from "./SiteCashRegisters";
import { SITE_TYPE_LABEL } from "./SiteCard";

/** Columns that fold under the site's name below the desktop width. */
const DESKTOP_ONLY = "hidden xl:table-cell";

type RegisterProps = Omit<
  ComponentProps<typeof SiteCashRegisters>,
  "site" | "readOnly" | "inCell"
>;

/**
 * The sites as a list. A row edits its site; the name is the keyboard target,
 * and the register controls keep their own clicks.
 */
export function SiteTable({
  sites,
  onEdit,
  registerProps,
}: {
  sites: LocationSite[];
  onEdit: (site: LocationSite) => void;
  registerProps: (site: LocationSite) => RegisterProps;
}) {
  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs",
        COLLECTION_CONTENT_ENTER_CLASSES,
      )}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableCell as="th">Sede</TableCell>
            <TableCell as="th" className={DESKTOP_ONLY}>Tipo</TableCell>
            <TableCell as="th" className={DESKTOP_ONLY}>Dirección</TableCell>
            <TableCell as="th" className={DESKTOP_ONLY}>Teléfono</TableCell>
            <TableCell as="th" className="w-1/2 xl:w-1/3">Cajas</TableCell>
          </TableRow>
        </TableHeader>
        <tbody>
          {sites.map((site) => (
            <TableRow
              key={site.id}
              className="cursor-pointer active:bg-muted/40"
              onClick={() => onEdit(site)}
            >
              <TableCell>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <button
                    type="button"
                    aria-label={`Editar sede ${site.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onEdit(site);
                    }}
                    className="min-w-0 break-words rounded-sm text-left text-sm font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                  >
                    {site.name}
                  </button>
                  {site.isDefault && <Badge variant="primary">Principal</Badge>}
                  {site.active === false && (
                    <Badge variant="warning">Pausada por el plan</Badge>
                  )}
                </div>
                <div className="mt-0.5 text-[13px] text-muted-foreground xl:hidden">
                  <p>{SITE_TYPE_LABEL[site.type]}</p>
                  {site.address && <p className="break-words">{site.address}</p>}
                  {site.phone && (
                    <p className="id-text break-words">{site.phone}</p>
                  )}
                </div>
              </TableCell>
              <TableCell className={DESKTOP_ONLY}>
                {SITE_TYPE_LABEL[site.type]}
              </TableCell>
              <TableCell className={cn(DESKTOP_ONLY, "break-words")}>
                {site.address}
              </TableCell>
              <TableCell className={cn(DESKTOP_ONLY, "id-text whitespace-nowrap")}>
                {site.phone}
              </TableCell>
              <TableCell>
                {site.type === "WAREHOUSE" ? (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground">
                      —
                    </span>
                    <span className="sr-only">
                      Las bodegas no manejan cajas
                    </span>
                  </>
                ) : (
                  <SiteCashRegisters
                    site={site}
                    readOnly={site.active === false || site.operational === false}
                    inCell
                    {...registerProps(site)}
                  />
                )}
              </TableCell>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
