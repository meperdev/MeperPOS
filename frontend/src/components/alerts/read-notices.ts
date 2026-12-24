import type { AppAlert } from "@/hooks/useAlerts";

/**
 * How a feed reads: the server says what this user has read. A notice without
 * that answer is neither read nor unread.
 */
export function readNotices(alerts: AppAlert[]) {
  const unread = alerts.filter((notice) => notice.unread === true);
  return {
    /** Unread first; the server's order within each group. */
    ordered: [...unread, ...alerts.filter((notice) => notice.unread !== true)],
    unread,
    marksUnknown: alerts.some((notice) => notice.unread === undefined),
  };
}
