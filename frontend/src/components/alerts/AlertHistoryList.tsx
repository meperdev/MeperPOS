"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";
import type { StockAlertHistoryItem } from "@/hooks/useAlertNotifications";
import {
  ALERT_EVENT_KIND_META,
  alertProductHref,
  describeFailureReason,
  formatAlertTime,
  groupAlertEventsByDay,
} from "./alert-history";

/**
 * The notification history as a day list: one hairline card, a quiet band per
 * day, and one row per episode transition. A row is icon, a sentence saying what
 * happened to which product, the identifiers behind it, the hour, and — only
 * when a message was sent — a 6px dot.
 */
export function AlertHistoryList({
  items,
  className,
}: {
  items: StockAlertHistoryItem[];
  className?: string;
}) {
  const groups = groupAlertEventsByDay(items);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs",
        className,
      )}
    >
      {groups.map((group) => {
        const headingId = `alert-day-${group.key}`;

        return (
          <section
            key={group.key}
            aria-labelledby={headingId}
            className="border-t border-border/60 first:border-t-0"
          >
            <div className="flex items-baseline justify-between gap-3 border-b border-border/60 bg-muted/35 px-4 py-2">
              <h3
                id={headingId}
                className="min-w-0 truncate text-[13px] font-medium text-muted-foreground"
              >
                {group.label}
              </h3>
              <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">
                {group.items.length}
              </span>
            </div>
            <ul className="divide-y divide-border/60">
              {group.items.map((item) => (
                <AlertHistoryRow key={item.id} item={item} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function AlertHistoryRow({ item }: { item: StockAlertHistoryItem }) {
  const meta = ALERT_EVENT_KIND_META[item.kind];
  const Icon = meta.icon;
  const [before, after] = meta.sentence;

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />

      <div className="min-w-0 flex-1">
        <p className="break-words text-[13px] text-foreground">
          {before}
          <Link
            href={alertProductHref(item.kind)}
            aria-label={`${item.product.name} en inventario`}
            className="break-words rounded-sm font-medium underline-offset-2 transition-colors duration-150 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            {item.product.name}
          </Link>
          {after}
        </p>
        <p className="mt-0.5 break-words text-[13px] text-muted-foreground">
          <span className="id-text tabular-nums">{item.product.sku}</span>
          {item.failureReason ? (
            <span> · {describeFailureReason(item.failureReason)}</span>
          ) : null}
        </p>
      </div>

      <div className="flex shrink-0 flex-col items-end gap-1">
        <time
          dateTime={item.createdAt}
          className="text-[13px] text-muted-foreground"
        >
          {formatAlertTime(item.createdAt)}
        </time>
        {/* The sentence already says the outcome; the dot only makes a
            delivered one findable at a glance. */}
        <span data-outcome={meta.tone ?? "none"}>
          {meta.tone ? (
            <span
              aria-hidden="true"
              className="block h-1.5 w-1.5 rounded-full bg-success"
            />
          ) : null}
        </span>
      </div>
    </li>
  );
}
