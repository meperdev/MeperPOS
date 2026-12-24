import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  OrgRole,
  PlanType,
  Prisma,
  PrismaClient,
  type Product,
} from '@prisma/client';
import request from 'supertest';
import { configureApp, configureErrorHandling } from '../app-configuration';
import { AppModule } from '../app.module';
import { ACCESS_SESSION_CLAIM } from '../auth/auth.constants';
import type { OrgAlert } from './alerts.types';

/** Read marks kept on the server (S50.3), through the public routes. */
describe('Alert read marks (HTTP integration)', () => {
  let app: INestApplication<Server>;
  const prisma = new PrismaClient();
  const prefix = `alert-marks-${randomUUID()}`;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<Server>>({
      logger: false,
    });
    configureApp(app);
    configureErrorHandling(app);
    await app.init();
  });

  afterAll(async () => {
    const where = { organizationId: { in: organizationIds } };
    await prisma.task.deleteMany({ where });
    await prisma.product.deleteMany({ where });
    await prisma.category.deleteMany({ where });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  async function sign(
    organizationId: string,
    role: OrgRole,
    userId?: string,
  ): Promise<{ token: string; userId: string }> {
    let id = userId;
    if (!id) {
      const user = await prisma.user.create({
        data: {
          email: `${prefix}-${userIds.length}@example.test`,
          password: 'not-a-login-credential',
          name: role,
        },
      });
      userIds.push(user.id);
      id = user.id;
    }
    await prisma.organizationUser.create({
      data: { userId: id, organizationId, role },
    });
    const sessionId = randomUUID();
    const row: Prisma.RefreshTokenCreateManyInput = {
      userId: id,
      token: `alert-marks-${sessionId}`,
      familyId: sessionId,
      organizationId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    };
    await prisma.refreshToken.createMany({ data: [row] });
    const token = app.get(JwtService).sign({
      sub: id,
      email: `${role}@example.test`,
      tokenVersion: 0,
      organizationId,
      role,
      [ACCESS_SESSION_CLAIM]: sessionId,
    });
    return { token: `Bearer ${token}`, userId: id };
  }

  /** An organization with two low products and one overdue task. */
  async function world(status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
    const organization = await prisma.organization.create({
      data: {
        name: prefix,
        slug: `${prefix}-${organizationIds.length}`,
        // PRO: no plan-limit notice of its own.
        plan: PlanType.PRO,
        status,
      },
    });
    organizationIds.push(organization.id);
    const category = await prisma.category.create({
      data: { name: 'Bebidas', organizationId: organization.id },
    });
    const products: Product[] = [];
    for (const [sku, stock] of [
      ['A', 1],
      ['B', 1],
      ['C', 10],
    ] as const) {
      products.push(
        await prisma.product.create({
          data: {
            name: sku,
            sku,
            costPrice: 1,
            salePrice: 2,
            stock,
            minStock: 3,
            categoryId: category.id,
            organizationId: organization.id,
          },
        }),
      );
    }
    const admin = await sign(organization.id, OrgRole.ADMIN);
    const task = await prisma.task.create({
      data: {
        organizationId: organization.id,
        createdById: admin.userId,
        title: 'Inventario',
        dueDate: new Date('2026-01-20T00:00:00.000Z'),
      },
    });
    // The minimum moves, not the stock: a trigger lets only the site balances
    // change the stock.
    const setLow = (product: number, low: boolean) =>
      prisma.product.update({
        where: { id: products[product].id },
        data: { minStock: low ? 20 : 0 },
      });
    return { id: organization.id, admin, task, products, setLow };
  }

  const feed = async (token: string): Promise<OrgAlert[]> => {
    const response = await request(app.getHttpServer())
      .get('/api/alerts')
      .set('Authorization', token)
      .expect(200);
    return response.body as OrgAlert[];
  };
  const unread = async (token: string) =>
    (await feed(token))
      .filter((alert) => alert.unread === true)
      .map((alert) => alert.id)
      .sort();
  const post = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/alerts/read')
      .set('Authorization', token)
      .send(body);
  const read = async (token: string, alerts?: OrgAlert[]) => {
    const notices = (alerts ?? (await feed(token))).map(
      ({ id, revision, members }) => ({ id, revision, members }),
    );
    await post(token, { notices }).expect(204);
  };
  const marksOf = (organizationId: string) =>
    prisma.alertReadMark.findMany({
      where: { organizationId },
      orderBy: [{ userId: 'asc' }, { alertId: 'asc' }],
    });

  it('only adds `unread` to the feed, and asking marks nothing', async () => {
    const org = await world();

    const first = await feed(org.admin.token);
    expect(first.map((alert) => alert.unread)).toEqual([true, true]);
    for (const alert of first) {
      expect(Object.keys(alert)).toEqual(
        expect.arrayContaining([
          'id',
          'category',
          'severity',
          'title',
          'detail',
          'href',
          'revision',
          'unread',
        ]),
      );
    }
    expect(await unread(org.admin.token)).toEqual([
      'stock:low',
      'tasks:overdue',
    ]);
    expect(await marksOf(org.id)).toEqual([]);
  });

  it('marks only what the person saw', async () => {
    const org = await world();
    const seen = await feed(org.admin.token);
    // Appears between looking and pressing.
    await org.setLow(2, true);

    await read(org.admin.token, seen);

    expect(await unread(org.admin.token)).toEqual(['stock:low']);
  });

  it('rings only when a product joins the set read', async () => {
    const org = await world();
    await read(org.admin.token);
    expect(await unread(org.admin.token)).toEqual([]);

    await org.setLow(0, false);
    expect(await unread(org.admin.token)).toEqual([]);
    const [mark] = (await marksOf(org.id)).filter(
      (row) => row.alertId === 'stock:low',
    );
    expect(mark.members).toEqual([org.products[1].id]);

    await org.setLow(0, true);
    expect(await unread(org.admin.token)).toEqual(['stock:low']);
  });

  it('is unread again when solved and back with the same revision', async () => {
    const org = await world();
    await read(org.admin.token);
    const setTask = (status: 'PENDING' | 'COMPLETED') =>
      prisma.task.update({ where: { id: org.task.id }, data: { status } });

    await setTask('COMPLETED');
    await feed(org.admin.token);
    expect((await marksOf(org.id)).map((row) => row.alertId)).toEqual([
      'stock:low',
    ]);
    await setTask('PENDING');

    expect(await unread(org.admin.token)).toEqual(['tasks:overdue']);
  });

  it('keeps the marks of each user apart', async () => {
    const org = await world();
    const colleague = await sign(org.id, OrgRole.ADMIN);

    await read(org.admin.token);

    expect(await unread(org.admin.token)).toEqual([]);
    expect(await unread(colleague.token)).toEqual([
      'stock:low',
      'tasks:overdue',
    ]);
  });

  it('writes only under the organization of the session', async () => {
    const org = await world();
    const other = await world();
    const elsewhere = await sign(other.id, OrgRole.ADMIN, org.admin.userId);

    // Sent from the first organization with what the other one shows.
    await read(org.admin.token, await feed(elsewhere.token));

    expect(await marksOf(other.id)).toEqual([]);
    expect(await unread(elsewhere.token)).toEqual([
      'stock:low',
      'tasks:overdue',
    ]);
    // The task notice has the other organization's revision: still unread here.
    expect(await unread(org.admin.token)).toEqual([
      'stock:low',
      'tasks:overdue',
    ]);
  });

  it('keeps no mark for a kind the role cannot see', async () => {
    const org = await world();
    const cashier = await sign(org.id, OrgRole.CASHIER);
    const inventory = await sign(org.id, OrgRole.INVENTORY_USER);
    const notice = (id: string) => ({ id, revision: 'r' });

    await post(cashier.token, {
      notices: [notice('stock:low'), notice('billing:past-due')],
    }).expect(204);
    await post(inventory.token, {
      notices: [notice('limits:users:at-limit'), notice('billing:trial')],
    }).expect(204);

    expect(await marksOf(org.id)).toEqual([]);
  });

  it.each([
    ['no list', {}],
    ['an unknown notice', { notices: [{ id: 'stock:else', revision: 'r' }] }],
    ['no revision', { notices: [{ id: 'stock:low' }] }],
    [
      'a long revision',
      { notices: [{ id: 'stock:low', revision: 'r'.repeat(65) }] },
    ],
    ['a list where a notice goes', { notices: [[]] }],
    [
      'members that are not a list',
      { notices: [{ id: 'stock:low', revision: 'r', members: 'p1' }] },
    ],
    [
      'a long member',
      {
        notices: [
          { id: 'stock:low', revision: 'r', members: ['p'.repeat(65)] },
        ],
      },
    ],
    [
      'null members',
      { notices: [{ id: 'stock:low', revision: 'r', members: null }] },
    ],
    [
      'too many notices',
      {
        notices: Array.from({ length: 22 }, () => ({
          id: 'stock:low',
          revision: 'r',
        })),
      },
    ],
    [
      'a field nobody asked for',
      { notices: [{ id: 'stock:low', revision: 'r', userId: 'x' }] },
    ],
  ])('refuses %s and stores nothing', async (_, body) => {
    const org = await world();

    await post(org.admin.token, body).expect(400);

    expect(await marksOf(org.id)).toEqual([]);
  });

  it('refuses a request without a session', async () => {
    // The global CSRF guard answers first: no bearer and no CSRF token.
    await request(app.getHttpServer())
      .post('/api/alerts/read')
      .send({ notices: [] })
      .expect(403);
    await request(app.getHttpServer())
      .post('/api/alerts/read')
      .set('Authorization', 'Bearer not-a-token')
      .send({ notices: [] })
      .expect(401);
  });

  it('lets a suspended organization read its notices', async () => {
    const org = await world('SUSPENDED');

    await read(org.admin.token);

    expect(await unread(org.admin.token)).toEqual([]);
  });

  it('reads a set too large to send, by its revision', async () => {
    const org = await world();
    const low = (await feed(org.admin.token)).find(
      (n) => n.id === 'stock:low',
    )!;
    const mark = (body: object) =>
      request(app.getHttpServer())
        .post('/api/alerts/read')
        .set('Authorization', org.admin.token)
        .send({ notices: [{ id: low.id, revision: low.revision, ...body }] });

    // The largest set the endpoint accepts fits in a request.
    const members = Array.from({ length: 2000 }, () => randomUUID());
    await mark({ members }).expect(204);
    await mark({ members: [...members, 'one-more'] }).expect(400);

    await mark({}).expect(204);
    const after = (await feed(org.admin.token)).find((n) => n.id === low.id);
    expect(after?.unread).toBe(false);
  });

  it('forgets the marks with their user', async () => {
    const org = await world();
    const leaver = await sign(org.id, OrgRole.ADMIN);
    await read(leaver.token);
    expect(await marksOf(org.id)).toHaveLength(2);

    await prisma.user.delete({ where: { id: leaver.userId } });

    expect(await marksOf(org.id)).toEqual([]);
  });

  it('serves the history to the roles of the page only, with a closed filter', async () => {
    const org = await world();
    const cashier = await sign(org.id, OrgRole.CASHIER);
    const get = (token: string, query = '') =>
      request(app.getHttpServer())
        .get(`/api/alerts/history${query}`)
        .set('Authorization', token);

    const response = await get(org.admin.token, '?page=1&limit=5').expect(200);
    expect(response.body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 5, totalPages: 0, since: null },
    });
    await get(cashier.token).expect(403);
    await get(org.admin.token, '?category=payroll').expect(400);
    await get(org.admin.token, '?category=stock').expect(200);
  });
});
