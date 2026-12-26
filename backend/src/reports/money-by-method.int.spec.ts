/**
 * S49.1 — money by method is what stayed in the business.
 *
 * `Payment` rows keep the amount handed over and `Sale.change` is what went
 * back, so summing the rows overstated cash on every sale paid with a larger
 * bill. These run the real queries against the migrated database.
 */
import { CacheService } from '../common/services/cache.service';
import { ReportsService } from './reports.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

const PERIOD = { startDate: '2026-08-01', endDate: '2026-08-31' };
const IN_PERIOD = new Date('2026-08-10T15:00:00.000Z');
const BEFORE_PERIOD = new Date('2026-07-10T15:00:00.000Z');

type Method = 'CASH' | 'CARD' | 'TRANSFER';

describe('Money by method takes the change off the cash (S49.1)', () => {
  let fixture: TwoOrgFixture;
  let service: ReportsService;
  let siteId: string;
  let saleNumber = 0;

  const sell = async (sale: {
    total: number;
    change?: number;
    payments: Array<[Method, number]>;
    status?: 'COMPLETED' | 'CANCELLED' | 'RETURNED_PARTIAL';
    createdAt?: Date;
    org?: 'A' | 'B';
    site?: string;
  }) => {
    const { organizationId, userId } = fixture.actAs(sale.org ?? 'A');
    const createdAt = sale.createdAt ?? IN_PERIOD;
    const created = await fixture.prisma.sale.create({
      data: {
        saleNumber: ++saleNumber,
        status: sale.status ?? 'COMPLETED',
        createdAt,
        subtotal: sale.total,
        taxAmount: 0,
        total: sale.total,
        amountPaid: sale.payments.reduce((sum, [, amount]) => sum + amount, 0),
        change: sale.change ?? null,
        userId,
        organizationId,
      },
    });
    await fixture.prisma.payment.createMany({
      data: sale.payments.map(([method, amount]) => ({
        saleId: created.id,
        organizationId,
        method,
        amount,
        createdAt,
      })),
    });
    if (sale.site) {
      await fixture.prisma.saleOriginSite.create({
        data: { saleId: created.id, organizationId, locationId: sale.site },
      });
    }
  };

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('reports-money-by-method');
    service = new ReportsService(fixture.prisma as never, new CacheService());
    const site = await fixture.prisma.location.create({
      data: {
        organizationId: fixture.orgAId,
        name: 'Sede principal',
        type: 'STORE',
        isDefault: true,
      },
    });
    siteId = site.id;

    // A bill larger than the total.
    await sell({
      total: 83300,
      change: 16700,
      payments: [['CASH', 100000]],
      site: siteId,
    });
    // Change in a mixed payment (S49).
    await sell({
      total: 83300,
      change: 36700,
      payments: [
        ['CARD', 20000],
        ['CASH', 100000],
      ],
    });
    // Two cash rows share one change, to the cent.
    await sell({
      total: 100,
      change: 10.55,
      payments: [
        ['CASH', 60],
        ['CASH', 50.55],
      ],
    });
    // Older than the payment rule: more change than cash.
    await sell({
      total: 100,
      change: 30,
      payments: [
        ['CARD', 120],
        ['CASH', 10],
      ],
    });
    // Counted by sales-by-method only.
    await sell({
      total: 400,
      change: 100,
      payments: [['CASH', 500]],
      status: 'RETURNED_PARTIAL',
    });
    // Outside the filters: neither their cash nor their change counts.
    await sell({
      total: 100,
      change: 900,
      payments: [['CASH', 1000]],
      status: 'CANCELLED',
    });
    await sell({
      total: 100,
      change: 900,
      payments: [['CASH', 1000]],
      createdAt: BEFORE_PERIOD,
    });
    await sell({
      total: 100,
      change: 900,
      payments: [['CASH', 1000]],
      org: 'B',
    });
  });

  afterAll(async () => {
    const where = {
      organizationId: { in: [fixture.orgAId, fixture.orgBId] },
    };
    await fixture.teardown(async () => {
      await fixture.prisma.saleOriginSite.deleteMany({ where });
      await fixture.prisma.payment.deleteMany({ where });
      await fixture.prisma.sale.deleteMany({ where });
      await fixture.prisma.location.deleteMany({ where });
    });
  });

  it('reports the cash that stayed in the cash flow', async () => {
    const cash = await service.getCashFlow(
      fixture.orgAId,
      PERIOD.startDate,
      PERIOD.endDate,
    );

    // 83.300 + 63.300 + 100 + 0 (never below zero); counts stay per payment.
    expect(cash.collections).toEqual({
      total: '166820.00',
      byPaymentMethod: [
        { paymentMethod: 'CASH', total: '146700.00', count: 5 },
        { paymentMethod: 'CARD', total: '20120.00', count: 2 },
      ],
    });
    expect(cash.netFlow).toBe('166820.00');
  });

  it('reports the cash that stayed in sales by method', async () => {
    const report = await service.getSalesByPaymentMethod(
      fixture.orgAId,
      PERIOD.startDate,
      PERIOD.endDate,
    );

    expect(report.data).toEqual([
      { paymentMethod: 'CASH', total: 147100, subtotal: 147100, count: 6 },
      { paymentMethod: 'CARD', total: 20120, subtotal: 20120, count: 2 },
    ]);
  });

  it('takes off only the change of the filtered site', async () => {
    const report = await service.getSalesByPaymentMethod(
      fixture.orgAId,
      PERIOD.startDate,
      PERIOD.endDate,
      siteId,
    );

    expect(report.data).toEqual([
      { paymentMethod: 'CASH', total: 83300, subtotal: 83300, count: 1 },
    ]);
  });
});
