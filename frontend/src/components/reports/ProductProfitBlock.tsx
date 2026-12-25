"use client";

import { TrendingUp } from "lucide-react";
import { ErrorState } from "@/components/ui/ErrorState";
import { TableSkeleton } from "@/components/ui/TableSkeleton";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { getApiErrorMessage } from "@/lib/api";
import {
  formatReportMoney,
  formatReportPercent,
  safeDecimalNumber,
  topProductsByGrossProfit,
} from "@/lib/reportPresentation";
import { cn } from "@/lib/utils";
import type { FinancialProductMargin } from "@/types";
import { BlockNote } from "./QuerySection";
import { SectionShell } from "./SectionShell";

/**
 * The products that actually earned money, ranked by the gross profit the
 * server already computed for each one (not by revenue: a best-seller with a
 * thin margin is not the same answer).
 */
export function ProductProfitBlock({
  products,
  isLoading = false,
  error,
  onRetry,
  className,
}: {
  products: FinancialProductMargin[];
  isLoading?: boolean;
  /** The economic query that feeds the ranking failed: not an empty period. */
  error?: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  const rows = topProductsByGrossProfit(products);

  return (
    <SectionShell
      title="Ganancia por producto"
      icon={TrendingUp}
      className={className}
      bodyClassName="p-0"
    >
      {isLoading ? (
        <div aria-busy="true" className="p-4">
          <TableSkeleton
            rows={5}
            columns={4}
            label="Cargando ganancia por producto…"
            className="border-0 bg-transparent"
          />
        </div>
      ) : error ? (
        <div className="p-4">
          <ErrorState
            message={getApiErrorMessage(
              error,
              "No se pudo cargar la ganancia por producto",
            )}
            onRetry={onRetry}
            retryLabel="Reintentar"
            className="min-h-[120px]"
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="p-4">
          <BlockNote>Sin ganancia por producto en el período.</BlockNote>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableCell as="th" className="px-4 py-2">Producto</TableCell>
                <TableCell as="th" numeric className="hidden px-4 py-2 sm:table-cell">
                  Unidades
                </TableCell>
                <TableCell as="th" numeric className="hidden px-4 py-2 sm:table-cell">
                  Margen
                </TableCell>
                <TableCell as="th" numeric className="px-4 py-2">
                  Utilidad
                </TableCell>
              </TableRow>
            </TableHeader>
            <tbody>
              {rows.map((product) => {
                const profit = safeDecimalNumber(product.grossProfit);
                return (
                  <TableRow key={product.productId}>
                    <TableCell className="w-full max-w-0 px-4 py-2">
                      <span
                        className="block truncate text-sm font-medium text-foreground"
                        title={product.productName}
                      >
                        {product.productName}
                      </span>
                      <span className="block text-[13px] text-muted-foreground tabular-nums sm:hidden">
                        {`${product.quantity} ${product.quantity === 1 ? "unidad" : "unidades"} · Margen ${formatReportPercent(product.marginPercentage)}`}
                      </span>
                    </TableCell>
                    <TableCell
                      numeric
                      className="hidden px-4 py-2 text-sm text-muted-foreground sm:table-cell"
                    >
                      {product.quantity}
                    </TableCell>
                    <TableCell
                      numeric
                      className="hidden px-4 py-2 text-sm text-muted-foreground sm:table-cell"
                    >
                      {formatReportPercent(product.marginPercentage)}
                    </TableCell>
                    <TableCell
                      numeric
                      className={cn(
                        "whitespace-nowrap px-4 py-2 text-sm font-semibold",
                        profit >= 0 ? "text-success-text" : "text-danger-text",
                      )}
                    >
                      {formatReportMoney(product.grossProfit)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </tbody>
          </Table>
        </div>
      )}
    </SectionShell>
  );
}
