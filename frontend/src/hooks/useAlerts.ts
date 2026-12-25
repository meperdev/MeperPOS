"use client";

import { useCallback, useEffect } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api";

/** Written after marking, so the other tabs ask again. It holds no mark. */
const READ_SIGNAL = "meperpos:alerts-read-signal";

function tellOtherTabs(): void {
  try {
    window.localStorage.setItem(READ_SIGNAL, String(Date.now()));
  } catch {
    // Without storage they catch up at their next question.
  }
}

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
  /** Whether this user has read it; absent when the server could not tell. */
  unread?: boolean;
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
  /**
   * Stores what the person saw of these notices; read ones are skipped. A mark
   * that cannot be saved is undone and `onFailure` is told.
   */
  markAsRead: (notices: AppAlert[], onFailure?: () => void) => void;
}

const NO_ALERTS: AppAlert[] = [];
const NO_CATEGORIES: AlertCategory[] = [];

/** The same limit as the server's `alerts.dto.ts`. */
const MEMBERS_MAX = 2000;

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
  const queryKey = ["alerts", organizationId ?? "none"];
  const client = useQueryClient();

  const query = useQuery({
    queryKey,
    queryFn: async () => {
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

  /** Flips the read state of exactly what was seen, on screen. */
  const show = (seen: AppAlert[], unread: boolean) =>
    client.setQueryData<typeof query.data>(queryKey, (answer) =>
      answer && {
        ...answer,
        alerts: answer.alerts.map((notice) =>
          seen.some(
            (one) => one.id === notice.id && one.revision === notice.revision,
          )
            ? { ...notice, unread }
            : notice,
        ),
      },
    );

  const { mutate } = useMutation({
    mutationFn: ({ seen }: { seen: AppAlert[]; onFailure?: () => void }) =>
      api.post("/alerts/read", {
        notices: seen.map(({ id, revision, members }) => ({
          id,
          revision,
          // Too many for one request: the server compares the revision then.
          members: members && members.length <= MEMBERS_MAX ? members : undefined,
        })),
      }),
    onMutate: async ({ seen }) => {
      // An answer already on its way predates the mark.
      await client.cancelQueries({ queryKey, exact: true });
      show(seen, false);
    },
    onSuccess: tellOtherTabs,
    onError: (_error, { seen, onFailure }) => {
      show(seen, true);
      onFailure?.();
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey, exact: true });
    },
  });

  const markAsRead = useCallback(
    (notices: AppAlert[], onFailure?: () => void) => {
      const seen = notices.filter((notice) => notice.unread === true);
      if (seen.length > 0) mutate({ seen, onFailure });
    },
    [mutate],
  );

  useEffect(() => {
    const onStorage = ({ key }: StorageEvent) => {
      if (key !== READ_SIGNAL) return;
      void client.invalidateQueries({ queryKey: ["alerts"] });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [client]);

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
    markAsRead,
  };
}
