import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  INestApplication,
  Injectable,
  NestInterceptor,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { tap } from 'rxjs/operators';
import request from 'supertest';
import { configureApp, configureErrorHandling } from '../../app-configuration';
import { AppModule } from '../../app.module';
import { ACCESS_SESSION_CLAIM } from '../../auth/auth.constants';
import { JwtAuthGuard } from '../../auth/jwt.strategy';

const seenByRoute: unknown[] = [];

@Injectable()
class RouteRecorder implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(tap((answer) => seenByRoute.push(answer)));
  }
}

/** Stands for an endpoint written tomorrow: nothing in it opts into S51. */
@Controller('cost-probe')
// eslint-disable-next-line meperpos/require-organization-guard -- test-only probe answering a literal, it reads no data
@UseGuards(JwtAuthGuard)
class NewEndpointController {
  @Get()
  @UseInterceptors(RouteRecorder)
  answer() {
    return { rows: [{ name: 'x', costPrice: '7', unitCost: '7' }] };
  }
}

/** Every `path=value` whose key names a cost, margin or profit. */
function costsIn(value: unknown, path = ''): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const at = path ? `${path}.${key}` : key;
    return /cost|profit|margin|cogs/i.test(key)
      ? [`${at}=${String(child)}`]
      : costsIn(child, at);
  });
}

function withoutCosts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCosts);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/cost|profit|margin|cogs/i.test(key))
      .map(([key, child]) => [key, withoutCosts(child)]),
  );
}

type Body = {
  [key: string]: unknown;
  message?: string;
  id?: string;
  saleNumber?: number;
  items?: { product: { salePrice: string } }[];
  quoteSnapshot?: { items: { resolvedUnitPrice: string }[] };
};

