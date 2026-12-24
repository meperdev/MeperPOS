import { BadRequestException } from '@nestjs/common';
import { OrgRole, PlanType, Prisma, PrismaClient } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { CacheService } from '../common/services/cache.service';
import { SequenceService } from '../common/sequences/sequence.service';
import { ReceiptsService } from '../receipts/receipts.service';
import { SettingsService } from '../settings/settings.service';
import { SalesService } from './sales.service';

jest.setTimeout(30_000);

/**
 * S13: a sale may name the register it was charged at; the register must be
 * active, of the sale's organization and of the sale's operational site, or
 * the sale is rejected whole — no sale row, no stock movement. Driven
 * through SalesService against the real test database.
 */
describe('SalesService — cash register of the sale site (S13, integration)', () => {
  let prisma: PrismaClient;
  let salesService: SalesService;
  const organizationIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

  interface Tenant {
    organizationId: string;
    actor: RequestUser;
    productId: string;
    defaultSiteId: string;
    registerId: string;
  }

  async function openTenant(tag: string): Promise<Tenant> {
    const organization = await prisma.organization.create({
      data: {
        name: `sales-register ${tag}`,
        slug: `sales-register-${stamp}-${tag}`,
        plan: PlanType.PRO,
        active: true,
      },
    });
    organizationIds.push(organization.id);
    const user = await prisma.user.create({
      data: {
        email: `sales-register-${stamp}-${tag}@example.test`,
        password: 'hash',
        name: `Actor ${tag}`,
        tokenVersion: 0,
      },
    });
    userIds.push(user.id);
    await prisma.organizationUser.create({
      data: {
        userId: user.id,
        organizationId: organization.id,
        role: OrgRole.ADMIN,
      },
    });
    const category = await prisma.category.create({
      data: { name: `Cat ${tag}`, organizationId: organization.id },
    });
    await prisma.organizationSequence.create({
      data: {
        organizationId: organization.id,
        type: 'SALE',
        prefix: 'REC',
        currentNumber: 0,
        year: new Date().getFullYear(),
      },
    });
    const product = await prisma.product.create({
      data: {
        name: `Producto ${tag}`,
        sku: `SALES-REGISTER-${stamp}-${tag}`,
        salePrice: new Prisma.Decimal(1000),
        costPrice: new Prisma.Decimal(500),
        taxRate: new Prisma.Decimal(0),
        stock: 100,
        minStock: 1,
        active: true,
        categoryId: category.id,
        organizationId: organization.id,
      },
    });
    // Creating the product provisions the default site (database trigger);
    // read it back instead of assuming it.
    const defaultSite = await prisma.location.findFirstOrThrow({
      where: { organizationId: organization.id, isDefault: true },
      select: { id: true },
    });
    const register = await prisma.cashRegister.create({
      data: {
        name: 'Caja Principal',
        organizationId: organization.id,
        locationId: defaultSite.id,
        isDefault: true,
      },
    });
    return {
      organizationId: organization.id,
      actor: {
        userId: user.id,
        email: user.email,
        organizationId: organization.id,
        role: OrgRole.ADMIN,
        tokenVersion: 0,
        isSuperAdmin: false,
      },
      productId: product.id,
      defaultSiteId: defaultSite.id,
      registerId: register.id,
    };
  }

  const saleDto = (tenant: Tenant, extra: Record<string, unknown> = {}) => ({
    items: [{ productId: tenant.productId, quantity: 1 }],
    payments: [{ method: 'CASH' as const, amount: 1000 }],
    ...extra,
  });

  const saleCount = (organizationId: string) =>
    prisma.sale.count({ where: { organizationId } });

  const productStock = (productId: string) =>
    prisma.product
      .findUniqueOrThrow({ where: { id: productId }, select: { stock: true } })
      .then((row) => row.stock);

  beforeAll(() => {
    prisma = new PrismaClient();
    salesService = new SalesService(
      prisma as never,
      new CacheService(),
      new SettingsService(
        prisma as never,
        {
          uploadImage: jest.fn(),
        } as never,
      ),
      new SequenceService(),
      new ReceiptsService(),
    );
  });

  afterAll(async () => {
    const scope = { organizationId: { in: organizationIds } };
    await prisma.inventoryMovement.deleteMany({ where: scope });
    await prisma.payment.deleteMany({ where: scope });
    await prisma.saleItem.deleteMany({ where: scope });
    await prisma.fiscalDocument.deleteMany({ where: scope });
    await prisma.sale.deleteMany({ where: scope });
    if (organizationIds.length > 0) {
      await prisma.organization.deleteMany({
        where: { id: { in: organizationIds } },
      });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it('records the register when it is active at the sale site', async () => {
    const tenant = await openTenant('valid');
    const sale = await salesService.create(
      saleDto(tenant, {
        locationId: tenant.defaultSiteId,
        cashRegisterId: tenant.registerId,
      }),
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(sale.cashRegisterId).toBe(tenant.registerId);
    await expect(saleCount(tenant.organizationId)).resolves.toBe(1);
  });

  it('replays the first sale when a retry of the same requestKey names another register', async () => {
    const tenant = await openTenant('retry-register');
    const fallbackRegister = await prisma.cashRegister.create({
      data: {
        name: 'Caja 2',
        organizationId: tenant.organizationId,
        locationId: tenant.defaultSiteId,
      },
    });
    const requestKey = `retry-register-${Date.now()}`;
    const attempt = (cashRegisterId: string) =>
      salesService.create(
        saleDto(tenant, {
          locationId: tenant.defaultSiteId,
          cashRegisterId,
          requestKey,
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      );
    const stockBefore = await productStock(tenant.productId);

    const first = await attempt(tenant.registerId);
    const retry = await attempt(fallbackRegister.id);

    expect(retry.id).toBe(first.id);
    expect(retry.cashRegisterId).toBe(tenant.registerId);
    await expect(saleCount(tenant.organizationId)).resolves.toBe(1);
    await expect(productStock(tenant.productId)).resolves.toBe(stockBefore - 1);
  });

  it('keeps legacy sales without a register working, with a null register', async () => {
    const tenant = await openTenant('legacy');
    const sale = await salesService.create(
      saleDto(tenant, { locationId: tenant.defaultSiteId }),
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(sale.cashRegisterId).toBeNull();
  });

  it('rejects a register of another site and writes nothing', async () => {
    const tenant = await openTenant('wrong-site');
    const otherSite = await prisma.location.create({
      data: {
        organizationId: tenant.organizationId,
        name: 'Sucursal Norte',
        type: 'STORE',
      },
      select: { id: true },
    });
    const foreignSiteRegister = await prisma.cashRegister.create({
      data: {
        name: 'Caja Norte',
        organizationId: tenant.organizationId,
        locationId: otherSite.id,
      },
    });
    const stockBefore = await productStock(tenant.productId);

    const rejection: unknown = await salesService
      .create(
        saleDto(tenant, {
          locationId: tenant.defaultSiteId,
          cashRegisterId: foreignSiteRegister.id,
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      )
      .catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(BadRequestException);
    // Every named-register precondition refuses with this one shared text
    // (S16 readability): pinning it here keeps the constant from drifting.
    expect((rejection as Error).message).toBe(
      'La caja indicada no está activa en la sede de la venta',
    );

    await expect(saleCount(tenant.organizationId)).resolves.toBe(0);
    await expect(productStock(tenant.productId)).resolves.toBe(stockBefore);
  });

  it('rejects an inactive register and writes nothing', async () => {
    const tenant = await openTenant('inactive');
    await prisma.cashRegister.update({
      where: { id: tenant.registerId },
      data: { active: false },
    });
    const stockBefore = await productStock(tenant.productId);

    await expect(
      salesService.create(
        saleDto(tenant, {
          locationId: tenant.defaultSiteId,
          cashRegisterId: tenant.registerId,
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(saleCount(tenant.organizationId)).resolves.toBe(0);
    await expect(productStock(tenant.productId)).resolves.toBe(stockBefore);
  });

  it('rejects a register of another organization and writes nothing', async () => {
    const tenant = await openTenant('foreign-org');
    const other = await openTenant('foreign-owner');

    await expect(
      salesService.create(
        saleDto(tenant, {
          locationId: tenant.defaultSiteId,
          cashRegisterId: other.registerId,
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(saleCount(tenant.organizationId)).resolves.toBe(0);
  });

  it('rejects a sale at a non-operational site naming its register, writing nothing', async () => {
    const tenant = await openTenant('paused-site');
    const pausedSite = await prisma.location.create({
      data: {
        organizationId: tenant.organizationId,
        name: 'Sede pausada',
        type: 'STORE',
        active: false,
        deactivatedByPlan: true,
      },
      select: { id: true },
    });
    const pausedRegister = await prisma.cashRegister.create({
      data: {
        name: 'Caja pausada',
        organizationId: tenant.organizationId,
        locationId: pausedSite.id,
      },
    });
    const stockBefore = await productStock(tenant.productId);

    await expect(
      salesService.create(
        saleDto(tenant, {
          locationId: pausedSite.id,
          cashRegisterId: pausedRegister.id,
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(saleCount(tenant.organizationId)).resolves.toBe(0);
    await expect(productStock(tenant.productId)).resolves.toBe(stockBefore);
  });

  it('treats a null cashRegisterId as omitted: sale without a register (B1)', async () => {
    const tenant = await openTenant('null-register');
    const sale = await salesService.create(
      saleDto(tenant, {
        locationId: tenant.defaultSiteId,
        cashRegisterId: null,
      }),
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(sale.cashRegisterId).toBeNull();
    await expect(saleCount(tenant.organizationId)).resolves.toBe(1);
  });

  it('rejects an empty cashRegisterId with 400 and writes nothing (B1)', async () => {
    const tenant = await openTenant('empty-register');
    const stockBefore = await productStock(tenant.productId);
    await expect(
      salesService.create(
        saleDto(tenant, {
          locationId: tenant.defaultSiteId,
          cashRegisterId: '',
        }),
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(saleCount(tenant.organizationId)).resolves.toBe(0);
    await expect(productStock(tenant.productId)).resolves.toBe(stockBefore);
  });

  it('replays the same sale for the same requestKey and register (idempotency pin)', async () => {
    const tenant = await openTenant('replay-register');
    const request = {
      locationId: tenant.defaultSiteId,
      cashRegisterId: tenant.registerId,
      requestKey: 'sales-register-replay-key',
    };
    const first = await salesService.create(
      saleDto(tenant, request),
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    const replay = await salesService.create(
      saleDto(tenant, request),
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(replay.id).toBe(first.id);
    expect(replay.cashRegisterId).toBe(tenant.registerId);
    await expect(saleCount(tenant.organizationId)).resolves.toBe(1);
  });
});
