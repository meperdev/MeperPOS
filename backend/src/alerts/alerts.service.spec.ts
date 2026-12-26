import { OrgRole } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import type { PlanLimitService } from '../plan-limits/plan-limits.service';
import type { PrismaService } from '../prisma/prisma.service';
import { fingerprint } from './alerts.logic';
import { AlertsService } from './alerts.service';
import type { AlertCategory } from './alerts.types';

const MIN_STOCK_FIELD = { name: 'minStock' };

const user = (over: Partial<RequestUser> = {}): RequestUser => ({
  userId: 'u1',
  email: 'admin@org.demo',
  organizationId: 'org-1',
  role: OrgRole.ADMIN,
  tokenVersion: 0,
  isSuperAdmin: false,
  ...over,
});

function build() {
  const prisma = {
    organization: {
      findUnique: jest.fn().mockResolvedValue({
        status: 'ACTIVE',
        trialEndsAt: null,
      }),
    },
    product: {
      fields: { minStock: MIN_STOCK_FIELD },
      findMany: jest.fn().mockResolvedValue([]),
    },
    moneyLoan: { findMany: jest.fn().mockResolvedValue([]) },
    task: { findMany: jest.fn().mockResolvedValue([]) },
    productStockAlertEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const planLimits = {
    getLimitStatus: jest.fn().mockResolvedValue({
      type: 'users',
      current: 1,
      limit: 3,
      exceeded: false,
      warningAt: 2,
    }),
  };
  const service = new AlertsService(
    prisma as unknown as PrismaService,
    planLimits as unknown as PlanLimitService,
  );
  return { service, prisma, planLimits };
}

describe('AlertsService', () => {
  it('returns nothing for an account without an organization scope', async () => {
    const { service, prisma } = build();

    await expect(
      service.list(user({ organizationId: undefined, role: 'SUPER_ADMIN' })),
    ).resolves.toEqual([]);
    expect(prisma.organization.findUnique).not.toHaveBeenCalled();
  });

  it('returns nothing when the organization row is gone', async () => {
    const { service, prisma } = build();
    prisma.organization.findUnique.mockResolvedValue(null);

    await expect(service.list(user())).resolves.toEqual([]);
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });

  it('gathers every signal for an administrator', async () => {
    const { service, prisma, planLimits } = build();

    await service.list(user());

    expect(planLimits.getLimitStatus).toHaveBeenCalledTimes(5);
    expect(planLimits.getLimitStatus).toHaveBeenCalledWith('users', 'org-1');
    expect(planLimits.getLimitStatus).toHaveBeenCalledWith(
      'locations',
      'org-1',
    );
    expect(prisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          active: true,
          type: 'PRODUCT',
          tracksStock: true,
          stock: { lte: MIN_STOCK_FIELD },
        }),
        select: { id: true, name: true, stock: true, minStock: true },
      }),
    );
    expect(prisma.moneyLoan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: 'org-1' }),
      }),
    );
    expect(prisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ organizationId: 'org-1' }),
      }),
    );
  });

  it('skips plan limits and stock for a cashier', async () => {
    const { service, prisma, planLimits } = build();

    await service.list(user({ role: OrgRole.CASHIER }));

    expect(planLimits.getLimitStatus).not.toHaveBeenCalled();
    expect(prisma.product.findMany).not.toHaveBeenCalled();
    expect(prisma.moneyLoan.findMany).toHaveBeenCalled();
  });

  it('gives inventory staff the stock signal without billing', async () => {
    const { service, prisma, planLimits } = build();

    await service.list(user({ role: OrgRole.INVENTORY_USER }));

    expect(planLimits.getLimitStatus).not.toHaveBeenCalled();
    expect(prisma.product.findMany).toHaveBeenCalled();
    expect(prisma.moneyLoan.findMany).toHaveBeenCalled();
  });

  it('returns the built stock alert for an administrator', async () => {
    const { service, prisma } = build();
    prisma.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Café', stock: 2, minStock: 5 },
    ]);

    const alerts = await service.list(user());

    expect(alerts.map((alert) => alert.id)).toContain('stock:low');
  });

  it('asks for loans that are open and due before now', async () => {
    const { service, prisma } = build();

    await service.list(user());

    const where = prisma.moneyLoan.findMany.mock.calls[0][0].where as {
      status: string;
      dueAt: { lt: Date };
    };
    expect(where.status).toBe('OPEN');
    expect(where.dueAt.lt).toBeInstanceOf(Date);
  });

  it('asks only for open tasks that are past their due date', async () => {
    const { service, prisma } = build();

    await service.list(user());

    const where = prisma.task.findMany.mock.calls[0][0].where as {
      deletedAt: null;
      status: { notIn: string[] };
      dueDate: { lt: Date };
    };
    expect(where.deletedAt).toBeNull();
    expect(where.status.notIn).toEqual(['COMPLETED', 'CANCELLED']);
    expect(where.dueDate.lt).toBeInstanceOf(Date);
  });

  it('keeps the stock alert when the loans query fails', async () => {
    const { service, prisma } = build();
    prisma.product.findMany.mockResolvedValue([
      { id: 'p1', name: 'Café', stock: 2, minStock: 5 },
    ]);
    prisma.moneyLoan.findMany.mockRejectedValue(new Error('timeout'));

    const alerts = await service.list(user());

    expect(alerts.map((alert) => alert.id)).toEqual(['stock:low']);
  });

  it('keeps every category when one plan-limit lookup fails', async () => {
    const { service, planLimits } = build();
    planLimits.getLimitStatus
      .mockResolvedValueOnce({
        type: 'users',
        current: 1,
        limit: 3,
        exceeded: false,
        warningAt: 2,
      })
      .mockRejectedValueOnce(new Error('count failed'))
      .mockResolvedValue({
        type: 'products',
        current: 1,
        limit: 100,
        exceeded: false,
        warningAt: 80,
      });

    await expect(service.list(user())).resolves.toEqual([]);
    expect(planLimits.getLimitStatus).toHaveBeenCalledTimes(5);
  });

  it('does not let a failing tasks query empty the feed', async () => {
    const { service, prisma } = build();
    prisma.task.findMany.mockRejectedValue(new Error('db down'));
    prisma.organization.findUnique.mockResolvedValue({
      status: 'PAST_DUE',
      trialEndsAt: null,
    });

    const alerts = await service.list(user());

    expect(alerts.map((alert) => alert.id)).toEqual(['billing:past-due']);
  });

  it('names each category it could not read, and only those', async () => {
    const { service, prisma, planLimits } = build();
    prisma.moneyLoan.findMany.mockRejectedValue(new Error('timeout'));
    planLimits.getLimitStatus.mockRejectedValue(new Error('count failed'));
    const unavailable = new Set<AlertCategory>();

    await service.list(user(), unavailable);

    expect([...unavailable].sort()).toEqual(['limits', 'loans']);
  });

  it('returns the notification history newest first with clamped pagination', async () => {
    const { service, prisma } = build();
    prisma.productStockAlertEvent.findMany.mockResolvedValue([
      {
        id: 'e1',
        episode: 2,
        kind: 'NOTIFIED',
        failureReason: null,
        createdAt: new Date('2026-11-15T10:00:00.000Z'),
        product: { id: 'p1', name: 'Café', sku: 'BEB-003' },
      },
    ]);
    prisma.productStockAlertEvent.count.mockResolvedValue(11);

    const page = await service.history(user(), 2, 500);

    expect(prisma.productStockAlertEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1' },
        orderBy: { createdAt: 'desc' },
        skip: 100,
        take: 100,
      }),
    );
    expect(page.meta).toEqual({
      total: 11,
      page: 2,
      limit: 100,
      totalPages: 1,
    });
    expect(page.data).toHaveLength(1);
  });

  it('filters the history by kind when one is selected', async () => {
    const { service, prisma } = build();

    await service.history(user(), 1, 20, 'FAILED');

    expect(prisma.productStockAlertEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1', kind: 'FAILED' },
      }),
    );
  });

  it('does not filter by kind when none is selected', async () => {
    const { service, prisma } = build();

    await service.history(user());

    expect(prisma.productStockAlertEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org-1' } }),
    );
  });

  it('never reads history without an organization scope', async () => {
    const { service, prisma } = build();

    const page = await service.history(
      user({ organizationId: undefined, role: 'SUPER_ADMIN' }),
    );

    expect(page.data).toEqual([]);
    expect(prisma.productStockAlertEvent.findMany).not.toHaveBeenCalled();
  });

  /**
   * `MoneyLoan.dueAt` is a `@db.Date` column: Prisma stores the calendar day at
   * midnight UTC and compares that raw value. A loan is overdue only once its
   * due day is behind today's Bogotá day — the same boundary the loans page
   * reads — so a loan due today must not turn "vencido" at 19:00 local, five
   * hours before its own day starts.
   */
  describe('overdue loans on the Bogotá business day', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    /** Stands in for the database: applies the `dueAt` comparison it is asked for. */
    function buildWithLoans(dueDays: readonly string[]) {
      const built = build();
      const loans = dueDays.map((day) => ({
        id: `loan-${day}`,
        dueAt: new Date(`${day}T00:00:00.000Z`),
      }));
      built.prisma.moneyLoan.findMany.mockImplementation(
        (args: { where: { dueAt: { lt: Date } } }) =>
          Promise.resolve(
            loans.filter(
              (loan) => loan.dueAt.getTime() < args.where.dueAt.lt.getTime(),
            ),
          ),
      );
      return built;
    }

    function loanCutoff(prisma: ReturnType<typeof build>['prisma']): Date {
      const where = prisma.moneyLoan.findMany.mock.calls[0][0].where as {
        dueAt: { lt: Date };
      };
      return where.dueAt.lt;
    }

    it('leaves a loan due today and a loan due yesterday alone at 21:00 on the previous day in Bogotá', async () => {
      // 2026-11-20T02:00Z is 21:00 on 19 November in Bogotá, where UTC has
      // already rolled over and the shop's calendar day has not.
      jest.useFakeTimers({ now: new Date('2026-11-20T02:00:00.000Z') });
      const { service, prisma } = buildWithLoans([
        '2026-11-20',
        '2026-11-19',
        '2026-11-18',
      ]);

      const alerts = await service.list(user());

      expect(loanCutoff(prisma).toISOString()).toBe('2026-11-19T00:00:00.000Z');
      const overdue = alerts.find((alert) => alert.id === 'loans:overdue');
      expect(overdue?.title).toBe('1 préstamo vencido');
      expect(overdue?.revision).toBe(
        fingerprint(['loan-2026-11-18:2026-11-18T00:00:00.000Z']),
      );
    });

    it('counts a loan due yesterday once the shop is on today in Bogotá', async () => {
      // 2026-11-20T05:30Z is 00:30 on 20 November in Bogotá.
      jest.useFakeTimers({ now: new Date('2026-11-20T05:30:00.000Z') });
      const { service, prisma } = buildWithLoans(['2026-11-20', '2026-11-19']);

      const alerts = await service.list(user());

      expect(loanCutoff(prisma).toISOString()).toBe('2026-11-20T00:00:00.000Z');
      const overdue = alerts.find((alert) => alert.id === 'loans:overdue');
      expect(overdue?.title).toBe('1 préstamo vencido');
      expect(overdue?.revision).toBe(
        fingerprint(['loan-2026-11-19:2026-11-19T00:00:00.000Z']),
      );
    });

    it('counts a loan due 2026-11-20 as overdue on 2026-11-21 in Bogotá', async () => {
      // 2026-11-21T05:30Z is 00:30 on 21 November in Bogotá.
      jest.useFakeTimers({ now: new Date('2026-11-21T05:30:00.000Z') });
      const { service, prisma } = buildWithLoans(['2026-11-20', '2026-11-19']);

      const alerts = await service.list(user());

      expect(loanCutoff(prisma).toISOString()).toBe('2026-11-21T00:00:00.000Z');
      const overdue = alerts.find((alert) => alert.id === 'loans:overdue');
      expect(overdue?.title).toBe('2 préstamos vencidos');
    });
  });

  /**
   * `Task.dueDate` is not a single shape: the tasks page stores the picked
   * calendar day at midnight UTC, while the API accepts a real instant. A
   * day-shaped task due today must not fire the alert at 19:00 in Bogotá, and
   * the revision must not move either — otherwise the bell re-alerts five hours
   * early and then again tomorrow.
   */
  describe('overdue tasks on the Bogotá business day', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    /** Stands in for the database: applies the `dueDate` comparison it is asked for. */
    function buildWithTasks(dueDates: readonly string[]) {
      const built = build();
      const tasks = dueDates.map((due) => ({
        id: `task-${due}`,
        dueDate: new Date(due),
      }));
      built.prisma.task.findMany.mockImplementation(
        (args: { where: { dueDate: { lt: Date } } }) =>
          Promise.resolve(
            tasks.filter(
              (task) =>
                task.dueDate.getTime() < args.where.dueDate.lt.getTime(),
            ),
          ),
      );
      return built;
    }

    it('leaves a day-shaped task due today alone at 21:00 in Bogotá', async () => {
      // 2026-11-20T02:00Z is 21:00 on 19 November in Bogotá.
      jest.useFakeTimers({ now: new Date('2026-11-20T02:00:00.000Z') });
      const { service } = buildWithTasks([
        '2026-11-19T00:00:00.000Z',
        '2026-11-18T00:00:00.000Z',
      ]);

      const alerts = await service.list(user());

      const overdue = alerts.find((alert) => alert.id === 'tasks:overdue');
      expect(overdue?.title).toBe('1 tarea vencida');
      expect(overdue?.revision).toBe(
        fingerprint(['task-2026-11-18T00:00:00.000Z']),
      );
    });

    it('counts the day-shaped task due today once the shop is on the next day', async () => {
      // 2026-11-20T05:30Z is 00:30 on 20 November in Bogotá.
      jest.useFakeTimers({ now: new Date('2026-11-20T05:30:00.000Z') });
      const { service } = buildWithTasks([
        '2026-11-19T00:00:00.000Z',
        '2026-11-18T00:00:00.000Z',
      ]);

      const alerts = await service.list(user());

      const overdue = alerts.find((alert) => alert.id === 'tasks:overdue');
      expect(overdue?.title).toBe('2 tareas vencidas');
      expect(overdue?.revision).toBe(
        fingerprint([
          'task-2026-11-18T00:00:00.000Z',
          'task-2026-11-19T00:00:00.000Z',
        ]),
      );
    });

    it('counts a task with a real time of day only after its hour', async () => {
      // 2026-11-19T16:00Z is 11:00 in Bogotá, the same calendar day.
      jest.useFakeTimers({ now: new Date('2026-11-19T16:00:00.000Z') });
      const { service } = buildWithTasks([
        '2026-11-19T15:00:00.000Z',
        '2026-11-19T17:00:00.000Z',
        '2026-11-19T00:00:00.000Z',
      ]);

      const alerts = await service.list(user());

      const overdue = alerts.find((alert) => alert.id === 'tasks:overdue');
      expect(overdue?.title).toBe('1 tarea vencida');
      expect(overdue?.revision).toBe(
        fingerprint(['task-2026-11-19T15:00:00.000Z']),
      );
    });

    it('drops the task alert entirely when nothing is overdue yet', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-20T02:00:00.000Z') });
      const { service } = buildWithTasks(['2026-11-19T00:00:00.000Z']);

      const alerts = await service.list(user());

      expect(alerts.map((alert) => alert.id)).not.toContain('tasks:overdue');
    });
  });
});

describe('AlertsService read marks', () => {
  it('still shows the notices, saying nothing about reading, when the marks cannot be read', async () => {
    const { service, prisma } = build();
    prisma.task.findMany.mockResolvedValue([
      { id: 't1', dueDate: new Date('2020-01-01T00:00:00.000Z') },
    ]);
    Object.assign(prisma, {
      alertReadMark: {
        findMany: jest.fn().mockRejectedValue(new Error('down')),
      },
    });

    const feed = await service.list(user());

    expect(feed.map((alert) => alert.id)).toEqual(['tasks:overdue']);
    expect(feed[0]).not.toHaveProperty('unread');
  });
});
