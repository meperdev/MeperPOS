import { Injectable, Logger } from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { problemsOf } from './alert-records.logic';
import { buildAlerts } from './alerts.logic';
import { AlertsService } from './alerts.service';
import type { AlertCategory } from './alerts.types';

/**
 * Writes the alert history: one record per item behind the bell, from when it
 * appeared to when it was solved.
 *
 * It asks the same source queries as the feed, so the bell and the history
 * cannot disagree about what is a problem. Safe with two processes: the database
 * allows one open record per item.
 */
@Injectable()
export class AlertRecordsService {
  private readonly logger = new Logger(AlertRecordsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: AlertsService,
  ) {}

  /** Every organization, one after another; one failing never stops the rest. */
  async scanAll(): Promise<{ failed: number }> {
    const organizations = await this.prisma.organization.findMany({
      where: { active: true },
      select: { id: true },
    });
    let failed = 0;
    for (const { id } of organizations) {
      try {
        await this.scanOrganization(id);
      } catch (error) {
        failed += 1;
        this.logger.warn({
          event: 'alert_history_organization_failed',
          organizationId: id,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
    return { failed };
  }

  async scanOrganization(organizationId: string): Promise<void> {
    const now = new Date();
    // Both are read before the signals: a record or a mark written while they
    // load is not judged by an answer that may predate it.
    const [open, marks] = await Promise.all([
      this.prisma.alertRecord.findMany({
        where: { organizationId, resolvedAt: null },
        select: { id: true, category: true, itemId: true },
      }),
      this.prisma.alertReadMark.findMany({ where: { organizationId } }),
    ]);
    const unavailable = new Set<AlertCategory>();
    const signals = await this.alerts.signals(
      organizationId,
      OrgRole.ADMIN,
      now,
      unavailable,
    );
    if (!signals) return;

    const feed = buildAlerts(signals);
    const problems = problemsOf(signals, feed);
    const key = (item: { category: string; itemId: string }) =>
      `${item.category}:${item.itemId}`;
    const current = new Set(problems.map(key));
    const recorded = new Set(open.map(key));
    const solved = open.filter(
      (record) =>
        !current.has(key(record)) && !unavailable.has(record.category),
    );

    await this.prisma.alertRecord.createMany({
      data: problems
        .filter((problem) => !recorded.has(key(problem)))
        .map((problem) => ({ ...problem, organizationId, openedAt: now })),
      // The other process opened it first.
      skipDuplicates: true,
    });
    await this.prisma.alertRecord.updateMany({
      where: {
        organizationId,
        resolvedAt: null,
        id: { in: solved.map((record) => record.id) },
      },
      data: { resolvedAt: now },
    });
    // A notice solved while its reader was away is unread if it comes back.
    await this.alerts.followMarks(marks, feed, unavailable);
    await this.prisma.alertHistoryState.createMany({
      data: [{ organizationId, recordingSince: now }],
      skipDuplicates: true,
    });
  }
}
