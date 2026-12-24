import { randomUUID } from 'node:crypto';
import { OrgRole, PlanType, PrismaClient, TaskStatus } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import type { PrismaService } from '../prisma/prisma.service';
import { AlertRecordsService } from './alert-records.service';
import { AlertsService } from './alerts.service';
import type { AlertCategory } from './alerts.types';

/**
 * The alert history against a real database: the guarantees live in the partial
 * unique index and in which records a scan may close. Each test builds its own
 * organizations and scans only those.
 */
describe('Alert history (database)', () => {
  const prisma = new PrismaClient();
  const db = prisma as unknown as PrismaService;
  const alerts = new AlertsService(db, new PlanLimitService(db));
  const scanner = new AlertRecordsService(db, alerts);
  const prefix = `alert-records-${randomUUID()}`;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  const DAY = 86_400_000;

  /** An organization with one of every problem the bell can show. */
  async function world(options: { trial?: boolean; limit?: boolean } = {}) {
    const organization = await prisma.organization.create({
      data: {
        name: prefix,
        slug: `${prefix}-${organizationIds.length}`,
        // On PRO one site is not yet news; on BASIC it is.
        plan: options.limit === false ? PlanType.PRO : PlanType.BASIC,
        status: options.trial === false ? 'ACTIVE' : 'TRIAL',
        trialEndsAt:
          options.trial === false ? null : new Date(Date.now() + 10 * DAY),
      },
    });
    organizationIds.push(organization.id);
    const user = await prisma.user.create({
      data: {
        email: `${prefix}-${organizationIds.length}@example.test`,
        password: 'not-a-login-credential',
        name: 'Admin',
        organizationUsers: {
          create: [{ organizationId: organization.id, role: OrgRole.ADMIN }],
        },
      },
    });
    userIds.push(user.id);
    const category = await prisma.category.create({
      data: { name: 'Bebidas', organizationId: organization.id },
    });
    const product = await prisma.product.create({
      data: {
        name: 'Café molido 500 g',
        sku: 'BEB-003',
        costPrice: 1,
        salePrice: 2,
        stock: 1,
        minStock: 3,
        categoryId: category.id,
        organizationId: organization.id,
      },
    });
    const customer = await prisma.customer.create({
      data: {
        name: 'Juliana Restrepo',
        documentType: 'CC',
        documentNumber: '1020304050',
        organizationId: organization.id,
      },
    });
    const loan = await prisma.moneyLoan.create({
      data: {
        organizationId: organization.id,
        customerId: customer.id,
        createdById: user.id,
        amount: 50000,
        issuedAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-15T00:00:00.000Z'),
        reason: 'Préstamo a Juliana Restrepo',
      },
    });
    const task = await prisma.task.create({
      data: {
        organizationId: organization.id,
        createdById: user.id,
        title: 'Cobrar a Juliana Restrepo',
        dueDate: new Date('2026-01-20T00:00:00.000Z'),
      },
    });
    if (options.limit !== false) {
      // BASIC allows two sites and every organization already has one.
      await prisma.location.create({
        data: { name: 'Norte', organizationId: organization.id },
      });
    }
    const actor = (role: RequestUser['role'] = OrgRole.ADMIN): RequestUser => ({
      userId: user.id,
      email: user.email,
      organizationId: organization.id,
      role,
      tokenVersion: 0,
      isSuperAdmin: false,
    });
    return { id: organization.id, user, product, loan, task, actor };
  }

  const recordsOf = (organizationId: string) =>
    prisma.alertRecord.findMany({
      where: { organizationId },
      orderBy: [{ category: 'asc' }, { openedAt: 'asc' }],
    });

  /**
   * Puts a product in or out of the low set. The minimum moves, not the stock:
   * a trigger lets only the site balances change the stock.
   */
  const setMinStock = (id: string, minStock: number) =>
    prisma.product.update({ where: { id }, data: { minStock } });

  /** A database whose loans table cannot be read. */
  const withoutLoans = () => {
    const broken = new Proxy(db, {
      get: (target, property) =>
        property === 'moneyLoan'
          ? { findMany: () => Promise.reject(new Error('timeout')) }
          : (Reflect.get(target, property) as unknown),
    });
    const feed = new AlertsService(broken, new PlanLimitService(broken));
    return { feed, scanner: new AlertRecordsService(broken, feed) };
  };

  afterAll(async () => {
    const where = { organizationId: { in: organizationIds } };
    await prisma.moneyLoan.deleteMany({ where });
    await prisma.task.deleteMany({ where });
    await prisma.product.deleteMany({ where });
    await prisma.category.deleteMany({ where });
    await prisma.customer.deleteMany({ where });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('records every item behind the bell, one by one, without customer data', async () => {
    const org = await world();

    await scanner.scanOrganization(org.id);

    const records = await recordsOf(org.id);
    expect(
      records.map(({ category, itemId, title, detail, resolvedAt }) => ({
        category,
        itemId,
        title,
        detail,
        resolvedAt,
      })),
    ).toEqual([
      {
        category: 'billing',
        itemId: 'trial',
        title: 'Periodo de prueba',
        detail: 'La organización estaba en prueba.',
        resolvedAt: null,
      },
      {
        category: 'limits',
        itemId: 'locations',
        title: 'Límite de sedes del plan',
        detail: 'Apareció con 2 de 2 en uso.',
        resolvedAt: null,
      },
      {
        category: 'stock',
        itemId: org.product.id,
        title: 'Café molido 500 g',
        detail: 'Quedó con stock bajo.',
        resolvedAt: null,
      },
      {
        category: 'loans',
        itemId: org.loan.id,
        title: 'Préstamo vencido',
        detail: 'Vencía el 15 de enero de 2026.',
        resolvedAt: null,
      },
      {
        category: 'tasks',
        itemId: org.task.id,
        title: 'Tarea vencida',
        detail: 'Tenía la fecha límite pasada.',
        resolvedAt: null,
      },
    ]);
    expect(JSON.stringify(records)).not.toContain('Juliana');
  });

  it('keeps one open record per item when two processes scan at once', async () => {
    const org = await world();
    const other = new PrismaClient();
    const otherDb = other as unknown as PrismaService;
    const second = new AlertRecordsService(
      otherDb,
      new AlertsService(otherDb, new PlanLimitService(otherDb)),
    );

    await Promise.all([
      scanner.scanOrganization(org.id),
      second.scanOrganization(org.id),
    ]);
    await other.$disconnect();

    expect(await recordsOf(org.id)).toHaveLength(5);
    await expect(
      prisma.alertRecord.create({
        data: {
          organizationId: org.id,
          category: 'stock',
          itemId: org.product.id,
          title: 'x',
          detail: 'x',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('closes a solved item and opens a new record when it comes back', async () => {
    const org = await world({ trial: false, limit: false });
    await scanner.scanOrganization(org.id);
    const stock = () =>
      prisma.alertRecord.findMany({
        where: { organizationId: org.id, category: 'stock' },
        orderBy: { openedAt: 'asc' },
      });
    const [first] = await stock();

    await setMinStock(org.product.id, 0);
    await scanner.scanOrganization(org.id);
    const [solved] = await stock();
    expect(solved.resolvedAt).not.toBeNull();

    await setMinStock(org.product.id, 3);
    await scanner.scanOrganization(org.id);

    const records = await stock();
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual(solved);
    expect(records[0].id).toBe(first.id);
    expect(records[1]).toMatchObject({
      itemId: org.product.id,
      detail: 'Quedó con stock bajo.',
      resolvedAt: null,
    });

    const { categoryId } = org.product;
    const empty = await prisma.product.create({
      data: {
        name: 'Suavizante 3 L',
        sku: 'ASE-001',
        costPrice: 1,
        salePrice: 2,
        stock: 0,
        minStock: 3,
        categoryId,
        organizationId: org.id,
      },
    });
    await scanner.scanOrganization(org.id);
    expect(
      (await stock()).find((record) => record.itemId === empty.id)?.detail,
    ).toBe('Quedó agotado.');
  });

  it('does not close what it could not read', async () => {
    const org = await world({ trial: false, limit: false });
    await scanner.scanOrganization(org.id);
    await prisma.task.update({
      where: { id: org.task.id },
      data: { status: TaskStatus.COMPLETED },
    });

    await withoutLoans().scanner.scanOrganization(org.id);

    const records = await recordsOf(org.id);
    expect(
      records.find((record) => record.category === 'loans')?.resolvedAt,
    ).toBeNull();
    expect(
      records.find((record) => record.category === 'tasks')?.resolvedAt,
    ).not.toBeNull();
  });

  it('gives each role only its kinds, of its own organization, newest first', async () => {
    const org = await world();
    const other = await world();
    await scanner.scanOrganization(org.id);
    await scanner.scanOrganization(other.id);

    const all = await alerts.records(org.actor(), 1, 20);
    expect(all.meta).toMatchObject({ total: 5, page: 1, totalPages: 1 });
    expect(all.meta.since).toBeInstanceOf(Date);
    const ids = (await recordsOf(org.id)).map((record) => record.id);
    expect(all.data.map((row) => row.id).sort()).toEqual(ids.sort());
    const times = all.data.map((row) => row.openedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const kinds = async (role: RequestUser['role'], kind?: AlertCategory) =>
      (await alerts.records(org.actor(role), 1, 20, kind)).data
        .map((row) => row.category)
        .sort();
    expect(await kinds(OrgRole.INVENTORY_USER)).toEqual([
      'loans',
      'stock',
      'tasks',
    ]);
    expect(await kinds(OrgRole.INVENTORY_USER, 'billing')).toEqual([]);
    expect(await kinds(OrgRole.ADMIN, 'stock')).toEqual(['stock']);
  });

  it('pages on the server and links each item', async () => {
    const org = await world({ trial: false, limit: false });
    await scanner.scanOrganization(org.id);
    await setMinStock(org.product.id, 0);
    await scanner.scanOrganization(org.id);

    const page = await alerts.records(org.actor(), 2, 2);
    expect(page.meta).toMatchObject({
      total: 3,
      page: 2,
      limit: 2,
      totalPages: 2,
    });
    expect(page.data).toHaveLength(1);

    const hrefs = Object.fromEntries(
      (await alerts.records(org.actor(), 1, 20)).data.map((row) => [
        row.category,
        row.href,
      ]),
    );
    expect(hrefs).toEqual({
      stock: '/inventory',
      loans: '/loans',
      tasks: '/tasks',
    });
  });

  it('says nothing is recorded yet before the first scan', async () => {
    const org = await world();

    await expect(alerts.records(org.actor(), 1, 20)).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0, since: null },
    });
  });

  it('keeps recording since the first scan', async () => {
    const org = await world();
    await scanner.scanOrganization(org.id);
    const first = (await alerts.records(org.actor(), 1, 20)).meta.since;
    expect(first).toBeInstanceOf(Date);

    await scanner.scanOrganization(org.id);

    expect((await alerts.records(org.actor(), 1, 20)).meta.since).toEqual(
      first,
    );
  });

  it('forgets the read mark of an item solved while its reader was away', async () => {
    const org = await world({ trial: false, limit: false });
    const feed = await alerts.list(org.actor());
    await alerts.markRead(org.actor(), feed);
    const unread = async () =>
      (await alerts.list(org.actor()))
        .filter((alert) => alert.unread)
        .map((alert) => alert.id);
    expect(await unread()).toEqual([]);

    // Solved and back again, with the same facts, between two visits.
    await prisma.task.update({
      where: { id: org.task.id },
      data: { status: TaskStatus.COMPLETED },
    });
    await scanner.scanOrganization(org.id);
    await prisma.task.update({
      where: { id: org.task.id },
      data: { status: TaskStatus.PENDING },
    });

    expect(await unread()).toEqual(['tasks:overdue']);
  });

  it('keeps the mark of a category it could not read', async () => {
    const org = await world({ trial: false, limit: false });
    await alerts.markRead(org.actor(), await alerts.list(org.actor()));
    const broken = withoutLoans();

    await broken.feed.list(org.actor());
    await broken.scanner.scanOrganization(org.id);

    const feed = await alerts.list(org.actor());
    expect(feed.find((alert) => alert.id === 'loans:overdue')).toMatchObject({
      unread: false,
    });
  });
});
