"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthContext";
import type { AlertCategory, AppAlert } from "@/hooks/useAlerts";

const SEEN_PREFIX = "meperpos:alerts-seen:";
/** `storage` only reaches the other tabs; this reaches this one. */
const SEEN_EVENT = "meperpos:alerts-seen-changed";

/**
 * The read ledger: what of each notice was read. A notice that stands for a set
 * keeps the ids read and is unread when another joins; any other is unread when
 * its revision changes. The category is kept so that a solved notice can be told
 * apart from one whose source could not be read.
 */
type Marks = Record<
  string,
  { revision: string; category: AlertCategory; members?: string[] }
>;

/** Values storage refused to hold; they last as long as the tab. */
const unsaved = new Map<string, string>();

/** Read marks belong to one user in one organization on this browser. */
export function seenKey(
  userId: string | undefined,
  organizationId: string | null | undefined,
): string {
  return `${SEEN_PREFIX}${userId}:${organizationId}`;
}

function readRaw(key: string): string {
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function parse(raw: string): Marks {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Marks).filter(
        ([, mark]) => typeof mark?.revision === "string",
      ),
    );
  } catch {
    return {};
  }
}

function save(key: string, marks: Marks): void {
  const raw = JSON.stringify(marks);
  try {
    window.localStorage.setItem(key, raw);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, raw);
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

/**
 * Every write starts from what is stored now, so two bells, a page and another
 * tab never overwrite each other's marks.
 */
function markRead(key: string, notices: AppAlert[]): void {
  const marks = parse(readRaw(key));
  for (const { id, revision, category, members } of notices) {
    marks[id] = { revision, category, members };
  }
  save(key, marks);
}

/**
 * Brings the marks up to date with what the server answered:
 *
 * - A notice missing from the answer was solved, so it is unread if it comes
 *   back. One whose category could not be read is not known to be solved.
 * - An id that left a set is forgotten, so it is news if it joins again.
 */
export function followAnswer(
  key: string,
  notices: AppAlert[],
  unavailable: AlertCategory[],
): void {
  const marks = parse(readRaw(key));
  const answered = new Map(notices.map((notice) => [notice.id, notice]));
  let changed = false;
  for (const [id, mark] of Object.entries(marks)) {
    const notice = answered.get(id);
    if (!notice) {
      if (unavailable.includes(mark.category)) continue;
      delete marks[id];
      changed = true;
    } else if (notice.members && mark.members) {
      const kept = mark.members.filter((member) =>
        notice.members?.includes(member),
      );
      if (kept.length === mark.members.length) continue;
      mark.members = kept;
      changed = true;
    }
  }
  if (changed) save(key, marks);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(SEEN_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(SEEN_EVENT, onChange);
  };
}

/** The read state shared by the bell and the notifications page. */
export function useReadNotices(alerts: AppAlert[]) {
  const { user } = useAuth();
  const key = seenKey(user?.id, user?.organizationId);
  // `null` on the server and during hydration: nothing is called unread there.
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(key),
    () => null,
  );
  const marks = useMemo(() => parse(raw ?? ""), [raw]);
  const isUnread = (notice: AppAlert) => {
    if (raw === null) return false;
    const mark = marks[notice.id];
    const read = mark?.members;
    if (notice.members && read) {
      return notice.members.some((member) => !read.includes(member));
    }
    return mark?.revision !== notice.revision;
  };
  const unread = alerts.filter(isUnread);
  const markAsRead = useCallback(
    (notices: AppAlert[]) => markRead(key, notices),
    [key],
  );

  return {
    /** Unread first; the server's order within each group. */
    ordered: [...unread, ...alerts.filter((notice) => !isUnread(notice))],
    unread,
    isUnread,
    markAsRead,
  };
}
