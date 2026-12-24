import { CacheService } from '../common/services/cache.service';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ReportsService } from './reports.service';

describe('ReportsService', () => {
  let service: ReportsService;
  const prismaMock = {
    sale: {
      findMany: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
    },
    user: {
      findMany: jest.fn(),
    },
    product: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    customer: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    saleItem: {
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn(),
    },
    expensePayment: {
      findMany: jest.fn(),
    },
    expense: { findMany: jest.fn() },
    payrollCashOutflow: {
      findMany: jest.fn(),
    },
    payrollCashReturn: {
      findMany: jest.fn(),
    },
    inventoryMovement: {
      findMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.payrollCashReturn.findMany.mockResolvedValue([]);
    service = new ReportsService(prismaMock as never, new CacheService());
  });

  it('deducts a real payroll return on its own day and real payment method', async () => {
    prismaMock.payment.groupBy.mockResolvedValue([]);
    prismaMock.expensePayment.findMany.mockResolvedValue([]);
    prismaMock.payrollCashOutflow.findMany.mockResolvedValue([]);
    prismaMock.payrollCashReturn.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal('40.00'), returnMethod: 'TRANSFER' },
    ]);

    const result = await service.getCashFlow(
      'org-1',
      '2026-03-13',
      '2026-03-13',
    );

    expect(result.expensePayments.total).toBe('-40.00');
    expect(result.expensePayments.byPaymentMethod).toEqual([
      { paymentMethod: 'TRANSFER', total: '-40.00', count: 0 },
    ]);
    expect(result.collections.total).toBe('0.00');
    expect(prismaMock.payrollCashReturn.findMany).toHaveBeenCalledWith({
      where: {
        organizationId: 'org-1',
        returnDate: {
          gte: new Date('2026-03-13T00:00:00.000Z'),
          lte: new Date('2026-03-13T00:00:00.000Z'),
        },
      },
      select: { amount: true, returnMethod: true },
    });
  });

  it('rejects invalid ranges where endDate is before startDate', async () => {
    await expect(
      service.getSalesByPaymentMethod('org-1', '2026-03-10', '2026-03-05'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['2024-01-01', '2025-01-01'],
    ['2024-01-01', undefined],
    ['2024-01-01', 'not-a-date'],
  ])(
    'rejects an economic report over one year before querying data (%s → %s)',
    async (start, end) => {
      jest.useFakeTimers().setSystemTime(new Date('2025-01-02T05:00:00.000Z'));
      prismaMock.sale.findMany.mockResolvedValue([]);
      prismaMock.expense.findMany.mockResolvedValue([]);
      try {
        await expect(
          service.getFinancialOverview('org-1', start, end),
        ).rejects.toMatchObject({
          status: 400,
          message: 'El rango del reporte no puede superar 366 días.',
        });
        expect(prismaMock.sale.findMany).not.toHaveBeenCalled();
        expect(prismaMock.expense.findMany).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('runs exactly two scoped sales and expense reads for a leap-year economic report', async () => {
    prismaMock.sale.findMany.mockResolvedValue([]);
    prismaMock.expense.findMany.mockResolvedValue([]);
    const result = await service.getFinancialOverview(
      'org-1',
      '2024-01-01',
      '2024-12-31',
    );
    expect(result.appliedRange).toMatchObject({
      startDate: '2024-01-01',
      endDate: '2024-12-31',
    });
    expect(result.comparisonRange).toMatchObject({
      startDate: '2022-12-31',
      endDate: '2023-12-31',
    });
    expect(prismaMock.sale.findMany).toHaveBeenCalledTimes(2);
    expect(prismaMock.expense.findMany).toHaveBeenCalledTimes(2);
    for (const [gte, lte] of [
      [new Date('2024-01-01T05:00:00Z'), new Date('2025-01-01T04:59:59.999Z')],
      [new Date('2022-12-31T05:00:00Z'), new Date('2024-01-01T04:59:59.999Z')],
    ]) {
      const window = { gte, lte };
      expect(prismaMock.sale.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org-1',
            OR: [
              { createdAt: window },
              { cancelledAt: window },
              {
                inventoryMovements: {
                  some: { type: 'RETURN', createdAt: window },
                },
              },
            ],
          },
        }),
      );
    }
    expect(
      prismaMock.expense.findMany.mock.calls.map(([query]) => query.where),
    ).toEqual([
      {
        organizationId: 'org-1',
        active: true,
        date: {
          gte: new Date('2024-01-01T00:00:00Z'),
          lte: new Date('2024-12-31T23:59:59.999Z'),
        },
      },
      {
        organizationId: 'org-1',
        active: true,
        date: {
          gte: new Date('2022-12-31T00:00:00Z'),
          lte: new Date('2023-12-31T23:59:59.999Z'),
        },
      },
    ]);
  });

  it('rejects dashboard KPIs without an organization context', async () => {
    await expect(service.getDashboardKPIs(undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('scopes dashboard KPI queries to the requested organization', async () => {
    prismaMock.sale.count.mockResolvedValue(0);
    prismaMock.sale.aggregate.mockResolvedValue({ _sum: { total: null } });
    prismaMock.product.count.mockResolvedValue(0);
    prismaMock.customer.count.mockResolvedValue(0);
    prismaMock.sale.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([{ count: 3n }]);

    const result = (await service.getDashboardKPIs('org-1')) as {
      lowStockProducts: number;
    };

    expect(result.lowStockProducts).toBe(3);
    expect(prismaMock.product.count).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', active: true },
    });
    expect(prismaMock.customer.count).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', active: true },
    });
  });

  it('returns appliedRange metadata with the queried date range', async () => {
    prismaMock.payment.groupBy.mockResolvedValue([
      { method: 'CASH', _sum: { amount: 120000 }, _count: { method: 2 } },
      { method: 'CARD', _sum: { amount: 50000 }, _count: { method: 1 } },
    ]);

    const result = await service.getSalesByPaymentMethod(
      'org-1',
      '2026-03-01',
      '2026-03-31',
    );

    expect(prismaMock.payment.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['method'],
        where: expect.objectContaining({
          sale: expect.objectContaining({
            organizationId: 'org-1',
            // A partially returned sale collected its payment for real, so the
            // operational payment-method report keeps it (S5.5).
            status: { in: ['COMPLETED', 'RETURNED_PARTIAL'] },
            createdAt: expect.objectContaining({
              gte: expect.any(Date),
              lte: expect.any(Date),
            }),
          }),
        }),
        // Deterministic-by-contract group order (maintainer decision obs #411).
        orderBy: { method: 'asc' },
      }),
    );
    expect(result.appliedRange).toEqual({
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      timezone: 'America/Bogota',
    });
    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paymentMethod: 'CASH',
          total: 120000,
          count: 2,
        }),
        expect.objectContaining({
          paymentMethod: 'CARD',
          total: 50000,
          count: 1,
        }),
      ]),
    );
  });

  it('[#16] returns empty-safe metrics for zero-data ranges', async () => {
    prismaMock.payment.groupBy.mockResolvedValue([]);

    const result = await service.getSalesByPaymentMethod(
      'org-1',
      '2026-04-01',
      '2026-04-30',
    );

    expect(result).toEqual({
      data: [],
      appliedRange: {
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        timezone: 'America/Bogota',
      },
    });
    expect(prismaMock.payment.groupBy).toHaveBeenCalledTimes(1);
  });

  it('keeps a selected user subset and shared comparison ranges in user performance analytics', async () => {
    prismaMock.sale.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        userId: 'user-1',
        total: 250000,
        customerId: 'customer-1',
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'user-1', name: 'Ana' },
      { id: 'user-2', name: 'Luis' },
    ]);

    const result = await service.getUserPerformance(
      'org-1',
      '2026-03-10',
      '2026-03-12',
      true,
      ['user-1', 'user-2'],
    );

    expect(prismaMock.sale.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'COMPLETED',
          userId: { in: ['user-1', 'user-2'] },
          createdAt: expect.objectContaining({
            gte: expect.any(Date),
            lte: expect.any(Date),
          }),
        }),
      }),
    );
    expect(prismaMock.sale.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'COMPLETED',
          userId: { in: ['user-1', 'user-2'] },
          createdAt: expect.objectContaining({
            gte: expect.any(Date),
            lte: expect.any(Date),
          }),
        }),
      }),
    );
    expect(prismaMock.user.findMany).toHaveBeenCalledWith({
      where: {
        id: {
          in: ['user-1', 'user-2'],
        },
        OR: [
          { organizationUsers: { some: { organizationId: 'org-1' } } },
          { sales: { some: { organizationId: 'org-1' } } },
        ],
      },
      select: {
        id: true,
        name: true,
      },
      orderBy: {
        name: 'asc',
      },
    });
    expect(result.appliedRange).toEqual({
      startDate: '2026-03-10',
      endDate: '2026-03-12',
      timezone: 'America/Bogota',
    });
    expect(result.comparisonRange).toEqual({
      startDate: '2026-03-07',
      endDate: '2026-03-09',
      timezone: 'America/Bogota',
    });
    expect(result.data).toEqual([
      {
        userId: 'user-1',
        userName: 'Ana',
        salesCount: 0,
        revenue: 0,
        avgTicket: 0,
        uniqueCustomers: 0,
        comparison: {
          revenuePct: -100,
          salesPct: -100,
        },
      },
      {
        userId: 'user-2',
        userName: 'Luis',
        salesCount: 0,
        revenue: 0,
        avgTicket: 0,
        uniqueCustomers: 0,
        comparison: {
          revenuePct: 0,
          salesPct: 0,
        },
      },
    ]);
  });

  it('omits an explicitly selected foreign user while keeping a shared member', async () => {
    prismaMock.sale.findMany.mockResolvedValue([]);
    const candidates = [
      {
        id: 'foreign-user',
        name: 'Foreign Name',
        organizations: ['org-2'],
        sales: ['org-2'],
      },
      {
        id: 'shared-user',
        name: 'Shared Name',
        organizations: ['org-1', 'org-2'],
        sales: [],
      },
    ];
    prismaMock.user.findMany.mockImplementation(
      ({
        where,
      }: {
        where: {
          id: { in: string[] };
          OR: Array<{
            organizationUsers?: { some: { organizationId: string } };
            sales?: { some: { organizationId: string } };
          }>;
        };
      }) =>
        Promise.resolve(
          candidates
            .filter(
              (user) =>
                where.id.in.includes(user.id) &&
                where.OR.some(
                  (branch) =>
                    (branch.organizationUsers &&
                      user.organizations.includes(
                        branch.organizationUsers.some.organizationId,
                      )) ||
                    (branch.sales &&
                      user.sales.includes(branch.sales.some.organizationId)),
                ),
            )
            .map(({ id, name }) => ({ id, name })),
        ),
    );

    const result = await service.getUserPerformance(
      'org-1',
      undefined,
      undefined,
      false,
      ['foreign-user', 'shared-user'],
    );

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['foreign-user', 'shared-user'] },
          OR: [
            { organizationUsers: { some: { organizationId: 'org-1' } } },
            { sales: { some: { organizationId: 'org-1' } } },
          ],
        },
      }),
    );
    expect(result.data).toEqual([
      expect.objectContaining({
        userId: 'shared-user',
        userName: 'Shared Name',
      }),
    ]);
  });

  it.each(['current', 'previous'] as const)(
    'retains a removed seller with %s org-scoped sales but hides unrelated selected users',
    async (period) => {
      const users = [
        { id: 'removed', name: 'Former Seller', organizations: [] },
        {
          id: 'shared',
          name: 'Shared Seller',
          organizations: ['org-1', 'org-2'],
        },
        { id: 'foreign', name: 'Foreign Seller', organizations: ['org-2'] },
      ];
      const selectedIds = users.map((user) => user.id);
      const saleRecords = [
        {
          userId: 'removed',
          total: 80,
          customerId: 'c1',
          organizationId: 'org-1',
          createdAt: new Date(
            period === 'current'
              ? '2026-03-11T12:00:00Z'
              : '2026-03-08T12:00:00Z',
          ),
        },
        {
          userId: 'shared',
          total: 30,
          customerId: 'c2',
          organizationId: 'org-1',
          createdAt: new Date('2026-03-11T12:00:00Z'),
        },
        {
          userId: 'shared',
          total: 900,
          customerId: 'c3',
          organizationId: 'org-2',
          createdAt: new Date('2026-03-11T12:00:00Z'),
        },
        {
          userId: 'foreign',
          total: 700,
          customerId: 'c4',
          organizationId: 'org-2',
          createdAt: new Date('2026-03-11T12:00:00Z'),
        },
      ];
      // Period sales are scoped; the User.sales relation checks all history.
      prismaMock.sale.findMany.mockImplementation(
        ({
          where,
        }: {
          where: {
            organizationId?: string;
            status: string;
            createdAt?: { gte: Date; lte: Date };
            userId?: { in: string[] };
          };
        }) =>
          Promise.resolve(
            saleRecords
              .filter(
                (sale) =>
                  (!where.organizationId ||
                    sale.organizationId === where.organizationId) &&
                  where.status === 'COMPLETED' &&
                  (!where.userId || where.userId.in.includes(sale.userId)) &&
                  (!where.createdAt ||
                    (sale.createdAt >= where.createdAt.gte &&
                      sale.createdAt <= where.createdAt.lte)),
              )
              .map(({ userId, total, customerId }) => ({
                userId,
                total,
                customerId,
              })),
          ),
      );
      prismaMock.user.findMany.mockImplementation(
        ({
          where,
        }: {
          where: {
            id: { in: string[] };
            OR: Array<{
              organizationUsers?: { some: { organizationId: string } };
              sales?: { some: { organizationId: string } };
            }>;
          };
        }) =>
          Promise.resolve(
            users
              .filter(
                (user) =>
                  where.id.in.includes(user.id) &&
                  where.OR.some(
                    (branch) =>
                      (branch.organizationUsers &&
                        user.organizations.includes(
                          branch.organizationUsers.some.organizationId,
                        )) ||
                      (branch.sales &&
                        saleRecords.some(
                          (sale) =>
                            sale.userId === user.id &&
                            sale.organizationId ===
                              branch.sales?.some.organizationId,
                        )),
                  ),
              )
              .map(({ id, name }) => ({ id, name })),
          ),
      );

      const result = await service.getUserPerformance(
        'org-1',
        '2026-03-10',
        '2026-03-12',
        true,
        selectedIds,
      );

      expect(prismaMock.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: { in: selectedIds },
            OR: [
              { organizationUsers: { some: { organizationId: 'org-1' } } },
              { sales: { some: { organizationId: 'org-1' } } },
            ],
          },
        }),
      );
      expect(result.data.map((row) => row.userId)).toEqual(
        period === 'current' ? ['removed', 'shared'] : ['shared', 'removed'],
      );
      expect(result.data.find((row) => row.userId === 'removed')).toEqual(
        expect.objectContaining({
          salesCount: period === 'current' ? 1 : 0,
          revenue: period === 'current' ? 80 : 0,
          comparison: {
            revenuePct: period === 'current' ? 100 : -100,
            salesPct: period === 'current' ? 100 : -100,
          },
        }),
      );
      expect(result.data.find((row) => row.userId === 'shared')).toEqual(
        expect.objectContaining({
          salesCount: 1,
          revenue: 30,
          uniqueCustomers: 1,
        }),
      );
    },
  );

  it('keeps global SuperAdmin name resolution unfiltered without an organization', async () => {
    prismaMock.sale.findMany.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'foreign-user', name: 'Foreign Name' },
    ]);

    const result = await service.getUserPerformance(
      undefined,
      undefined,
      undefined,
      false,
      ['foreign-user'],
    );

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['foreign-user'] } },
      }),
    );
    expect(result.data).toEqual([
      expect.objectContaining({
        userId: 'foreign-user',
        userName: 'Foreign Name',
      }),
    ]);
  });

  it('groups sale items by Bogotá date and category for the stacked chart', async () => {
    prismaMock.saleItem.findMany.mockResolvedValue([
      {
        total: 50000,
        quantity: 2,
        sale: { createdAt: new Date('2026-08-21T15:00:00.000Z') },
        product: { category: { name: 'Bebidas' } },
      },
      {
        total: 30000,
        quantity: 1,
        sale: { createdAt: new Date('2026-08-21T15:00:00.000Z') },
        product: { category: { name: 'Snacks' } },
      },
      {
        total: 20000,
        quantity: 1,
        sale: { createdAt: new Date('2026-08-22T15:00:00.000Z') },
        product: { category: { name: 'Bebidas' } },
      },
    ]);

    const result = await service.getSalesByCategoryDaily(
      'org-1',
      '2026-08-20',
      '2026-08-26',
    );

    expect(prismaMock.saleItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sale: expect.objectContaining({
            status: 'COMPLETED',
            organizationId: 'org-1',
            createdAt: expect.objectContaining({
              gte: expect.any(Date),
              lte: expect.any(Date),
            }),
          }),
        }),
      }),
    );

    expect(result.appliedRange).toEqual({
      startDate: '2026-08-20',
      endDate: '2026-08-26',
      timezone: 'America/Bogota',
    });
    expect(result.data).toEqual(
      expect.arrayContaining([
        { date: '2026-08-21', category: 'Bebidas', total: 50000, quantity: 2 },
        { date: '2026-08-21', category: 'Snacks', total: 30000, quantity: 1 },
        { date: '2026-08-22', category: 'Bebidas', total: 20000, quantity: 1 },
      ]),
    );
  });

  it('returns categories ranked by total, highest first', async () => {
    prismaMock.saleItem.groupBy.mockResolvedValue([
      { productId: 'p-bebidas', _sum: { total: 10000, quantity: 1 } },
      { productId: 'p-snacks', _sum: { total: 30000, quantity: 3 } },
      { productId: 'p-otros', _sum: { total: 20000, quantity: 2 } },
    ]);
    prismaMock.product.findMany.mockResolvedValue([
      { id: 'p-bebidas', category: { name: 'Bebidas' } },
      { id: 'p-snacks', category: { name: 'Snacks' } },
      { id: 'p-otros', category: { name: 'Otros' } },
    ]);
    prismaMock.sale.findMany.mockResolvedValue([]);

    const result = await service.getSalesByCategory(
      'org-1',
      '2026-08-01',
      '2026-08-31',
    );

    expect(result.data).toEqual([
      { category: 'Snacks', total: 30000, quantity: 3 },
      { category: 'Otros', total: 20000, quantity: 2 },
      { category: 'Bebidas', total: 10000, quantity: 1 },
    ]);
  });

  it('ranks real customers only and still fills the top ten', async () => {
    const realCustomers = Array.from({ length: 11 }, (_, index) => ({
      customerId: `c-${index + 1}`,
      _count: { id: 1 },
      _sum: { total: 1100 - index * 100 },
    }));
    // The walk-in bucket is the biggest "customer" of the period: it must not
    // take a slot away from a real one.
    const groups = [
      { customerId: null, _count: { id: 9 }, _sum: { total: 999999 } },
      ...realCustomers,
    ];
    prismaMock.customer.count.mockResolvedValue(11);
    prismaMock.sale.groupBy.mockResolvedValue(groups);
    prismaMock.sale.findMany.mockResolvedValue([]);
    prismaMock.customer.findMany.mockResolvedValue(
      realCustomers.map((customer) => ({
        id: customer.customerId,
        name: customer.customerId,
      })),
    );

    const result = await service.getCustomerStatistics(
      'org-1',
      '2026-08-01',
      '2026-08-31',
    );

    expect(result.topCustomers).toHaveLength(10);
    expect(
      result.topCustomers.every((customer) => customer.customerId !== null),
    ).toBe(true);
    expect(result.topCustomers[0]).toEqual(
      expect.objectContaining({ customerId: 'c-1', totalRevenue: 1100 }),
    );
    // The real customer that does not fit is the eleventh, not a real one
    // displaced by the walk-in bucket.
    expect(
      result.topCustomers.some((customer) => customer.customerId === 'c-11'),
    ).toBe(false);
  });

  it('values inventory at list price, ignoring active promotions', async () => {
    prismaMock.product.findMany.mockResolvedValue([
      {
        stock: 10,
        costPrice: new Prisma.Decimal('2000'),
        salePrice: new Prisma.Decimal('5000'),
        promotionType: 'PERCENTAGE',
        promotionValue: new Prisma.Decimal('20'),
      },
    ]);
    prismaMock.inventoryMovement.findMany.mockResolvedValue([]);

    const result = await service.getInventorySnapshot('org-1');

    expect(result.current.retailValue).toBe('50000.00');
  });

  describe('getCashFlow payroll cash outflows', () => {
    const cashFlowPrisma = prismaMock as unknown as {
      payment: { groupBy: jest.Mock };
      expensePayment: { findMany: jest.Mock };
      payrollCashOutflow: { findMany: jest.Mock };
    };

    beforeEach(() => {
      cashFlowPrisma.payment.groupBy.mockResolvedValue([]);
      cashFlowPrisma.expensePayment.findMany.mockResolvedValue([]);
      cashFlowPrisma.payrollCashOutflow.findMany.mockResolvedValue([]);
    });

    it('excludes expense payments whose expense mirrors a payroll obligation', async () => {
      await service.getCashFlow('org-1', '2026-03-10', '2026-03-12');

      expect(cashFlowPrisma.expensePayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: 'org-1',
            date: expect.objectContaining({
              gte: expect.any(Date),
              lte: expect.any(Date),
            }),
            // The generated payroll expense is a mirror of cash already reported
            // by PayrollCashOutflow, so its payments must not be counted again.
            expense: { payrollObligationExpense: { is: null } },
          }),
        }),
      );
      // Unlinked expense behaviour is untouched: no invented `active` filter.
      const where = cashFlowPrisma.expensePayment.findMany.mock.calls[0][0]
        .where as Record<string, unknown>;
      expect(where).not.toHaveProperty('active');
      expect(where).not.toHaveProperty('expense.active');
    });

    it('keeps counting an unlinked expense payment', async () => {
      cashFlowPrisma.expensePayment.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('120.00'), method: 'CASH' },
      ]);

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('120.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '120.00', count: 1 },
      ]);
    });

    it('counts a payroll cash outflow even when no expense exists', async () => {
      // The generated expense is optional at completion: cash must still move.
      cashFlowPrisma.expensePayment.findMany.mockResolvedValue([]);
      cashFlowPrisma.payrollCashOutflow.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('2500000.00'), method: 'CASH' },
      ]);

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('2500000.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '2500000.00', count: 1 },
      ]);
      expect(cashFlowPrisma.payrollCashOutflow.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: 'org-1',
            date: expect.objectContaining({
              gte: expect.any(Date),
              lte: expect.any(Date),
            }),
          }),
          select: { amount: true, method: true },
        }),
      );
    });

    it('counts a payroll cash outflow exactly once alongside unlinked expense payments', async () => {
      cashFlowPrisma.expensePayment.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('100.00'), method: 'CASH' },
      ]);
      cashFlowPrisma.payrollCashOutflow.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('250000.00'), method: 'CASH' },
      ]);

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('250100.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '250100.00', count: 2 },
      ]);
    });

    it('sums same-day payroll cash outflows with the correct method breakdown', async () => {
      cashFlowPrisma.expensePayment.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('10.25'), method: 'CARD' },
      ]);
      cashFlowPrisma.payrollCashOutflow.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('100.50'), method: 'CASH' },
        { amount: new Prisma.Decimal('200.25'), method: 'TRANSFER' },
      ]);

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('311.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CARD', total: '10.25', count: 1 },
        { paymentMethod: 'CASH', total: '100.50', count: 1 },
        { paymentMethod: 'TRANSFER', total: '200.25', count: 1 },
      ]);
    });

    it('scopes payroll cash outflows and expense payments to the tenant', async () => {
      await service.getCashFlow('org-1', '2026-03-10', '2026-03-12');

      expect(
        cashFlowPrisma.payrollCashOutflow.findMany.mock.calls[0][0].where
          .organizationId,
      ).toBe('org-1');
      expect(
        cashFlowPrisma.expensePayment.findMany.mock.calls[0][0].where
          .organizationId,
      ).toBe('org-1');
      expect(
        cashFlowPrisma.payment.groupBy.mock.calls[0][0].where.organizationId,
      ).toBe('org-1');
    });

    it('keeps the cash flow response shape unchanged apart from the server-owned net flow', async () => {
      cashFlowPrisma.payrollCashOutflow.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('50.00'), method: 'CASH' },
      ]);

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(Object.keys(result).sort()).toEqual([
        'accountingBasis',
        'appliedRange',
        'collections',
        'expensePayments',
        // S5.6 moved the subtraction from the browser into the report.
        'netFlow',
      ]);
      expect(result.accountingBasis).toBe('CASH_BY_PAYMENT_DATE');
      expect(result.netFlow).toBe('-50.00');
      expect(Object.keys(result.expensePayments).sort()).toEqual([
        'byPaymentMethod',
        'total',
      ]);
    });
  });

  describe('getCashFlow Bogotá day boundaries (S8 — T7)', () => {
    const boundaryPrisma = prismaMock as unknown as {
      payment: { groupBy: jest.Mock };
      expensePayment: { findMany: jest.Mock };
      payrollCashOutflow: { findMany: jest.Mock };
    };

    interface CashRow {
      organizationId: string;
      amount: Prisma.Decimal;
      method: string;
      date: Date;
    }

    interface ExpensePaymentRow extends CashRow {
      /** The expense of a payroll obligation mirrors cash its outflows report. */
      payrollLinked: boolean;
    }

    type DateWhere = { gte?: Date; lte?: Date };
    type CashWhere = { organizationId: string; date?: DateWhere };
    type ExpenseFilter = { payrollObligationExpense?: { is?: null } };

    // A `@db.Date` column carries no time, so Prisma hands back UTC midnight.
    const dateColumnDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
    const bogotaTimestampDayStart = (day: string) =>
      new Date(`${day}T05:00:00.000Z`);

    const matchesDate = (date: Date, where?: DateWhere) =>
      Boolean(
        date &&
        (!where?.gte || date.getTime() >= where.gte.getTime()) &&
        (!where?.lte || date.getTime() <= where.lte.getTime()),
      );

    // Evaluates the payroll-link exclusion the service actually sends. With no
    // predicate there is no exclusion, so deleting `expense: {
    // payrollObligationExpense: { is: null } }` from the service makes the
    // duplicate-accounting test count the mirror and fail instead of passing
    // vacuously. An unrecognised predicate fails closed so the fake cannot drift
    // away from production unnoticed.
    function matchesPayrollLinkFilter(
      row: ExpensePaymentRow,
      expense: ExpenseFilter | undefined,
      ignoreLinkExclusion: boolean,
    ): boolean {
      const link = expense?.payrollObligationExpense;
      if (ignoreLinkExclusion || !link) return true;
      if (link.is === null) return !row.payrollLinked;
      throw new Error(`Unsupported payroll link predicate: ${String(link.is)}`);
    }

    // Applies the filters the service really sends to Prisma, so these tests
    // reproduce production date bucketing and the payroll-link exclusion rather
    // than assuming which rows come back.
    function installCashRows(
      outflows: CashRow[],
      expensePayments: ExpensePaymentRow[],
      options: { ignoreLinkExclusion?: boolean } = {},
    ) {
      boundaryPrisma.payrollCashOutflow.findMany.mockImplementation(
        ({ where }: { where: CashWhere }) =>
          outflows
            .filter(
              (row) =>
                row.organizationId === where.organizationId &&
                matchesDate(row.date, where.date),
            )
            .map(({ amount, method }) => ({ amount, method })),
      );
      boundaryPrisma.expensePayment.findMany.mockImplementation(
        ({ where }: { where: CashWhere & { expense?: ExpenseFilter } }) =>
          expensePayments
            .filter(
              (row) =>
                row.organizationId === where.organizationId &&
                matchesDate(row.date, where.date) &&
                matchesPayrollLinkFilter(
                  row,
                  where.expense,
                  options.ignoreLinkExclusion === true,
                ),
            )
            .map(({ amount, method }) => ({ amount, method })),
      );
      boundaryPrisma.payment.groupBy.mockResolvedValue([]);
    }

    // The default range is built from `new Date()` inside the service, so pinning
    // the clock keeps the expectation and the call on the same Bogotá day even
    // when the suite runs across midnight or a month boundary.
    function pinDefaultMonthClock(iso: string) {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(iso));
    }

    afterEach(() => {
      jest.useRealTimers();
    });

    it('counts a payroll cash outflow dated on the first Bogotá day requested', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-10'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('100.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '100.00', count: 1 },
      ]);
    });

    it('counts a payroll cash outflow dated the last Bogotá day requested', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('77.00'),
            method: 'TRANSFER',
            date: dateColumnDay('2026-03-12'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('77.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'TRANSFER', total: '77.00', count: 1 },
      ]);
    });

    it('ignores a payroll cash outflow dated the Bogotá day after the range', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('999.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-13'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('0.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([]);
    });

    it('counts boundary payroll cash once even when its linked expense mirror exists', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-10'),
          },
        ],
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: bogotaTimestampDayStart('2026-03-10'),
            payrollLinked: true,
          },
        ],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('100.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '100.00', count: 1 },
      ]);
      // The once-only result depends on this exact predicate; the fake evaluates
      // whatever the service sends, so removing it counts the mirror twice.
      expect(boundaryPrisma.expensePayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            expense: { payrollObligationExpense: { is: null } },
          }),
        }),
      );
    });

    it('counts the mirror twice when the query stops excluding payroll-linked expenses', async () => {
      // Counterfactual for the test above: same fixtures, same public method, and
      // only the exclusion ignored. Were the production predicate removed, the
      // public total would double like this instead of staying at 100.00.
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-10'),
          },
        ],
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: bogotaTimestampDayStart('2026-03-10'),
            payrollLinked: true,
          },
        ],
        { ignoreLinkExclusion: true },
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('200.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '200.00', count: 2 },
      ]);
    });

    it('counts the first and last day of the default Bogotá month', async () => {
      pinDefaultMonthClock('2026-03-15T12:00:00.000Z');
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('42.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-01'),
          },
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('58.00'),
            method: 'CARD',
            date: dateColumnDay('2026-03-31'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow('org-1');

      expect(result.expensePayments.total).toBe('100.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '42.00', count: 1 },
        { paymentMethod: 'CARD', total: '58.00', count: 1 },
      ]);
      expect(result.appliedRange.startDate).toBe('2026-03-01');
      expect(result.appliedRange.endDate).toBe('2026-03-31');
    });

    it('ignores the first day of the next month in the default Bogotá range', async () => {
      pinDefaultMonthClock('2026-03-15T12:00:00.000Z');
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('999.00'),
            method: 'CASH',
            date: dateColumnDay('2026-04-01'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow('org-1');

      expect(result.appliedRange.endDate).toBe('2026-03-31');
      expect(result.expensePayments.total).toBe('0.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([]);
    });

    it('keeps mid-range payroll cash, unlinked expense payments and the applied range unchanged', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('50.00'),
            method: 'CARD',
            date: dateColumnDay('2026-03-11'),
          },
        ],
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('20.00'),
            method: 'TRANSFER',
            // Date-only writes to the timestamp column land on UTC midnight.
            date: dateColumnDay('2026-03-11'),
            payrollLinked: false,
          },
        ],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('70.00');
      // Method-group presence is the contract here; the group order of the merged
      // aggregate is first-appearance and unchanged by this fix.
      expect(result.expensePayments.byPaymentMethod).toEqual(
        expect.arrayContaining([
          { paymentMethod: 'CARD', total: '50.00', count: 1 },
          { paymentMethod: 'TRANSFER', total: '20.00', count: 1 },
        ]),
      );
      expect(result.expensePayments.byPaymentMethod).toHaveLength(2);
      expect(result.collections.total).toBe('0.00');
      expect(result.accountingBasis).toBe('CASH_BY_PAYMENT_DATE');
      expect(result.appliedRange).toEqual({
        startDate: '2026-03-10',
        endDate: '2026-03-12',
        timezone: 'America/Bogota',
      });
    });

    it('keeps boundary payroll cash scoped to the requested tenant', async () => {
      installCashRows(
        [
          {
            organizationId: 'org-1',
            amount: new Prisma.Decimal('100.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-10'),
          },
          {
            organizationId: 'org-2',
            amount: new Prisma.Decimal('7777.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-10'),
          },
          {
            organizationId: 'org-2',
            amount: new Prisma.Decimal('8888.00'),
            method: 'CASH',
            date: dateColumnDay('2026-03-13'),
          },
        ],
        [],
      );

      const result = await service.getCashFlow(
        'org-1',
        '2026-03-10',
        '2026-03-12',
      );

      expect(result.expensePayments.total).toBe('100.00');
      expect(result.expensePayments.byPaymentMethod).toEqual([
        { paymentMethod: 'CASH', total: '100.00', count: 1 },
      ]);
    });
  });
});
