import {
  CircleSlash,
  PackageCheck,
  PackageMinus,
  Send,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { LOCALE, TIMEZONE } from "@/lib/constants";
import {
  formatCalendarDayShort,
  getBogotaDateInputValue,
  shiftDateInputValue,
} from "@/lib/utils";
import type {
  StockAlertEventKind,
  StockAlertHistoryItem,
} from "@/hooks/useAlertNotifications";

export interface AlertEventKindMeta {
  /** The 16px glyph that leads the row. */
  icon: LucideIcon;
  /** What happened, written before and after the product's name. */
  sentence: readonly [before: string, after: string];
  /**
   * The dot of a delivered message. No other kind has one: on a failed or
   * skipped row an orange dot read as "unread".
   */
  tone?: "success";
}

/**
 * What each kind looks like in the list.
 */
export const ALERT_EVENT_KIND_META: Record<
  StockAlertEventKind,
  AlertEventKindMeta
> = {
  OPENED: { icon: PackageMinus, sentence: ["", " quedó con stock bajo"] },
  RESOLVED: { icon: PackageCheck, sentence: ["", " ya no tiene stock bajo"] },
  NOTIFIED: {
    icon: Send,
    sentence: ["Se envió por WhatsApp el aviso de ", ""],
    tone: "success",
  },
  FAILED: {
    icon: TriangleAlert,
    sentence: ["No se pudo enviar por WhatsApp el aviso de ", ""],
  },
  SKIPPED: {
    icon: CircleSlash,
    sentence: ["No se envió por WhatsApp el aviso de ", ""],
  },
};

/**
 * The fixed provider codes, written for the person reading the history. An
 * unknown code falls through unchanged so a new one is never hidden.
 */
const FAILURE_REASON_LABELS: Record<string, string> = {
  no_recipient: "Sin destinatario",
  provider_rejected: "Rechazado por el proveedor",
  send_failed: "Error de envío",
};

export function describeFailureReason(reason: string): string {
  return FAILURE_REASON_LABELS[reason] ?? reason;
}

/**
 * Where a row's product opens. Every entry here is a stock episode, and the
 * catalog's only server-side filter is the low-stock set; a resolved episode is
 * back above its minimum, so that row opens the catalog unfiltered rather than
 * jumping to a filter that would hide exactly the product the reader followed.
 */
export function alertProductHref(kind: StockAlertEventKind): string {
  return kind === "RESOLVED" ? "/inventory" : "/inventory?filter=lowStock";
}

export interface AlertHistoryDayGroup<Item = StockAlertHistoryItem> {
  /** Bogotá calendar day, `YYYY-MM-DD`. */
  key: string;
  /** "Hoy", "Ayer", or the full date for anything older. */
  label: string;
  items: Item[];
}

const timeFormatter = new Intl.DateTimeFormat(LOCALE, {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: TIMEZONE,
});

/** Bogotá time on the app's 12 hour clock: "1:25 p. m.". */
export function formatAlertTime(value: string): string {
  return timeFormatter.format(new Date(value)).replace(/[\u00a0\u202f]/g, " ");
}

/** The same clock with its Bogotá day: "2 dic 2026, 4:21 p. m.". */
export function formatAlertDateTime(value: string): string {
  const day = formatCalendarDayShort(getBogotaDateInputValue(new Date(value)));
  return `${day}, ${formatAlertTime(value)}`;
}

const dayLabelFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: TIMEZONE,
});

function dayLabel(key: string, today: string, yesterday: string): string {
  if (key === today) return "Hoy";
  if (key === yesterday) return "Ayer";
  // Noon UTC keeps the formatter on the intended Bogotá day for every month.
  return dayLabelFormatter.format(new Date(`${key}T12:00:00.000Z`));
}

/**
 * Splits one page of history into day blocks. The server already returns the
 * newest row first, so insertion order is the reading order: today's block
 * first, then yesterday's, then each older day. Days are the Bogotá ones the
 * rest of the app uses, not the UTC days the timestamps arrive in.
 */
export function groupByDay<Item>(
  items: readonly Item[],
  dateOf: (item: Item) => string,
  now: Date = new Date(),
): AlertHistoryDayGroup<Item>[] {
  const today = getBogotaDateInputValue(now);
  const yesterday = shiftDateInputValue(today, -1);

  const groups = new Map<string, AlertHistoryDayGroup<Item>>();
  for (const item of items) {
    const key = getBogotaDateInputValue(new Date(dateOf(item)));
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
      continue;
    }
    groups.set(key, {
      key,
      label: dayLabel(key, today, yesterday),
      items: [item],
    });
  }

  return [...groups.values()];
}

/** The WhatsApp deliveries, by the day of each transition. */
export function groupAlertEventsByDay(
  items: readonly StockAlertHistoryItem[],
  now: Date = new Date(),
): AlertHistoryDayGroup[] {
  return groupByDay(items, (item) => item.createdAt, now);
}
