import { Injectable, Logger } from '@nestjs/common';
import {
  type AlertReadMark,
  MoneyLoanStatus,
  Prisma,
  ProductType,
  TaskStatus,
} from '@prisma/client';
import {
  LIMIT_TYPES,
  type PlanLimitResult,
} from '../plan-limits/plan-limits.constants';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { PrismaService } from '../prisma/prisma.service';
import { bogotaToday } from '../purchase-orders/purchase-order-status';
import { isTaskOverdue } from '../tasks/task-due';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import {
  categoryOf,
  followFeed,
  isUnread,
  recordHref,
  visibleCategories,
} from './alert-records.logic';
import type { ReadNoticeDto } from './alerts.dto';
import { alertVisibility, buildAlerts } from './alerts.logic';
import type {
  AlertCategory,
  AlertRecordPage,
  AlertSignals,
  OrgAlert,
  StockAlertEventKind,
  StockAlertHistoryItem,
  StockAlertHistoryPage,
} from './alerts.types';
import { lowStockProductWhere } from './low-stock.where';

/**
 * The single authority for the alert feed.
 *
 * The client used to derive every alert from four separate queries and a role
 * check, and dropped the whole list whenever its session carried no organization
 * object. Here the organization comes from the token, visibility is decided in
 * one place, and every alert carries the fingerprint of the facts behind it, so
 * the bell can tell "still the same low-stock condition" apart from "the set of
 * low products changed today".
 */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly planLimits: PlanLimitService,
  ) {}

  /**
   * Runs one signal query and falls back to an empty signal on failure.
   *
   * Containment is per source on purpose: the feed is a convenience surface, and
   * losing every category because one of four queries timed out is worse than
   * serving the categories that answered. Only the source name and the error type
   * are logged — never a tenant, a count or a query.
   *
   * The failed source is also reported to the caller: an empty category that
   * could not be read is not the same as one with nothing to say.
   */
  private async settle<T>(
    source: 'limits' | 'stock' | 'loans' | 'tasks',
    unavailable: Set<AlertCategory>,
    fallback: T,
    load: () => Promise<T>,
  ): Promise<T> {
    try {
      return await load();
    } catch (error) {
      this.logger.warn({
        event: 'alerts_signal_failed',
        source,
        reason: error instanceof Error ? error.name : 'unknown',
      });
      unavailable.add(source);
      return fallback;
    }
  }

  /**
   * Returns the caller's alerts. An account without an organization scope (a
   * super administrator before choosing one) has no feed rather than a partial
   * one, because every signal here is tenant data. Categories whose source
   * failed are added to `unavailable`.
   *
   * Each alert says whether this user has read it. When the read marks cannot be
   * read, the notices are served without that field: it claims nothing.
   */
  async list(
    user: RequestUser,
    unavailable: Set<AlertCategory> = new Set(),
  ): Promise<OrgAlert[]> {
    const organizationId = user.organizationId;
    if (!organizationId) return [];

    // Before the signals: a mark written while they load is not judged by them.
    const marks = await this.readMarks(organizationId, user.userId);
    const signals = await this.signals(
      organizationId,
      user.role,
      new Date(),
      unavailable,
    );
    if (!signals) return [];

    const feed = buildAlerts(signals);
    if (!marks) return feed;

    await this.followMarks(marks, feed, unavailable);
    const byId = new Map(marks.map((mark) => [mark.alertId, mark]));
    return feed.map((alert) => {
      const mark = byId.get(alert.id);
      return { ...alert, unread: isUnread(alert, mark) };
    });
  }

  /**
   * The facts behind the feed for one organization as one role may see them, or
   * null when the organization is gone. The history scan reads them too.
   */
  async signals(
    organizationId: string,
    role: RequestUser['role'],
    now: Date,
    unavailable: Set<AlertCategory>,
  ): Promise<AlertSignals | null> {
    const visible = alertVisibility(role);

    // The organization row is the tenant itself: without it there is no feed to
    // build, and no signal query should run against a scope that does not exist.
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { status: true, trialEndsAt: true },
    });
    if (!organization) return null;

    // Each source is contained on its own: one failing dependency must drop only
    // its category, never the whole feed. The previous client derivation degraded
    // per source, and a bell that goes empty on a transient loans timeout is
    // indistinguishable from a healthy "nothing to report".
    const [limits, lowStock, overdueLoans, overdueTasks] = await Promise.all([
      visible.billing
        ? Promise.all(
            LIMIT_TYPES.map((type) =>
              this.settle<PlanLimitResult | null>(
                'limits',
                unavailable,
                null,
                () => this.planLimits.getLimitStatus(type, organizationId),
              ),
            ),
          ).then((rows) =>
            rows.filter((row): row is PlanLimitResult => row !== null),
          )
        : Promise.resolve<PlanLimitResult[]>([]),
      visible.stock
        ? this.settle('stock', unavailable, [], () =>
            this.lowStock(organizationId),
          )
        : Promise.resolve([]),
      visible.operations
        ? this.settle('loans', unavailable, [], () =>
            this.overdueLoans(organizationId, now),
          )
        : Promise.resolve([]),
      visible.operations
        ? this.settle('tasks', unavailable, [], () =>
            this.overdueTasks(organizationId, now),
          )
        : Promise.resolve([]),
    ]);

    return {
      role,
      now,
      organization,
      limits,
      lowStock,
      overdueLoans,
      overdueTasks,
    };
  }

  /**
   * Stores what the person saw, never "everything as of now". A notice of a
   * category the role cannot see is ignored; the user and the organization come
   * from the token.
   */
  async markRead(user: RequestUser, notices: ReadNoticeDto[]): Promise<void> {
    const { organizationId, userId } = user;
    if (!organizationId) return;

    const visible = visibleCategories(alertVisibility(user.role));
    await this.prisma.$transaction(
      notices
        .filter((notice) => visible.includes(categoryOf(notice.id)))
        .map(({ id: alertId, revision, members = [] }) =>
          this.prisma.alertReadMark.upsert({
            where: {
              organizationId_userId_alertId: {
                organizationId,
                userId,
                alertId,
              },
            },
            create: { organizationId, userId, alertId, revision, members },
            update: { revision, members },
          }),
        ),
    );
  }

  /**
   * Brings read marks up to date with an answered feed. A mark rewritten since it
   * was read is left alone, and a failure only postpones the cleanup.
   */
  async followMarks(
    marks: AlertReadMark[],
    feed: OrgAlert[],
    unavailable: ReadonlySet<AlertCategory>,
  ): Promise<void> {
    const { solved, trimmed } = followFeed(marks, feed, unavailable);
    const unchanged = ({
      organizationId,
      userId,
      alertId,
      updatedAt,
    }: AlertReadMark) => ({ organizationId, userId, alertId, updatedAt });
    try {
      for (const mark of solved) {
        await this.prisma.alertReadMark.deleteMany({ where: unchanged(mark) });
      }
      for (const { mark, members } of trimmed) {
        await this.prisma.alertReadMark.updateMany({
          where: unchanged(mark),
          data: { members },
        });
      }
    } catch (error) {
      this.logger.warn({
        event: 'alerts_marks_failed',
        step: 'follow',
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  /**
   * The history of every kind the role sees in the bell, newest first. Written by
   * the history scan, one record per item.
   */
  async records(
    user: RequestUser,
    page = 1,
    limit = 20,
    category?: AlertCategory,
  ): Promise<AlertRecordPage> {
    const organizationId = user.organizationId;
    if (!organizationId) {
      return {
        data: [],
        meta: { total: 0, page: 1, limit, totalPages: 0, since: null },
      };
    }

    const safePage = Math.max(1, Math.trunc(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 20));
    const where = {
      organizationId,
      category: {
        in: visibleCategories(alertVisibility(user.role)).filter(
          (visible) => !category || visible === category,
        ),
      },
    };

    const [rows, total, state] = await Promise.all([
      this.prisma.alertRecord.findMany({
        where,
        orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        select: {
          id: true,
          category: true,
          title: true,
          detail: true,
          openedAt: true,
          resolvedAt: true,
        },
      }),
      this.prisma.alertRecord.count({ where }),
      this.prisma.alertHistoryState.findUnique({ where: { organizationId } }),
    ]);

    return {
      data: rows.map((row) => ({
        ...row,
        href: recordHref(row.category, row.resolvedAt),
      })),
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
        since: state?.recordingSince ?? null,
      },
    };
  }

  /** This user's marks, or null when they cannot be read. */
  private async readMarks(
    organizationId: string,
    userId: string,
  ): Promise<AlertReadMark[] | null> {
    try {
      return await this.prisma.alertReadMark.findMany({
        where: { organizationId, userId },
      });
    } catch (error) {
      this.logger.warn({
        event: 'alerts_marks_failed',
        step: 'read',
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return null;
    }
  }

  /**
   * The notification history for the caller's organization, newest first.
   *
   * Rows are append-only events written by the scan, so a product that crossed its
   * minimum several times keeps every episode instead of only the last one.
   */
  async history(
    user: RequestUser,
    page = 1,
    limit = 20,
    kind?: StockAlertEventKind,
  ): Promise<StockAlertHistoryPage> {
    const organizationId = user.organizationId;
    if (!organizationId) {
      return { data: [], meta: { total: 0, page: 1, limit, totalPages: 0 } };
    }

    const safePage = Math.max(1, Math.trunc(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit) || 20));
    const where = { organizationId, ...(kind ? { kind } : {}) };

    const [rows, total] = await Promise.all([
      this.prisma.productStockAlertEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        select: {
          id: true,
          episode: true,
          kind: true,
          failureReason: true,
          createdAt: true,
          product: { select: { id: true, name: true, sku: true } },
        },
      }),
      this.prisma.productStockAlertEvent.count({ where }),
    ]);

    return {
      data: rows as StockAlertHistoryItem[],
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  /**
   * The same rule as every other stock surface (tracked, active merchandise at or
   * below its minimum), evaluated in the database through a field reference so
   * the feed never loads the catalog to count it.
   */
  private lowStock(
    organizationId: string,
  ): Promise<
    Array<{ id: string; name: string; stock: number; minStock: number }>
  > {
    return this.prisma.product.findMany({
      where: lowStockProductWhere(
        organizationId,
        this.prisma.product.fields.minStock,
      ),
      select: { id: true, name: true, stock: true, minStock: true },
    });
  }

  /**
   * Loans still open whose due day is behind today's business day.
   *
   * `dueAt` is a `@db.Date` column, so Prisma stores the calendar day at
   * midnight UTC and compares that raw value. Handing it the current instant
   * turned a loan due today into an overdue one from 19:00 in Bogotá — five
   * hours before its own day starts — so the cutoff is midnight UTC of today's
   * Bogotá day, the same day boundary the loans page reads.
   */
  private overdueLoans(
    organizationId: string,
    now: Date,
  ): Promise<Array<{ id: string; dueAt: Date }>> {
    return this.prisma.moneyLoan.findMany({
      where: {
        organizationId,
        status: MoneyLoanStatus.OPEN,
        dueAt: { lt: bogotaToday(now) },
      },
      select: { id: true, dueAt: true },
    }) as Promise<Array<{ id: string; dueAt: Date }>>;
  }

  /**
   * Tasks still open whose due date has passed.
   *
   * `Task.dueDate` carries two shapes — a picked calendar day at midnight UTC
   * and a real instant — so `isTaskOverdue` decides each one. The query keeps a
   * strict superset (`dueDate < now`, since today's Bogotá midnight is never
   * after `now`) so the feed never loads every open task to filter it, and the
   * surviving ids are what `buildAlerts` fingerprints: a task due today changes
   * nothing until tomorrow, when it becomes overdue once.
   */
  private async overdueTasks(
    organizationId: string,
    now: Date,
  ): Promise<Array<{ id: string }>> {
    const candidates = await this.prisma.task.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: { notIn: [TaskStatus.COMPLETED, TaskStatus.CANCELLED] },
        dueDate: { lt: now },
      },
      select: { id: true, dueDate: true },
    });

    return candidates
      .filter(
        (task) => task.dueDate !== null && isTaskOverdue(task.dueDate, now),
      )
      .map((task) => ({ id: task.id }));
  }
}
