import type { LimitType } from '../plan-limits/plan-limits.constants';
import { LIMIT_LABELS } from './alerts.logic';
import type {
  AlertCategory,
  AlertSignals,
  AlertVisibility,
  OrgAlert,
} from './alerts.types';
import { cleanCatalogText, STOCK_ALERT_NAME_LIMIT } from './stock-alerts.logic';

/** One problem that exists right now, as its history record would be written. */
export interface AlertProblem {
  category: AlertCategory;
  /** The product, loan or task; the limit type; the billing state. */
  itemId: string;
  title: string;
  detail: string;
}

/** What one user has read of one notice. */
export interface ReadMark {
  alertId: string;
  revision: string;
  /** The ids read of a notice that stands for a set. */
  members: string[];
}

export const categoryOf = (alertId: string): AlertCategory =>
  alertId.split(':')[0] as AlertCategory;

export function visibleCategories(visible: AlertVisibility): AlertCategory[] {
  return [
    ...(visible.billing ? (['billing', 'limits'] as const) : []),
    ...(visible.stock ? (['stock'] as const) : []),
    ...(visible.operations ? (['loans', 'tasks'] as const) : []),
  ];
}

/**
 * A notice that stands for a set is news when an id outside the set read joins
 * it; any other when its revision changes.
 */
export function isUnread(
  notice: OrgAlert,
  mark: ReadMark | undefined,
): boolean {
  if (!mark) return true;
  // A mark without members: the set was too large to send, its revision stands.
  if (notice.members && mark.members.length > 0) {
    return notice.members.some((member) => !mark.members.includes(member));
  }
  return mark.revision !== notice.revision;
}

/**
 * What an answered feed does to read marks: a solved notice loses its mark,
 * unless its category could not be read, and an id that left a set is forgotten,
 * so it is news if it joins again.
 */
export function followFeed<Mark extends ReadMark>(
  marks: Mark[],
  feed: OrgAlert[],
  unavailable: ReadonlySet<AlertCategory>,
): { solved: Mark[]; trimmed: Array<{ mark: Mark; members: string[] }> } {
  const answered = new Map(feed.map((notice) => [notice.id, notice]));
  const solved: Mark[] = [];
  const trimmed: Array<{ mark: Mark; members: string[] }> = [];
  for (const mark of marks) {
    const notice = answered.get(mark.alertId);
    if (!notice) {
      if (!unavailable.has(categoryOf(mark.alertId))) solved.push(mark);
    } else if (notice.members) {
      const members = mark.members.filter((member) =>
        notice.members?.includes(member),
      );
      if (members.length < mark.members.length) {
        if (members.length === 0) solved.push(mark);
        else trimmed.push({ mark, members });
      }
    }
  }
  return { solved, trimmed };
}

const BILLING_TEXT: Record<string, { title: string; detail: string }> = {
  suspended: {
    title: 'Organización suspendida',
    detail: 'Solo se podían consultar datos.',
  },
  'past-due': {
    title: 'Suscripción vencida',
    detail: 'El pago estaba pendiente.',
  },
  trial: {
    title: 'Periodo de prueba',
    detail: 'La organización estaba en prueba.',
  },
};

const longDay = new Intl.DateTimeFormat('es-CO', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/**
 * Every item behind the bell, one by one. The text says how the item appeared
 * and never carries customer data, so no loan reason, counterparty or task title.
 */
export function problemsOf(
  signals: AlertSignals,
  feed: OrgAlert[],
): AlertProblem[] {
  const problems: AlertProblem[] = [];
  for (const notice of feed) {
    const [category, item] = notice.id.split(':');
    if (category === 'billing') {
      problems.push({ category, itemId: item, ...BILLING_TEXT[item] });
    } else if (category === 'limits') {
      const limit = signals.limits.find((row) => row.type === item);
      problems.push({
        category,
        itemId: item,
        title: `Límite de ${LIMIT_LABELS[item as LimitType]} del plan`,
        detail: `Apareció con ${limit?.current} de ${limit?.limit} en uso.`,
      });
    }
  }
  for (const product of signals.lowStock) {
    problems.push({
      category: 'stock',
      itemId: product.id,
      title: cleanCatalogText(product.name, STOCK_ALERT_NAME_LIMIT),
      detail: product.stock === 0 ? 'Quedó agotado.' : 'Quedó con stock bajo.',
    });
  }
  for (const loan of signals.overdueLoans) {
    problems.push({
      category: 'loans',
      itemId: loan.id,
      title: 'Préstamo vencido',
      detail: `Vencía el ${longDay.format(loan.dueAt)}.`,
    });
  }
  for (const task of signals.overdueTasks) {
    problems.push({
      category: 'tasks',
      itemId: task.id,
      title: 'Tarea vencida',
      detail: 'Tenía la fecha límite pasada.',
    });
  }
  return problems;
}

/** Where a record's item opens. A solved product is no longer in the low set. */
export function recordHref(
  category: AlertCategory,
  resolvedAt: Date | null,
): string {
  if (category === 'stock') {
    return resolvedAt ? '/inventory' : '/inventory?filter=lowStock';
  }
  if (category === 'loans') return '/loans';
  if (category === 'tasks') return '/tasks';
  return '/settings/billing';
}