describe('Cashiers receive no cost (S51, HTTP)', () => {
  let app: INestApplication<Server>;
  const prisma = new PrismaClient();
  const tag = `cost-${randomUUID()}`;
  let organizationId: string;
  const userIds: string[] = [];
  const token: Record<'ADMIN' | 'CASHIER' | 'INVENTORY_USER', string> = {
    ADMIN: '',
    CASHIER: '',
    INVENTORY_USER: '',
  };
  let customerId: string;
  let productId: string;
  let saleId: string;
  let saleNumber: number;

  const get = async (role: keyof typeof token, url: string): Promise<Body> => {
    const res = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', token[role]);
    expect(res.status).toBe(200);
    return res.body as Body;
  };
  const post = async (
    role: keyof typeof token,
    url: string,
    body: object,
  ): Promise<Body> => {
    const res = await request(app.getHttpServer())
      .post(url)
      .set('Authorization', token[role])
      .send(body);
    expect([res.status, (res.body as Body).message]).toEqual([201, undefined]);
    return res.body as Body;
  };
  const sale = () => ({
    customerId,
    items: [{ productId, quantity: 1 }],
    payments: [{ method: 'CASH', amount: 5000 }],
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [NewEndpointController],
      providers: [RouteRecorder],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<Server>>({
      logger: false,
    });
    configureApp(app);
    configureErrorHandling(app);
    await app.init();

    const organization = await prisma.organization.create({
      data: {
        name: 'Cost visibility',
        slug: tag,
        plan: PlanType.PRO,
        locations: { create: [{ name: 'Principal', isDefault: true }] },
        sequences: {
          create: [{ type: 'SALE', year: new Date().getFullYear() }],
        },
      },
    });
    organizationId = organization.id;

    const jwt = app.get(JwtService);
    for (const role of Object.keys(token) as (keyof typeof token)[]) {
      const user = await prisma.user.create({
        data: {
          name: role,
          email: `${tag}-${role}@example.test`,
          password: 'not-a-login-credential',
          organizationUsers: {
            create: [{ organizationId, role: OrgRole[role] }],
          },
        },
      });
      userIds.push(user.id);
      const sessionId = randomUUID();
      await prisma.refreshToken.create({
        data: {
          userId: user.id,
          token: `${tag}-${sessionId}`,
          familyId: sessionId,
          organizationId,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      token[role] = `Bearer ${jwt.sign({
        sub: user.id,
        email: user.email,
        tokenVersion: user.tokenVersion,
        organizationId,
        role,
        [ACCESS_SESSION_CLAIM]: sessionId,
      })}`;
    }

    const category = await prisma.category.create({
      data: { name: 'General', organizationId },
    });
    customerId = (
      await prisma.customer.create({
        data: {
          name: 'Cliente',
          documentType: 'CC',
          documentNumber: '123',
          organizationId,
        },
      })
    ).id;
    productId = (
      await post('ADMIN', '/api/products', {
        name: 'Panela',
        sku: 'PAN-1',
        costPrice: 1234,
        salePrice: 5000,
        taxRate: 0,
        stock: 50,
        minStock: 2,
        categoryId: category.id,
      })
    ).id!;
    const created = await post('CASHIER', '/api/sales', sale());
    saleId = created.id!;
    saleNumber = created.saleNumber!;
  });

  afterAll(async () => {
    // Loan history is append-only by trigger; replica role lifts that for this
    // transaction so the spec can remove its own rows.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `SET LOCAL session_replication_role = replica`,
      );
      for (const table of [
        'InventoryMovement',
        'Payment',
        'SaleItem',
        'MoneyLoanEvent',
        'PosLoanSaleReservation',
        'PosLoanSaleIntent',
        'Sale',
        'MoneyLoan',
        'ProductStock',
        'Product',
        'Category',
        'Customer',
        'AuditLog',
        'OrganizationSequence',
        'OrganizationUser',
      ]) {
        await tx.$executeRawUnsafe(
          `DELETE FROM "${table}" WHERE "organizationId" = $1`,
          organizationId,
        );
      }
    });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  it.each([
    ['GET /products', () => '/api/products', 'data.0.costPrice=1234'],
    ['GET /products/:id', () => `/api/products/${productId}`, 'costPrice=1234'],
    ['GET /sales', () => '/api/sales', 'data.0.items.0.costPriceSnapshot=1234'],
    [
      'GET /sales/:id',
      () => `/api/sales/${saleId}`,
      'items.0.costPriceSnapshot=1234',
    ],
    [
      'GET /sales/number/:n',
      () => `/api/sales/number/${saleNumber}`,
      'items.0.costPriceSnapshot=1234',
    ],
    [
      'GET /customers/:id',
      () => `/api/customers/${customerId}`,
      'sales.0.items.0.costPriceSnapshot=1234',
    ],
  ])(
    '%s: the administrator reads the cost, the cashier the same answer without it',
    async (_name, url, cost) => {
      const admin = await get('ADMIN', url());
      const cashier = await get('CASHIER', url());

      expect(costsIn(admin)).toEqual(
        expect.arrayContaining([cost, expect.stringMatching(/costPrice=1234/)]),
      );
      expect(costsIn(cashier)).toEqual([]);
      expect(cashier).toEqual(withoutCosts(admin));
    },
  );

  it('POST /sales: the sale just registered carries the cost only to the administrator', async () => {
    const cashier = await post('CASHIER', '/api/sales', sale());
    const admin = await post('ADMIN', '/api/sales', sale());

    expect(costsIn(cashier)).toEqual([]);
    expect(cashier.items?.[0].product.salePrice).toBe('5000');
    expect(costsIn(admin)).toEqual(
      expect.arrayContaining(['items.0.costPriceSnapshot=1234']),
    );
    // What was stored keeps the cost: the administrator reads the cashier sale.
    expect(costsIn(await get('ADMIN', `/api/sales/${cashier.id}`))).toEqual(
      expect.arrayContaining(['items.0.costPriceSnapshot=1234']),
    );
  });

  it.each([
    ['CASHIER', []],
    ['ADMIN', ['quoteSnapshot.items.0.costPriceSnapshot=1234.00']],
  ] as const)(
    'POST /loans/pos-initiation and its replay, as %s',
    async (role, costs) => {
      const body = {
        customerId,
        requestKey: `${tag}-${role}`.slice(-60),
        issuedAt: '2026-10-09',
        reason: 'Venta financiada',
        items: [{ productId, quantity: 1 }],
      };

      const first = await post(role, '/api/loans/pos-initiation', body);
      const replayed = await post(role, '/api/loans/pos-initiation', body);

      expect(costsIn(first)).toEqual(costs);
      expect(replayed).toEqual(first);
      expect(replayed.quoteSnapshot?.items[0].resolvedUnitPrice).toBe(
        '5000.00',
      );
    },
  );

  it('keeps what an inventory user receives', async () => {
    const answer = await get('INVENTORY_USER', `/api/products/${productId}`);

    expect(costsIn(answer)).toEqual(['costPrice=1234']);
  });

  it('covers an endpoint that does nothing for it, after the route has seen the whole answer', async () => {
    const answer = await get('CASHIER', '/api/cost-probe');

    expect(answer).toEqual({ rows: [{ name: 'x' }] });
    expect(seenByRoute.at(-1)).toEqual({
      rows: [{ name: 'x', costPrice: '7', unitCost: '7' }],
    });
  });
});
