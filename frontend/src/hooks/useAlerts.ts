"use client";

import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { followAnswer, seenKey } from "@/components/alerts/read-notices";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api";

export type AlertSeverity = "critical" | "warning" | "info";
export const ALERT_CATEGORIES = [
  "billing",
  "limits",
  "stock",
  "loans",
  "tasks",
] as const;
export type AlertCategory = (typeof ALERT_CATEGORIES)[number];

export interface AppAlert {
  /** Stable identity of the condition. */
  id: string;
  category: AlertCategory;
  severity: AlertSeverity;
  title: string;
  detail: string;
  href: string;
  /**
   * Fingerprint of the facts behind the alert. A different revision means the
   * condition changed (a new product at its minimum, a new overdue loan), which
   * is what makes the bell ring again without inventing a new alert id.
   */
  revision: string;
  /** The ids behind a notice that stands for a set, such as low stock. */
  members?: string[];
}

/**
 * What the bell and the notifications page need. An empty `alerts` is an
 * all-clear only when `isAnswered`, nothing is `unavailable` and the session has
 * a scope to ask for.
 */
export interface AlertsFeed {
  alerts: AppAlert[];
  /** Categories the server could not read for the answer being shown. */
  unavailable: AlertCategory[];
  isError: boolean;
  isAnswered: boolean;
  hasScope: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

const NO_ALERTS: AppAlert[] = [];
const NO_CATEGORIES: AlertCategory[] = [];

/**
 * The alert feed is owned by the backend.
 *
 * The client used to derive it from four separate queries plus a role check, and
 * dropped the whole list whenever the session carried no organization object.
 * Now one tenant-scoped request answers it, visibility is decided on the server,
 * and the hook only asks again while the app is open.
 */
export function useAlerts(options: { askOnMount?: boolean } = {}): AlertsFeed {
  const { user } = useAuth();

  // The payload is tenant-scoped, so the cache key must be too: after an
  // in-session organization switch the bell stays mounted, and a constant key
  // would keep serving the previous organization's alerts until the next refetch.
  // Without an organization scope there is nothing to ask for, so the query stays
  // disabled instead of sharing one fallback key across tenants.
  const organizationId = user?.organizationId;
  const enabled = Boolean(organizationId);

  const query = useQuery({
    queryKey: ["alerts", organizationId ?? "none"],
    queryFn: async ({ signal }) => {
      const res = await api.get<AppAlert[]>("/alerts");
      // A 200 with an unexpected body (a proxy page) is a failure, not a feed.
      if (!Array.isArray(res.data)) {
        throw new Error("Unexpected alerts response");
      }
      const named = String(
        res.headers?.["x-alerts-unavailable"] ?? "",
      ).split(",");
      const unavailable = ALERT_CATEGORIES.filter((category) =>
        named.includes(category),
      );
      // An answer a newer request replaced is old news: it changes no mark.
      if (!signal.aborted) {
        followAnswer(
          seenKey(user?.id, organizationId),
          res.data,
          unavailable,
        );
      }
      return { alerts: res.data, unavailable };
    },
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnMount: options.askOnMount ? "always" : true,
    refetchOnWindowFocus: "always",
  });

  const { refetch: ask } = query;
  // `refetch` ignores `enabled`, so the missing scope is checked here too.
  const refetch = useCallback(
    () => (enabled ? ask() : Promise.resolve()),
    [enabled, ask],
  );

  // A retained payload (react-query keeps the last data on a later error) keeps
  // being shown; only a failure with nothing to show surfaces as an error.
  return {
    alerts: query.data?.alerts ?? NO_ALERTS,
    unavailable: query.data?.unavailable ?? NO_CATEGORIES,
    isError: query.isError,
    isAnswered: query.data !== undefined,
    hasScope: enabled,
    isFetching: query.isFetching,
    refetch,
  };
}
