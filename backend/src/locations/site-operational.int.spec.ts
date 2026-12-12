import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { SequenceService } from '../common/sequences/sequence.service';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { AdminService } from '../admin/admin.service';
import { LoansService } from '../loans/loans.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { ProductsService } from '../products/products.service';
import { PurchaseOrdersService } from '../purchase-orders/purchase-orders.service';
import { ReceiptsService } from '../receipts/receipts.service';
import { SalesService } from '../sales/sales.service';
import { SettingsService } from '../settings/settings.service';
import { CacheService } from '../common/services/cache.service';
import { TransfersService } from '../transfers/transfers.service';
import { LocationsService } from './locations.service';
import { resolveWritableSiteWithin } from './authorized-site';

jest.setTimeout(60_000);

/**
 * S11/S12 against the real test database (meperpos_test via global setup):
 * the shared operational-site predicate — active AND (within the sites
 * limit OR the default site) — gates every write path that takes a
 * `locationId`, the admin plan-choice deactivates the sites it does not
 * keep, and upgrading reactivates exactly the plan-deactivated sites.
 * Within-limit behavior is pinned unchanged alongside each rejection.
 */
const NOT_OPERATIONAL = 'La sede seleccionada no está operativa';

describe('Operational sites (S11/S12 integration)', () => {
  let prisma: PrismaClient;
  let locations: LocationsService;
  let planLimits: PlanLimitService;
  let sales: SalesService;
  let purchaseOrders: PurchaseOrdersService;
  let products: ProductsService;
  let transfers: TransfersService;
  let loans: LoansService;
  let adminService: AdminService;

  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

  interface Tenant {
    organizationId: string;
    actor: RequestUser;
    defaultSiteId: string;
    siteIds: string[];
    productId: string;
    categoryId: string;
  }

  async function makeTenant(
    plan: PlanType,
    siteCount: number,
    options: { stockPerSite?: number } = {},
  ): Promise<Tenant> {
    const unique = `${stamp}-${randomUUID()}`;
    const organization = await prisma.organization.create({
      data: { name: unique, slug: unique, plan, active: true },
    });
    orgIds.push(organization.id);
    const user = await prisma.user.create({
      data: {
        email: `${unique}@example.test`,
        password: 'not-a-login-credential',
        name: unique,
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
    const siteIds: string[] = [];
    for (let index = 0; index < siteCount; index += 1) {
      const site = await prisma.location.create({
        data: {
          organizationId: organization.id,
          name: `Site ${index}`,
          isDefault: index === 0,
          createdAt: new Date(Date.UTC(2026, 0, index + 1)),
        },
      });
      siteIds.push(site.id);
    }
    const category = await prisma.category.create({
      data: { name: unique, organizationId: organization.id },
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
        organizationId: organization.id,
        categoryId: category.id,
        type: 'PRODUCT',
        tracksStock: true,
        sku: randomUUID(),
        name: unique,
        costPrice: 500,
        salePrice: 1000,
        taxRate: 0,
        stock: 0,
      },
    });
    for (const siteId of siteIds) {
      // The product insert trigger already opened the default-site row.
      await prisma.productStock.upsert({
        where: {
          productId_locationId: { productId: product.id, locationId: siteId },
        },
        create: {
          productId: product.id,
          locationId: siteId,
          organizationId: organization.id,
          stock: options.stockPerSite ?? 10,
          reservedStock: 0,
        },
        update: { stock: options.stockPerSite ?? 10 },
      });
    }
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
      defaultSiteId: siteIds[0],
      siteIds,
      productId: product.id,
      categoryId: category.id,
    };
  }

  const siteRow = (locationId: string) =>
    prisma.location.findUniqueOrThrow({
      where: { id: locationId },
      select: { active: true, deactivatedByPlan: true, isDefault: true },
    });

  const stockAt = async (productId: string, locationId: string) =>
    (
      await prisma.productStock.findUniqueOrThrow({
        where: { productId_locationId: { productId, locationId } },
        select: { stock: true, reservedStock: true },
      })
    ).stock;

  const resolve = (tenant: Tenant, locationId: string) =>
    prisma.$transaction((tx) =>
      resolveWritableSiteWithin(tx, tenant.actor, locationId),
    );

  beforeAll(() => {
    prisma = new PrismaClient();
    planLimits = new PlanLimitService(prisma as never);
    locations = new LocationsService(prisma as never, planLimits);
    sales = new SalesService(
      prisma as never,
      new CacheService(),
      new SettingsService(prisma as never, { uploadImage: jest.fn() } as never),
      new SequenceService(),
      new ReceiptsService(),
    );
    purchaseOrders = new PurchaseOrdersService(
      prisma as never,
      new SequenceService(),
    );
    products = new ProductsService(
      prisma as never,
      { uploadImage: jest.fn() } as never,
      planLimits as never,
    );
    transfers = new TransfersService(prisma as never, new SequenceService());
    loans = new LoansService(prisma as never, new SequenceService());
    adminService = new AdminService(
      prisma as never,
      {
        revokeOrganizationTokens: jest.fn().mockResolvedValue(undefined),
      } as never,
      planLimits as never,
      {
        enabledModulesByOrganization: jest.fn().mockResolvedValue(new Map()),
      } as never,
    );
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it('rejects an inactive site but allows an active within-limit site (predicate)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const [, second] = tenant.siteIds;
    await expect(resolve(tenant, second)).resolves.toEqual({
      organizationId: tenant.organizationId,
      locationId: second,
    });

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    await expect(resolve(tenant, second)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
  });

  it('operates only the default site while the org is over its sites limit (S12 runtime rule)', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 3);
    const [, second] = tenant.siteIds;
    await expect(resolve(tenant, second)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
    await expect(resolve(tenant, tenant.defaultSiteId)).resolves.toEqual({
      organizationId: tenant.organizationId,
      locationId: tenant.defaultSiteId,
    });
  });

  it('never allows the default site to be inactive (database check)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 1);
    await expect(
      prisma.location.update({
        where: { id: tenant.defaultSiteId },
        data: { active: false },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.location.update({
        where: { id: tenant.defaultSiteId },
        data: { deactivatedByPlan: true },
      }),
    ).rejects.toThrow();
    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
    });
  });

  it('pos-context lists only operational STORE sites and flags a cashier with none', async () => {
    // BASIC allows 2 sites; four seeded with one inactive leaves three
    // active, so over the limit only the default operates.
    const tenant = await makeTenant(PlanType.BASIC, 4);
    await prisma.location.update({
      where: { id: tenant.siteIds[1] },
      data: { active: false },
    });
    const context = await locations.posContext(tenant.actor);
    expect(context.locations.map((site) => site.id)).toEqual([
      tenant.defaultSiteId,
    ]);
    expect(context.checkoutLocationId).toBe(tenant.defaultSiteId);

    // A cashier assigned only to the inactive site has no operational site.
    const cashierUser = await prisma.user.create({
      data: {
        email: `${stamp}-only-inactive-${randomUUID()}@example.test`,
        password: 'not-a-login-credential',
        name: 'only-inactive',
        tokenVersion: 0,
      },
    });
    userIds.push(cashierUser.id);
    await prisma.organizationUser.create({
      data: {
        userId: cashierUser.id,
        organizationId: tenant.organizationId,
        role: OrgRole.CASHIER,
      },
    });
    await prisma.membershipLocation.deleteMany({
      where: { userId: cashierUser.id },
    });
    await prisma.membershipLocation.create({
      data: {
        userId: cashierUser.id,
        organizationId: tenant.organizationId,
        locationId: tenant.siteIds[1],
      },
    });
    const cashier: RequestUser = {
      userId: cashierUser.id,
      email: cashierUser.email,
      organizationId: tenant.organizationId,
      role: OrgRole.CASHIER,
      tokenVersion: 0,
      isSuperAdmin: false,
    };
    const cashierContext = await locations.posContext(cashier);
    expect(cashierContext.locations).toEqual([]);
    expect(cashierContext).toMatchObject({ hasOperationalSite: false });
  });

  it('rejects a sale at an inactive site with nothing written, and sells at an operational one', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const sell = (locationId: string, requestKey: string) =>
      sales.create(
        {
          items: [{ productId: tenant.productId, quantity: 2 }],
          payments: [{ method: 'CASH' as const, amount: 2000 }],
          locationId,
          requestKey,
        } as never,
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      );

    await expect(sell(second, `ok-${randomUUID()}`)).resolves.toBeTruthy();
    expect(await stockAt(tenant.productId, second)).toBe(8);

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    const salesBefore = await prisma.sale.count({
      where: { organizationId: tenant.organizationId },
    });
    await expect(sell(second, `no-${randomUUID()}`)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
    expect(
      await prisma.sale.count({
        where: { organizationId: tenant.organizationId },
      }),
    ).toBe(salesBefore);
    expect(await stockAt(tenant.productId, second)).toBe(8);
  });

  it('allows cancelling a sale at its now-inactive origin and restores its stock there (L11 undo leg)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const sale = await sales.create(
      {
        items: [{ productId: tenant.productId, quantity: 2 }],
        payments: [{ method: 'CASH' as const, amount: 2000 }],
        locationId: second,
        requestKey: `cancel-ok-${randomUUID()}`,
      } as never,
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(await stockAt(tenant.productId, second)).toBe(8);

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    const cancelled = await sales.update(
      sale.id,
      { status: 'CANCELLED', cancelReason: 'Cliente arrepentido' },
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(cancelled).toMatchObject({ status: 'CANCELLED' });
    expect(await stockAt(tenant.productId, second)).toBe(10);
    await expect(
      prisma.sale.findUniqueOrThrow({ where: { id: sale.id } }),
    ).resolves.toMatchObject({ status: 'CANCELLED' });
  });

  it('rejects a purchase-order receipt at an inactive site and receives at an operational one', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const supplier = await prisma.supplier.create({
      data: {
        name: `${stamp}-supplier-${randomUUID()}`,
        documentNumber: randomUUID(),
        organizationId: tenant.organizationId,
      },
    });
    let orderSeq = 0;
    const makeOrder = async () => {
      orderSeq += 1;
      return prisma.purchaseOrder.create({
        data: {
          organizationId: tenant.organizationId,
          supplierId: supplier.id,
          createdById: tenant.actor.userId,
          orderNumber: 9000 + orderSeq,
          status: 'PENDING',
          confirmedAt: new Date(),
          items: {
            create: {
              organizationId: tenant.organizationId,
              productId: tenant.productId,
              qtyOrdered: 5,
              unitCost: 100,
              subtotal: 500,
            },
          },
        },
        include: { items: true },
      });
    };

    const first = await makeOrder();
    await purchaseOrders.receive(
      first.id,
      {
        items: [{ itemId: first.items[0].id, qtyReceivedNow: 5 }],
        locationId: second,
      } as never,
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(await stockAt(tenant.productId, second)).toBe(15);

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    const secondOrder = await makeOrder();
    await expect(
      purchaseOrders.receive(
        secondOrder.id,
        {
          items: [{ itemId: secondOrder.items[0].id, qtyReceivedNow: 5 }],
          locationId: second,
        } as never,
        tenant.actor.userId,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toMatchObject({ status: 400, message: NOT_OPERATIONAL });
    expect(await stockAt(tenant.productId, second)).toBe(15);
    const stored = await prisma.purchaseOrderItem.findUniqueOrThrow({
      where: { id: secondOrder.items[0].id },
      select: { qtyReceived: true },
    });
    expect(stored.qtyReceived).toBe(0);
  });

  it('rejects a stock adjustment at an inactive site and adjusts at an operational one', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];

    await products.adjustSiteStock(
      tenant.productId,
      { locationId: second, quantity: 2, reason: 'conteo' } as never,
      tenant.actor,
    );
    expect(await stockAt(tenant.productId, second)).toBe(12);

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    await expect(
      products.adjustSiteStock(
        tenant.productId,
        { locationId: second, quantity: 2, reason: 'conteo' } as never,
        tenant.actor,
      ),
    ).rejects.toMatchObject({ status: 400, message: NOT_OPERATIONAL });
    expect(await stockAt(tenant.productId, second)).toBe(12);
  });

  it('allows dispatching FROM an inactive site but blocks dispatching TO one and receiving at one', async () => {
    const tenant = await makeTenant(PlanType.PRO, 3);
    const [, second, third] = tenant.siteIds;
    const dispatch = (
      fromLocationId: string,
      toLocationId: string,
      quantity: number,
    ) =>
      transfers.dispatch(tenant.actor, {
        fromLocationId,
        toLocationId,
        items: [{ productId: tenant.productId, quantity }],
      } as never);

    // INACTIVE source -> operational destination: allowed (S11).
    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    const moved = await dispatch(second, tenant.defaultSiteId, 3);
    expect(await stockAt(tenant.productId, second)).toBe(7);
    expect(moved.status).toBe('IN_TRANSIT');

    // Operational source -> INACTIVE destination: rejected, nothing written.
    const transfersBefore = await prisma.stockTransfer.count({
      where: { organizationId: tenant.organizationId },
    });
    await expect(
      dispatch(tenant.defaultSiteId, second, 1),
    ).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
    expect(
      await prisma.stockTransfer.count({
        where: { organizationId: tenant.organizationId },
      }),
    ).toBe(transfersBefore);

    // Receiving at a destination deactivated after dispatch: rejected.
    const outbound = await dispatch(tenant.defaultSiteId, third, 2);
    await prisma.location.update({
      where: { id: third },
      data: { active: false },
    });
    await expect(
      transfers.receive(tenant.actor, outbound.id),
    ).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });
    const stored = await prisma.stockTransfer.findUniqueOrThrow({
      where: { id: outbound.id },
      select: { status: true },
    });
    expect(stored.status).toBe('IN_TRANSIT');
  });

  it('cancelling a transfer whose origin became non-operational after dispatch restores its stock there (L11 undo leg)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 3);
    const [, second, third] = tenant.siteIds;
    const transfer = await transfers.dispatch(tenant.actor, {
      fromLocationId: second,
      toLocationId: third,
      items: [{ productId: tenant.productId, quantity: 3 }],
    } as never);
    expect(transfer.status).toBe('IN_TRANSIT');
    // The fixture seeds 10 units at every site; the dispatched 3 left the
    // origin (and the aggregate) while in transit.
    expect(await stockAt(tenant.productId, second)).toBe(7);
    expect(await stockAt(tenant.productId, third)).toBe(10);

    // The origin stops operating after the dispatch left it.
    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    await expect(resolve(tenant, second)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });

    // Cancelling is the undo leg: it is still allowed at the paused origin
    // and lands the in-transit stock back there.
    const cancelled = await transfers.cancel(tenant.actor, transfer.id, {
      reason: 'Ya no se traslada',
    } as never);
    expect(cancelled).toMatchObject({
      id: transfer.id,
      status: 'CANCELLED',
      cancelReason: 'Ya no se traslada',
    });
    expect(await stockAt(tenant.productId, second)).toBe(10);
    expect(await stockAt(tenant.productId, third)).toBe(10);
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: tenant.productId },
      select: { stock: true },
    });
    // The aggregate is the sum of the three site rows again.
    expect(product.stock).toBe(30);
    await expect(
      prisma.inventoryMovement.findFirstOrThrow({
        where: {
          organizationId: tenant.organizationId,
          productId: tenant.productId,
          type: 'TRANSFER_IN',
          locationId: second,
        },
        select: { quantity: true },
      }),
    ).resolves.toEqual({ quantity: 3 });
    await expect(
      prisma.stockTransfer.findUniqueOrThrow({
        where: { id: transfer.id },
        select: { status: true, cancelledAt: true, cancelledById: true },
      }),
    ).resolves.toMatchObject({
      status: 'CANCELLED',
      cancelledById: tenant.actor.userId,
    });
    await expect(siteRow(second)).resolves.toMatchObject({ active: false });
  });

  it('rejects a POS financing initiated at an inactive site with nothing written', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const customer = await prisma.customer.create({
      data: {
        name: `${stamp}-customer-${randomUUID()}`,
        documentType: 'CC',
        documentNumber: randomUUID().replace(/-/g, '').slice(0, 12),
        organizationId: tenant.organizationId,
      },
    });
    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });

    await expect(
      loans.initiateFromPos(
        {
          customerId: customer.id,
          requestKey: `loan-${randomUUID()}`,
          issuedAt: '2026-11-01',
          dueAt: '2026-12-01',
          reason: 'Compra financiada',
          items: [{ productId: tenant.productId, quantity: 2 }],
          locationId: second,
        } as never,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toMatchObject({ status: 400, message: NOT_OPERATIONAL });
    expect(
      await prisma.moneyLoan.count({
        where: { organizationId: tenant.organizationId },
      }),
    ).toBe(0);
    expect(await stockAt(tenant.productId, second)).toBe(10);
  });

  it('keeps POS-loan completion gated at an inactive origin (L11: only the cancel-release leg is an undo)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const customer = await prisma.customer.create({
      data: {
        name: `${stamp}-customer-${randomUUID()}`,
        documentType: 'CC',
        documentNumber: randomUUID().replace(/-/g, '').slice(0, 12),
        organizationId: tenant.organizationId,
      },
    });
    const initiated = await loans.initiateFromPos(
      {
        customerId: customer.id,
        requestKey: `loan-${randomUUID()}`,
        issuedAt: '2026-11-01',
        dueAt: '2026-12-01',
        reason: 'Compra financiada',
        items: [{ productId: tenant.productId, quantity: 2 }],
        locationId: second,
      } as never,
      tenant.organizationId,
      tenant.actor,
    );
    const loanId = initiated.loanId as string;
    await loans.mutate(
      loanId,
      'COLLECTED',
      {
        requestKey: `collect-${randomUUID()}`,
        amount: 2000,
        method: 'CASH',
      },
      tenant.actor.userId,
      tenant.organizationId,
    );

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    const salesBefore = await prisma.sale.count({
      where: { organizationId: tenant.organizationId },
    });
    await expect(
      loans.completePosSale(
        loanId,
        { requestKey: `complete-${randomUUID()}` } as never,
        tenant.organizationId,
        tenant.actor,
      ),
    ).rejects.toMatchObject({ status: 400, message: NOT_OPERATIONAL });
    expect(
      await prisma.sale.count({
        where: { organizationId: tenant.organizationId },
      }),
    ).toBe(salesBefore);
    await expect(
      prisma.moneyLoan.findUniqueOrThrow({ where: { id: loanId } }),
    ).resolves.toMatchObject({ status: 'OPEN' });
    const held = await prisma.productStock.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId: tenant.productId,
          locationId: second,
        },
      },
      select: { reservedStock: true },
    });
    expect(held.reservedStock).toBe(2);

    // Money-loan history is append-only (a trigger refuses deletes) and
    // its restrict FKs block the suite's organization/user cleanup, so
    // this tenant's rows stay in the test database, like the POS-loan
    // fiscal suite leaves its own.
    orgIds.splice(orgIds.indexOf(tenant.organizationId), 1);
    userIds.splice(userIds.indexOf(tenant.actor.userId), 1);
  });

  it('cancelling a POS financing at its now-non-operational origin releases the reserved stock there (L11 undo leg)', async () => {
    const tenant = await makeTenant(PlanType.PRO, 2);
    const second = tenant.siteIds[1];
    const customer = await prisma.customer.create({
      data: {
        name: `${stamp}-customer-${randomUUID()}`,
        documentType: 'CC',
        documentNumber: randomUUID().replace(/-/g, '').slice(0, 12),
        organizationId: tenant.organizationId,
      },
    });
    const initiated = await loans.initiateFromPos(
      {
        customerId: customer.id,
        requestKey: `loan-${randomUUID()}`,
        issuedAt: '2026-11-01',
        dueAt: '2026-12-01',
        reason: 'Compra financiada',
        items: [{ productId: tenant.productId, quantity: 2 }],
        locationId: second,
      } as never,
      tenant.organizationId,
      tenant.actor,
    );
    const loanId = initiated.loanId as string;
    const held = await prisma.productStock.findUniqueOrThrow({
      where: {
        productId_locationId: {
          productId: tenant.productId,
          locationId: second,
        },
      },
      select: { stock: true, reservedStock: true },
    });
    expect(held).toEqual({ stock: 10, reservedStock: 2 });

    await prisma.location.update({
      where: { id: second },
      data: { active: false },
    });
    await expect(resolve(tenant, second)).rejects.toMatchObject({
      status: 400,
      message: NOT_OPERATIONAL,
    });

    // No collections exist, so cancelling undoes the initiation: the stored
    // origin is released even though it no longer operates, and no sale is
    // written.
    const cancelled = await loans.mutate(
      loanId,
      'CANCELLED',
      { requestKey: `cancel-${randomUUID()}`, reason: 'Cancelación' },
      tenant.actor.userId,
      tenant.organizationId,
      tenant.actor,
    );
    expect(cancelled).toMatchObject({ status: 'CANCELLED' });
    expect(
      await prisma.productStock.findUniqueOrThrow({
        where: {
          productId_locationId: {
            productId: tenant.productId,
            locationId: second,
          },
        },
        select: { stock: true, reservedStock: true },
      }),
    ).toEqual({ stock: 10, reservedStock: 0 });
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: tenant.productId },
      select: { stock: true, reservedStock: true },
    });
    // The aggregate counts both seeded sites (10 each); only the released
    // reservation moves.
    expect(product).toEqual({ stock: 20, reservedStock: 0 });
    await expect(
      prisma.posLoanSaleReservation.findFirstOrThrow({
        where: {
          intentId: initiated.intentId as string,
          organizationId: tenant.organizationId,
        },
        select: { state: true, finalizedById: true },
      }),
    ).resolves.toMatchObject({
      state: 'RELEASED',
      finalizedById: tenant.actor.userId,
    });
    expect(
      await prisma.sale.count({
        where: { organizationId: tenant.organizationId },
      }),
    ).toBe(0);
    await expect(siteRow(second)).resolves.toMatchObject({ active: false });

    // Money-loan history is append-only and its restrict FKs block the
    // suite's organization/user cleanup, as in the completion test above.
    orgIds.splice(orgIds.indexOf(tenant.organizationId), 1);
    userIds.splice(userIds.indexOf(tenant.actor.userId), 1);
  });

  it('choice keeping the default leaves it default and deactivates the rest by plan', async () => {
    // PRO allows 5 sites; seed a sixth directly so the org is over the
    // limit, then keep the default + `second` and deactivate the rest.
    const tenant = await makeTenant(PlanType.PRO, 6);
    const [, second, third, fourth, fifth, sixth] = tenant.siteIds;

    await locations.chooseSitesToKeep(tenant.actor, [
      tenant.defaultSiteId,
      second,
    ]);

    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: true,
    });
    await expect(siteRow(second)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: false,
    });
    for (const siteId of [third, fourth, fifth, sixth]) {
      await expect(siteRow(siteId)).resolves.toMatchObject({
        active: false,
        deactivatedByPlan: true,
      });
    }
  });

  it('choice keeping a non-default site makes it the default and pauses the old default (L11)', async () => {
    // BASIC allows 2 sites; seed a third so the org is over the limit, then
    // keep only `second`: it becomes the default before the old default is
    // paused, and `third` is paused too.
    const tenant = await makeTenant(PlanType.BASIC, 3);
    const [, second, third] = tenant.siteIds;

    await locations.chooseSitesToKeep(tenant.actor, [second]);

    await expect(siteRow(second)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: true,
    });
    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      active: false,
      deactivatedByPlan: true,
      isDefault: false,
    });
    await expect(siteRow(third)).resolves.toMatchObject({
      active: false,
      deactivatedByPlan: true,
      isDefault: false,
    });
  });

  it('a second choice once within the limit is rejected with 400 and writes nothing (L11: once only)', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 3);
    const [, second, third] = tenant.siteIds;
    await locations.chooseSitesToKeep(tenant.actor, [second]);

    await expect(
      locations.chooseSitesToKeep(tenant.actor, [second]),
    ).rejects.toMatchObject({ status: 400 });

    // The first choice still stands exactly as it landed.
    await expect(siteRow(second)).resolves.toMatchObject({
      active: true,
      isDefault: true,
    });
    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      active: false,
      deactivatedByPlan: true,
      isDefault: false,
    });
    await expect(siteRow(third)).resolves.toMatchObject({
      active: false,
      deactivatedByPlan: true,
    });
  });

  it('choice keeping only a warehouse is rejected with 400 and writes nothing (L11)', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 3);
    const [, , third] = tenant.siteIds;
    await prisma.location.update({
      where: { id: third },
      data: { type: 'WAREHOUSE' },
    });

    await expect(
      locations.chooseSitesToKeep(tenant.actor, [third]),
    ).rejects.toMatchObject({ status: 400 });

    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: true,
    });
    await expect(siteRow(third)).resolves.toMatchObject({
      active: true,
      deactivatedByPlan: false,
      isDefault: false,
    });
  });

  it('choice rejects over-limit, unknown and non-admin requests with nothing written', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 3);
    const [, second, third] = tenant.siteIds;

    // Keeping all three active sites exceeds the BASIC limit of 2.
    await expect(
      locations.chooseSitesToKeep(tenant.actor, [
        tenant.defaultSiteId,
        second,
        third,
      ]),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      locations.chooseSitesToKeep(tenant.actor, [randomUUID()]),
    ).rejects.toMatchObject({ status: 404 });

    const cashier: RequestUser = {
      ...tenant.actor,
      role: OrgRole.CASHIER,
    };
    await expect(
      locations.chooseSitesToKeep(cashier, [second]),
    ).rejects.toBeInstanceOf(ForbiddenException);

    for (const siteId of tenant.siteIds) {
      await expect(siteRow(siteId)).resolves.toMatchObject({
        active: true,
        deactivatedByPlan: false,
      });
    }
    await expect(siteRow(tenant.defaultSiteId)).resolves.toMatchObject({
      isDefault: true,
    });
  });

  it('counts only active sites and exposes mustChoose while over the limit', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 4);
    await prisma.location.update({
      where: { id: tenant.siteIds[3] },
      data: { active: false, deactivatedByPlan: true },
    });

    const status = await planLimits.getLimitStatus(
      'locations',
      tenant.organizationId,
    );
    expect(status).toMatchObject({
      type: 'locations',
      current: 3,
      limit: 2,
      exceeded: true,
      mustChoose: true,
    });

    await locations.chooseSitesToKeep(tenant.actor, [tenant.siteIds[1]]);
    planLimits.invalidateCache('locations', tenant.organizationId);
    const after = await planLimits.getLimitStatus(
      'locations',
      tenant.organizationId,
    );
    expect(after).toMatchObject({ current: 1, mustChoose: false });
  });

  it('upgrade to PRO reactivates plan-deactivated sites oldest-first up to the new limit only', async () => {
    const tenant = await makeTenant(PlanType.BASIC, 8);
    const marked = tenant.siteIds.slice(1, 7);
    const unmarked = tenant.siteIds[7];
    for (const siteId of marked) {
      await prisma.location.update({
        where: { id: siteId },
        data: { active: false, deactivatedByPlan: true },
      });
    }
    // Untouched by any plan choice: must NOT be reactivated by the upgrade.
    await prisma.location.update({
      where: { id: unmarked },
      data: { active: false, deactivatedByPlan: false },
    });

    await adminService.updatePlan(tenant.organizationId, {
      plan: PlanType.PRO,
    });

    // PRO allows 5 sites: the default plus the four oldest marked ones.
    for (const siteId of marked.slice(0, 4)) {
      await expect(siteRow(siteId)).resolves.toMatchObject({
        active: true,
        deactivatedByPlan: false,
      });
    }
    for (const siteId of marked.slice(4)) {
      await expect(siteRow(siteId)).resolves.toMatchObject({
        active: false,
        deactivatedByPlan: true,
      });
    }
    await expect(siteRow(unmarked)).resolves.toMatchObject({
      active: false,
      deactivatedByPlan: false,
    });
  });

  it('within-limit PRO behavior is unchanged: choice is not required', async () => {
    const tenant = await makeTenant(PlanType.PRO, 5);
    const status = await planLimits.getLimitStatus(
      'locations',
      tenant.organizationId,
    );
    expect(status).toMatchObject({ current: 5, limit: 5, mustChoose: false });
  });
});
