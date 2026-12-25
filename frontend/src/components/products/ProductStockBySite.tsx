"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { ErrorState } from "@/components/ui/ErrorState";
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/Table";
import { useAuth } from "@/contexts/AuthContext";
import { hasAnyRole } from "@/lib/auth";
import { cn } from "@/lib/utils";
import {
  useProductStockBySite,
  type ProductSiteStock,
} from "@/hooks/useProductStock";
import { StockAdjustmentModal } from "./StockAdjustmentModal";

interface Props {
  productId: string;
  productName?: string;
  className?: string;
}

const TYPE_LABEL = { STORE: "Sucursal", WAREHOUSE: "Bodega" } as const;

// The table has no box of its own: its edges sit on the section's keyline.
const EDGE_CELL = "first:pl-0 last:pr-0";

/** A site's name, with the principal mark or what kind of site it is. */
function SiteName({ site }: { site: ProductSiteStock }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="font-medium text-foreground">{site.name}</span>
      {site.isDefault ? (
        <Badge variant="primary">Principal</Badge>
      ) : (
        <span className="text-xs text-muted-foreground">
          {TYPE_LABEL[site.type]}
        </span>
      )}
    </span>
  );
}

/**
 * T22 — where this product's units actually are.
 *
 * The aggregate the product row carries cannot say which site holds the stock,
 * so the editor lists every site the caller may read, with that site's units,
 * its reservations and what can still leave. A site without a ledger row reads
 * as zero rather than disappearing: "no stock" is information too.
 *
 * "Ajustar existencias" is offered to the roles that may edit stock (the same
 * ones the product edit admits) and moves one site through the adjustment
 * dialog. Read-only visitors still see the numbers.
 */
export function ProductStockBySite({ productId, productName, className }: Props) {
  const { user } = useAuth();
  const canAdjust = hasAnyRole(user?.role, ["ADMIN"]);
  const { data, isLoading, isError, refetch } = useProductStockBySite(productId);
  const [isAdjusting, setIsAdjusting] = useState(false);
  const sites = data ?? [];
  // Units, not money: the sum of the rows shown, so it matches them after an
  // adjustment. With one site it would only repeat its row.
  const total =
    sites.length > 1
      ? sites.reduce(
          (sum, site) => ({
            stock: sum.stock + site.stock,
            reserved: sum.reserved + site.reservedStock,
            available: sum.available + site.availableStock,
          }),
          { stock: 0, reserved: 0, available: 0 },
        )
      : null;

  return (
    <div
      role="group"
      aria-label="Existencias por sede"
      className={cn("min-w-0 space-y-3 border-t border-border/60 pt-4", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">
          Existencias por sede
        </h3>
        {canAdjust && sites.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setIsAdjusting(true)}
          >
            Ajustar existencias
          </Button>
        )}
      </div>

      {isLoading ? (
        <p role="status" className="text-[13px] text-muted-foreground">
          Cargando existencias…
        </p>
      ) : isError ? (
        <ErrorState
          message="No se pudieron cargar las existencias."
          retryLabel="Reintentar"
          onRetry={() => void refetch()}
          className="min-h-0 border-0 bg-transparent py-4 shadow-none"
        />
      ) : sites.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          No tienes sedes asignadas.
        </p>
      ) : (
        <div className="@container">
          <div className="hidden @md:block">
            <Table>
              <TableHeader>
                <TableRow className="bg-transparent">
                  <TableCell as="th" className={EDGE_CELL}>
                    Sede
                  </TableCell>
                  <TableCell as="th" numeric className={EDGE_CELL}>
                    Existencia
                  </TableCell>
                  <TableCell as="th" numeric className={EDGE_CELL}>
                    Reservado
                  </TableCell>
                  <TableCell as="th" numeric className={EDGE_CELL}>
                    Disponible
                  </TableCell>
                </TableRow>
              </TableHeader>
              <tbody>
                {sites.map((site) => (
                  <TableRow
                    key={site.locationId}
                    className="hover:bg-transparent"
                  >
                    <TableCell className={EDGE_CELL}>
                      <SiteName site={site} />
                    </TableCell>
                    <TableCell
                      numeric
                      className={cn(EDGE_CELL, "whitespace-nowrap text-foreground")}
                    >
                      {site.stock} uds.
                    </TableCell>
                    <TableCell
                      numeric
                      className={cn(EDGE_CELL, "text-muted-foreground")}
                    >
                      {site.reservedStock}
                    </TableCell>
                    <TableCell
                      numeric
                      className={cn(EDGE_CELL, "font-semibold text-foreground")}
                    >
                      {site.availableStock}
                    </TableCell>
                  </TableRow>
                ))}
              </tbody>
              {total && (
                <tfoot className="border-t border-border font-semibold text-foreground">
                  <TableRow className="hover:bg-transparent">
                    <TableCell className={EDGE_CELL}>Total</TableCell>
                    <TableCell numeric className={cn(EDGE_CELL, "whitespace-nowrap")}>
                      {total.stock} uds.
                    </TableCell>
                    <TableCell numeric className={EDGE_CELL}>
                      {total.reserved}
                    </TableCell>
                    <TableCell numeric className={EDGE_CELL}>
                      {total.available}
                    </TableCell>
                  </TableRow>
                </tfoot>
              )}
            </Table>
          </div>

          <ul
            data-testid="site-stock-list"
            className="divide-y divide-border/60 @md:hidden"
          >
            {sites.map((site) => (
              <li key={site.locationId} className="space-y-2 py-3 text-sm first:pt-0 last:pb-0">
                <SiteName site={site} />
                <dl className="grid grid-cols-3 gap-x-4 text-[13px] tabular-nums">
                  <div>
                    <dt className="text-muted-foreground">Existencia</dt>
                    <dd className="text-foreground">{site.stock} uds.</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Reservado</dt>
                    <dd className="text-muted-foreground">{site.reservedStock}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Disponible</dt>
                    <dd className="font-semibold text-foreground">
                      {site.availableStock}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          {total && (
            <p
              data-testid="site-stock-total"
              className="mt-3 flex items-center justify-between border-t border-border pt-3 text-[13px] font-semibold tabular-nums text-foreground @md:hidden"
            >
              <span>Total</span>
              <span>
                {total.stock} uds. · {total.available} disponibles
              </span>
            </p>
          )}
        </div>
      )}

      <StockAdjustmentModal
        isOpen={isAdjusting}
        onClose={() => setIsAdjusting(false)}
        productId={productId}
        productName={productName}
        sites={sites}
      />
    </div>
  );
}
