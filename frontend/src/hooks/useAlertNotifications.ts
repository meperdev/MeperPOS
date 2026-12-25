"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import type { AlertCategory } from "@/hooks/useAlerts";
import { api } from "@/lib/api";

export type StockAlertEventKind =
  | "OPENED"
  | "RESOLVED"
  | "NOTIFIED"
  | "FAILED"
  | "SKIPPED";

export interface StockAlertHistoryItem {
  id: string;
  product: { id: string; name: string; sku: string };
  episode: number;
  kind: StockAlertEventKind;
  failureReason: string | null;
  createdAt: string;
}

export interface StockAlertHistoryPage {
  data: StockAlertHistoryItem[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

/**
 * The stock-alert notification history: one row per episode transition, newest
 * first. Read-only and tenant-scoped on the server.
 */
/** The request path for one page of history, query string included. */
export function historyPath(params: {
  page: number;
  limit: number;
  kind?: StockAlertEventKind;
}): string {
  const query = new URLSearchParams({
    page: String(params.page),
    limit: String(params.limit),
  });
  if (params.kind) query.set("kind", params.kind);
  return `/alerts/notifications?${query.toString()}`;
}

export function useAlertNotifications(
  params: {
    page: number;
    limit: number;
    kind?: StockAlertEventKind;
  },
  enabled = true,
) {
  const { user } = useAuth();

  // The rows are tenant-scoped, so the cache key must be too: the page can be
  // remounted after an in-session organization switch without a full reload.
  // Without an organization scope there is nothing to ask for, so the query
  // stays disabled instead of sharing one fallback key across tenants.
  const organizationId = user?.organizationId;

  return useQuery({
    queryKey: [
      "alerts",
      "notifications",
      organizationId ?? "none",
      params,
    ],
    // The query string is built here, in the URL, so the filter and the page
    // cannot depend on how any HTTP client treats a second argument.
    queryFn: () =>
      api
        .get<StockAlertHistoryPage>(historyPath(params))
        .then((res) => res.data),
    enabled: enabled && Boolean(organizationId),
    placeholderData: keepPreviousData,
    // Events are written by the server's scan, so a cached page is never trusted
    // when the page is opened or the tab comes back.
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
}

/** One item behind the bell, from when it appeared to when it was solved. */
export interface AlertRecordItem {
  id: string;
  category: AlertCategory;
  title: string;
  detail: string;
  href: string;
  openedAt: string;
  resolvedAt: string | null;
}

export interface AlertRecordPage {
  data: AlertRecordItem[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    /** Since when the history is recorded; null before the first review. */
    since: string | null;
  };
}

interface AlertHistoryParams {
  page: number;
  limit: number;
  category?: AlertCategory;
}

/** The history of every kind of notice this role sees, newest first. */
export function useAlertHistory(params: AlertHistoryParams, enabled = true) {
  const { user } = useAuth();
  const organizationId = user?.organizationId;

  return useQuery({
    queryKey: ["alerts", "history", organizationId ?? "none", params],
    queryFn: () => {
      const query = new URLSearchParams({
        page: String(params.page),
        limit: String(params.limit),
      });
      if (params.category) query.set("category", params.category);
      return api
        .get<AlertRecordPage>(`/alerts/history?${query.toString()}`)
        .then((res) => res.data);
    },
    enabled: enabled && Boolean(organizationId),
    placeholderData: keepPreviousData,
    // Records are written by the server's review, so a cached page is never
    // trusted when the page is opened or the tab comes back.
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
}
