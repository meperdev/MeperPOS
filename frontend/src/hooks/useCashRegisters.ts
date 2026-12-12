"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { CashRegister } from "@/types";

/** Every register surface (S13) reads and invalidates this key. */
export const CASH_REGISTERS_QUERY_KEY = ["cash-registers"] as const;
/** The billing usage bars count registers; a mutation moves them too. */
const PLAN_LIMITS_QUERY_KEY = ["plan-limits"] as const;

export interface CreateCashRegisterPayload {
  name: string;
  /** The site the register belongs to (S13). */
  locationId: string;
  isDefault?: boolean;
}

export interface UpdateCashRegisterPayload {
  id: string;
  data: {
    name?: string;
    locationId?: string;
    isDefault?: boolean;
    active?: boolean;
  };
}

/** A register mutation moves the register lists and the billing usage counts. */
function invalidateCashRegisterQueries(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: CASH_REGISTERS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: PLAN_LIMITS_QUERY_KEY });
}

/** The registers of the organization, or only those of one site. */
export function useCashRegisters(locationId?: string) {
  return useQuery({
    queryKey: [...CASH_REGISTERS_QUERY_KEY, locationId ?? "all"],
    queryFn: () =>
      api
        .get<CashRegister[]>("/cash-registers", locationId ? { locationId } : undefined)
        .then(({ data }) => data),
  });
}

export function useCreateCashRegister() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: CreateCashRegisterPayload) =>
      api.post<CashRegister>("/cash-registers", payload).then((res) => res.data),
    onSuccess: () => invalidateCashRegisterQueries(queryClient),
  });
}

export function useUpdateCashRegister() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: UpdateCashRegisterPayload) =>
      api
        .put<CashRegister>(`/cash-registers/${encodeURIComponent(id)}`, data)
        .then((res) => res.data),
    onSuccess: () => invalidateCashRegisterQueries(queryClient),
  });
}
