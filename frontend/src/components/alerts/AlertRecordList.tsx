"use client";

import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import type { AlertRecordItem } from "@/hooks/useAlertNotifications";
import { formatDateTime } from "@/lib/utils";
import { formatAlertTime, groupByDay } from "./alert-history";
import { CATEGORY_ICON, canEnter } from "./Notice";

/**
 * The history as a day list: one row per item behind the bell, saying how it
 * appeared, when, and whether it was solved.
 */
export function AlertRecordList({ items }: { items: AlertRecordItem[] }) {
  const { user } = useAuth();

  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs">
      {groupByDay(items, (item) => item.openedAt).map((group) => {
        const headingId = `record-day-${group.key}`;

        return (
          <section
            key={group.key}
            aria-labelledby={headingId}
            className="border-t border-border/60 first:border-t-0"
          >
            <h3
              id={headingId}
              className="border-b border-border/60 bg-muted/35 px-4 py-2 text-[13px] font-medium text-muted-foreground"
            >
              {group.label}
            </h3>
            <ul className="divide-y divide-border/60">
              {group.items.map((item) => (
                <li key={item.id} className="flex items-start gap-3 px-4 py-3">
                  <span className="mt-0.5 shrink-0 text-muted-foreground">
                    {CATEGORY_ICON[item.category]}
                  </span>
                  <div className="min-w-0 flex-1 break-words">
                    <p className="text-sm font-medium text-foreground">
                      {canEnter(user?.role, item.href) ? (
                        <Link
                          href={item.href}
                          className="rounded-sm underline-offset-2 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                        >
                          {item.title}
                        </Link>
                      ) : (
                        item.title
                      )}
                    </p>
                    <p className="text-[13px] text-muted-foreground">
                      {item.detail}
                    </p>
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] text-muted-foreground">
                      <span>
                        {"Apareció "}
                        <time dateTime={item.openedAt}>
                          {formatAlertTime(item.openedAt)}
                        </time>
                      </span>
                      {item.resolvedAt ? (
                        <span>
                          {"Resuelto "}
                          <time dateTime={item.resolvedAt}>
                            {formatDateTime(item.resolvedAt)}
                          </time>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full bg-warning"
                          />
                          Sigue pendiente
                        </span>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
