"use client";

import { useTopSellingProducts } from "@/hooks/useReports";
import { ErrorState } from "@/components/ui/ErrorState";
import { formatCurrency } from "@/lib/utils";

/** The endpoint caps at five; the card never asks for more than it renders. */
const TOP_PRODUCTS_LIMIT = 5;

/**
 * Ranked list of the best-selling products for the selected window. The
 * `top-selling` endpoint returns no image, so this renders a text-only ranking:
 * rank, product name, units sold and the sales amount the server orders by.
 */
export function TopProductsCard({
  startDate,
  endDate,
  siteId,
}: {
  startDate: string;
  endDate: string;
  /** Only the requested site's ranking, when the dashboard is read for one. */
  siteId?: string;
}) {
  const { data, isLoading, isError, refetch } = useTopSellingProducts(
    startDate,
    endDate,
    TOP_PRODUCTS_LIMIT,
    siteId,
  );
  const products = (data?.data ?? []).slice(0, TOP_PRODUCTS_LIMIT);

  return (
    <div
      data-testid="top-products-card"
      className="flex h-full min-h-0 flex-col"
    >
      <p className="text-sm font-semibold tracking-tight text-foreground">
        Productos más vendidos
      </p>

      {isLoading ? (
        <div className="mt-3 space-y-1.5" aria-busy="true" data-testid="top-products-skeleton">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="h-6 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : isError ? (
        <ErrorState
          className="mt-3 min-h-0 border-0 py-4 shadow-none"
          message="No pudimos cargar los productos más vendidos."
          retryLabel="Reintentar"
          onRetry={() => refetch()}
        />
      ) : products.length === 0 ? (
        <p className="mt-3 text-[13px] text-muted-foreground">
          Sin ventas en el período
        </p>
      ) : (
        <ol className="mt-3 min-h-0 flex-1 space-y-1 overflow-hidden">
          {products.map((product, index) => (
            <li
              key={product.productId}
              data-testid="top-product-row"
              className="flex items-center gap-2 py-1 text-sm"
            >
              <span
                data-testid="top-product-rank"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/50 text-xs font-semibold text-muted-foreground tabular-nums"
              >
                {index + 1}
              </span>
              <span
                className="min-w-0 flex-1 truncate font-medium text-foreground"
                title={product.productName}
              >
                {product.productName}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                <span data-testid="top-product-quantity">{product.quantity}</span> und.
              </span>
              <span
                data-testid="top-product-total"
                className="shrink-0 text-sm font-semibold text-foreground tabular-nums"
              >
                {formatCurrency(product.total)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
