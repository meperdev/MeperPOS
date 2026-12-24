import { BadRequestException } from '@nestjs/common';
import {
  BillingStatus,
  OrgStatus,
  PaymentMethod,
  PaymentRecordStatus,
  PlanType,
  PrismaClient,
} from '@prisma/client';
import { PaymentRecordsService } from './payment-records.service';
import type { CreatePaymentRecordDto } from './dto/create-payment-record.dto';

jest.setTimeout(30_000);

/**
 * S3/A1/A2 against the real test database (meperpos_test via global setup).
 * Every test gets its own organization so a rejected or concurrent payment
 * can be checked for exactly what it left behind.
 */
describe('PaymentRecordsService — Integration', () => {
  let prisma: PrismaClient;
  let service: PaymentRecordsService;
  const stamp = `${Date.now()}`;
  const createdOrgIds: string[] = [];
  let orgCounter = 0;

  const SUSPENDED_SNAPSHOT = {
    status: OrgStatus.SUSPENDED,
    billingStatus: BillingStatus.OVERDUE,
    pastDueAt: new Date('2026-01-15T00:00:00.000Z'),
    paidUntil: null,
  };

  async function createOrg(overrides: Record<string, unknown> = {}) {
    orgCounter += 1;
    const org = await prisma.organization.create({
      data: {
        name: `payment-records-int ${orgCounter}`,
        slug: `payment-records-int-${stamp}-${orgCounter}`,
        plan: PlanType.BASIC,
        active: true,
        ...SUSPENDED_SNAPSHOT,
        ...overrides,
      },
    });
    createdOrgIds.push(org.id);
    return org;
  }

  const dtoFor = (
    organizationId: string,
    overrides: Record<string, unknown> = {},
  ) =>
    ({
      organizationId,
      amount: 150000,
      method: PaymentMethod.CASH,
      status: PaymentRecordStatus.PAID,
      periodStart: '2026-01-01',
      periodEnd: '2026-02-01',
      idempotencyKey: 'key-1',
      ...overrides,
    }) as CreatePaymentRecordDto;

  async function orgSnapshot(organizationId: string) {
    return prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: {
        status: true,
        billingStatus: true,
        pastDueAt: true,
        paidUntil: true,
      },
    });
  }

  async function paymentCount(organizationId: string) {
    return prisma.paymentRecord.count({ where: { organizationId } });
  }

  beforeAll(() => {
    prisma = new PrismaClient();
    service = new PaymentRecordsService(prisma as never);
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await prisma.paymentRecord.deleteMany({
        where: { organizationId: { in: createdOrgIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: createdOrgIds } },
      });
    }
    await prisma.$disconnect();
  });

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects amount %s with rows and organization unchanged (S-02)',
    async (amount) => {
      const org = await createOrg();
      const before = await orgSnapshot(org.id);

      await expect(
        service.create(dtoFor(org.id, { amount })),
      ).rejects.toThrow();

      expect(await orgSnapshot(org.id)).toEqual(before);
      expect(await paymentCount(org.id)).toBe(0);
    },
  );

  // A1: Decimal(10,2) would store 0.001 as 0.00 — a PAID row that
  // reactivates the organization while recording zero.
  it.each([0.001, 0.009, 10.005])(
    'rejects sub-centavo / >2-decimal amount %s unchanged (A1)',
    async (amount) => {
      const org = await createOrg();
      const before = await orgSnapshot(org.id);

      await expect(
        service.create(dtoFor(org.id, { amount })),
      ).rejects.toThrow();

      expect(await orgSnapshot(org.id)).toEqual(before);
      expect(await paymentCount(org.id)).toBe(0);
    },
  );

  // S15: above the Decimal(10,2) maximum the insert would overflow as a
  // server error; it must be a 400 with no row and no organization change.
  it('rejects amount 100000000 above the Decimal(10,2) maximum unchanged (S15)', async () => {
    const org = await createOrg();
    const before = await orgSnapshot(org.id);

    await expect(
      service.create(dtoFor(org.id, { amount: 100000000 })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await orgSnapshot(org.id)).toEqual(before);
    expect(await paymentCount(org.id)).toBe(0);
  });

  it.each([
    ['2026-02-01', '2026-02-01'],
    ['2026-02-01', '2026-01-01'],
  ])(
    'rejects periodEnd %s not after periodStart %s unchanged',
    async (periodStart, periodEnd) => {
      const org = await createOrg();
      const before = await orgSnapshot(org.id);

      await expect(
        service.create(dtoFor(org.id, { periodStart, periodEnd })),
      ).rejects.toThrow();

      expect(await orgSnapshot(org.id)).toEqual(before);
      expect(await paymentCount(org.id)).toBe(0);
    },
  );

  it.each(['', '   ', undefined])(
    'rejects blank idempotencyKey %p unchanged',
    async (idempotencyKey) => {
      const org = await createOrg();
      const before = await orgSnapshot(org.id);

      await expect(
        service.create(dtoFor(org.id, { idempotencyKey })),
      ).rejects.toThrow();

      expect(await orgSnapshot(org.id)).toEqual(before);
      expect(await paymentCount(org.id)).toBe(0);
    },
  );

  it('PAID reactivates a SUSPENDED org and paidUntil is max(existing, periodEnd)', async () => {
    const org = await createOrg({
      paidUntil: new Date('2026-03-01T00:00:00.000Z'),
    });

    const first = await service.create(dtoFor(org.id));
    expect(first.status).toBe(PaymentRecordStatus.PAID);

    // Earlier periodEnd must not move paidUntil backwards.
    expect(await orgSnapshot(org.id)).toEqual({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      pastDueAt: null,
      paidUntil: new Date('2026-03-01T00:00:00.000Z'),
    });

    await service.create(
      dtoFor(org.id, {
        periodStart: '2026-03-01',
        periodEnd: '2026-04-01',
        idempotencyKey: 'key-2',
      }),
    );

    // Later periodEnd extends it.
    expect((await orgSnapshot(org.id)).paidUntil).toEqual(
      new Date('2026-04-01T00:00:00.000Z'),
    );
    expect(await paymentCount(org.id)).toBe(2);
  });

  it('same-key retry returns the first row unchanged and creates no second row (S-04)', async () => {
    const org = await createOrg();

    const first = await service.create(dtoFor(org.id));
    const retry = await service.create(
      dtoFor(org.id, {
        amount: 999999,
        periodStart: '2026-06-01',
        periodEnd: '2026-07-01',
      }),
    );

    expect(retry.id).toBe(first.id);
    expect(await paymentCount(org.id)).toBe(1);
    expect((await orgSnapshot(org.id)).paidUntil).toEqual(
      new Date('2026-02-01T00:00:00.000Z'),
    );
  });

  it('concurrent same-key creates produce exactly one row (S-04)', async () => {
    const org = await createOrg();

    const results = await Promise.allSettled([
      service.create(dtoFor(org.id)),
      service.create(dtoFor(org.id)),
    ]);

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const ids = results.map(
      (r) => (r as PromiseFulfilledResult<{ id: string }>).value.id,
    );
    expect(ids[0]).toBe(ids[1]);
    expect(await paymentCount(org.id)).toBe(1);
  });

  // A2: launched greatest-periodEnd first, then decreasing ones. Without a
  // row lock, later payments read the pre-commit paidUntil and overwrite
  // the greatest value with their own stale one.
  it('concurrent different-key PAID payments leave paidUntil at the greatest periodEnd (A2)', async () => {
    const org = await createOrg();
    const periodEnds = [
      '2026-11-01',
      '2026-10-01',
      '2026-09-01',
      '2026-08-01',
      '2026-07-01',
      '2026-06-01',
      '2026-05-01',
      '2026-04-01',
      '2026-03-01',
      '2026-02-01',
    ];

    const results = await Promise.allSettled(
      periodEnds.map((periodEnd, index) =>
        service.create(
          dtoFor(org.id, {
            periodStart: '2026-01-01',
            periodEnd,
            idempotencyKey: `concurrent-${index}`,
          }),
        ),
      ),
    );

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await paymentCount(org.id)).toBe(periodEnds.length);
    expect((await orgSnapshot(org.id)).paidUntil).toEqual(
      new Date('2026-11-01T00:00:00.000Z'),
    );
  });
});
