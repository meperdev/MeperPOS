"use client";

import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { api, type PosRequestScope } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import type { Sale, PaginatedResponse, CartItem, SaleFilters } from "@/types";
import { invalidateAfterWrite } from "./invalidateAfterWrite";
import { PRODUCT_STOCK_QUERY_KEY } from "./useProductStock";

export function useSales(params?: SaleFilters) {
  return useQuery({
    queryKey: ["sales", params],
    queryFn: () =>
      api
        .get<PaginatedResponse<Sale>>(
          "/sales",
          params as Record<string, unknown> | undefined,
        )
        .then(
        (res) => res.data
      ),
    // A fitted table size changes the key right after mount; showing the rows we
    // already have keeps the list mounted so it can be re-measured in place.
    placeholderData: keepPreviousData,
  });
}

export function useSale(id: string) {
  return useQuery({
    queryKey: ["sale", id],
    queryFn: () =>
      api.get<Sale>(`/sales/${id}`).then((res) => res.data),
    enabled: !!id,
  });
}

export function useSaleByNumber(saleNumber: number) {
  return useQuery({
    queryKey: ["sale", "number", saleNumber],
    queryFn: () =>
      api.get<Sale>(`/sales/number/${saleNumber}`).then((res) => res.data),
    enabled: !!saleNumber,
  });
}

/** Where the till is charging: the site, and the register of that site. */
export interface CreateSaleCheckout {
  /**
   * The site the till is charging at: sent only when a site is active (T3g),
   * and it stays out of the idempotency signature so a retried attempt keeps
   * its pinned `requestKey`.
   */
  checkoutLocationId?: string;
  /**
   * The register of that site the till charges at (S13): sent only when the
   * POS picked one, under the same retry rule.
   */
  checkoutCashRegisterId?: string;
}

/**
 * Records a sale. `posScope` binds the request to the user and tenant the till
 * was rendered for, so a session rotated by another tab cannot charge under a
 * different organization; callers outside the POS pass nothing. `checkout`
 * names the site and register the till charges at, each only when picked.
 */
export function useCreateSale(
  posScope?: PosRequestScope,
  checkout?: CreateSaleCheckout,
) {
  const checkoutLocationId = checkout?.checkoutLocationId;
  const checkoutCashRegisterId = checkout?.checkoutCashRegisterId;
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: {
      customerId?: string;
      items: Array<
        Pick<CartItem, "productId" | "quantity" | "discountAmount"> & {
          /** Deliberate, authorized price override; never echo the catalog price here. */
          unitPrice?: number;
          /** Confirmed catalog price; the server rejects a mismatch instead of overriding. */
          expectedUnitPrice?: number;
        }
      >;
      discountAmount?: number;
      payments?: Array<{
        method: "CASH" | "CARD" | "TRANSFER";
        amount: number;
      }>;
      // SEC-014 idempotency key. The caller pins one per checkout intent and
      // reuses it while the outcome is uncertain, so a retried request that the
      // server already persisted replays that sale instead of selling twice.
      // Optional: a caller without an intent still posts a plain sale.
      requestKey?: string;
    }) => {
      const body = {
        ...data,
        ...(checkoutLocationId ? { locationId: checkoutLocationId } : {}),
        ...(checkoutCashRegisterId
          ? { cashRegisterId: checkoutCashRegisterId }
          : {}),
      };
      // No config at all outside the POS: the plain call stays byte-identical.
      return (
        posScope
          ? api.post<Sale>("/sales", body, { posScope })
          : api.post<Sale>("/sales", body)
      ).then((res) => res.data);
    },
    onSuccess: () => {
      // Payment confirmed: the one haptic that confirms money moved (S4.2).
      // It lives here, not in the POS page, so every sale path feels the same.
      haptic("success");
      queryClient.invalidateQueries({ queryKey: ["sales"] });
      invalidateAfterWrite(queryClient, { queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      invalidateAfterWrite(queryClient, { queryKey: PRODUCT_STOCK_QUERY_KEY });
    },
  });
}

export function useUpdateSaleStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      api.put<Sale>(`/sales/${id}`, { status }).then((res) => res.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sales"] });
      invalidateAfterWrite(queryClient, { queryKey: ["products"] });
      invalidateAfterWrite(queryClient, { queryKey: PRODUCT_STOCK_QUERY_KEY });
    },
  });
}
