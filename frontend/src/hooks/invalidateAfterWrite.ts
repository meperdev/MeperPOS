import type { QueryClient, QueryFilters } from "@tanstack/react-query";

/**
 * Invalidates what a successful write made stale, cancelling pending reads
 * first. TanStack Query reuses a pending first load instead of restarting it,
 * and any pre-write response that lands later clears the invalidation.
 */
export function invalidateAfterWrite(
  queryClient: QueryClient,
  filters: QueryFilters,
) {
  void queryClient.cancelQueries(filters);
  void queryClient.invalidateQueries(filters);
}
