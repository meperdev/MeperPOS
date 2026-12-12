import { BadRequestException } from '@nestjs/common';
import {
  BillingStatus,
  OrgStatus,
  PaymentRecordStatus,
  Prisma,
} from '@prisma/client';
import { PaymentRecordsService } from './payment-records.service';

describe('PaymentRecordsService', () => {
  const txPrisma = {
    paymentRecord: {
      create: jest.fn(),
    },
    organization: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $queryRaw: jest.fn(),
  };

  const prisma = {
    paymentRecord: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    organization: {
      update: jest.fn(),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  let service: PaymentRecordsService;

  const validDto = (overrides: Record<string, unknown> = {}) =>
    ({
      organizationId: 'org-1',
      amount: 150000,
      method: 'CASH',
      status: PaymentRecordStatus.PAID,
      periodStart: '2026-01-01',
      periodEnd: '2026-02-01',
      idempotencyKey: 'key-1',
      ...overrides,
    }) as never;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof txPrisma) => Promise<unknown>) =>
        callback(txPrisma),
    );
    prisma.paymentRecord.findFirst.mockResolvedValue(null);
    txPrisma.$queryRaw.mockResolvedValue([{ id: 'org-1' }]);
    service = new PaymentRecordsService(prisma as never);
  });

  it('scopes the payment history to the organization', async () => {
    prisma.paymentRecord.findMany.mockResolvedValue([]);

    await service.findAllByOrg('org-1');

    expect(prisma.paymentRecord.findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1' },
      orderBy: { date: 'desc' },
    });
  });

  it('lists every payment for a SuperAdmin without an organization scope', async () => {
    prisma.paymentRecord.findMany.mockResolvedValue([]);

    await service.findAllByOrg(undefined);

    expect(prisma.paymentRecord.findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: { date: 'desc' },
    });
  });

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects amount %s leaving records and organization unchanged (S-02)',
    async (amount) => {
      await expect(service.create(validDto({ amount }))).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(prisma.paymentRecord.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
      expect(txPrisma.organization.update).not.toHaveBeenCalled();
      expect(prisma.organization.update).not.toHaveBeenCalled();
    },
  );

  // A1: Decimal(10,2) would round these to 0.00 / a different cent value,
  // so they must be rejected before any read or write.
  it.each([0.001, 0.009, 10.005, 19.999])(
    'rejects sub-centavo / >2-decimal amount %s leaving everything unchanged (A1)',
    async (amount) => {
      await expect(service.create(validDto({ amount }))).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(prisma.paymentRecord.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
      expect(txPrisma.organization.update).not.toHaveBeenCalled();
    },
  );

  // S15: Decimal(10,2) tops out at 99999999.99; anything above would
  // overflow the column as a server error, so it is rejected before any
  // read or write.
  it.each([100000000, 100000000.01])(
    'rejects amount %s above the Decimal(10,2) maximum leaving everything unchanged (S15)',
    async (amount) => {
      await expect(service.create(validDto({ amount }))).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(prisma.paymentRecord.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
      expect(txPrisma.organization.update).not.toHaveBeenCalled();
    },
  );

  it.each([0.01, 19.99, 99999999.99])(
    'accepts valid 2-decimal amount %s (A1 boundary)',
    async (amount) => {
      const record = { id: 'payment-1', status: PaymentRecordStatus.PAID };
      txPrisma.paymentRecord.create.mockResolvedValue(record);
      txPrisma.organization.findUnique.mockResolvedValue({ paidUntil: null });
      txPrisma.organization.update.mockResolvedValue({ id: 'org-1' });

      await expect(service.create(validDto({ amount }))).resolves.toBe(record);
    },
  );

  it.each([
    ['2026-02-01', '2026-02-01'],
    ['2026-02-01', '2026-01-01'],
  ])(
    'rejects periodEnd %s not after periodStart %s leaving everything unchanged',
    async (periodStart, periodEnd) => {
      await expect(
        service.create(validDto({ periodStart, periodEnd })),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
      expect(txPrisma.organization.update).not.toHaveBeenCalled();
    },
  );

  it('rejects a missing idempotency key leaving everything unchanged', async () => {
    await expect(
      service.create(validDto({ idempotencyKey: undefined })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
  });

  it('records a PAID payment and reactivates the organization in one transaction, extending paidUntil to periodEnd', async () => {
    const record = { id: 'payment-1', status: PaymentRecordStatus.PAID };
    txPrisma.paymentRecord.create.mockResolvedValue(record);
    txPrisma.organization.findUnique.mockResolvedValue({ paidUntil: null });
    txPrisma.organization.update.mockResolvedValue({ id: 'org-1' });

    await expect(service.create(validDto())).resolves.toBe(record);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // A2: the organization row is locked FOR UPDATE before paidUntil is
    // read, so a concurrent PAID payment cannot compute from a stale value.
    expect(txPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    const lockSql = (
      (txPrisma.$queryRaw as unknown as { mock: { calls: unknown[][] } }).mock
        .calls[0][0] as TemplateStringsArray
    ).join('?');
    expect(lockSql).toContain('FROM "Organization"');
    expect(lockSql).toContain('FOR UPDATE');
    expect(txPrisma.paymentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        amount: 150000,
        method: 'CASH',
        status: PaymentRecordStatus.PAID,
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-02-01'),
        idempotencyKey: 'key-1',
      }),
    });
    expect(txPrisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: {
        status: OrgStatus.ACTIVE,
        billingStatus: BillingStatus.PAID,
        pastDueAt: null,
        paidUntil: new Date('2026-02-01'),
      },
    });
    // The non-transactional client must not write the organization separately.
    expect(prisma.organization.update).not.toHaveBeenCalled();
    expect(prisma.paymentRecord.create).not.toHaveBeenCalled();
  });

  it('keeps a later paidUntil when periodEnd is earlier (max)', async () => {
    txPrisma.paymentRecord.create.mockResolvedValue({
      id: 'payment-1',
      status: PaymentRecordStatus.PAID,
    });
    txPrisma.organization.findUnique.mockResolvedValue({
      paidUntil: new Date('2026-03-01'),
    });
    txPrisma.organization.update.mockResolvedValue({ id: 'org-1' });

    await service.create(validDto());

    expect(txPrisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: expect.objectContaining({
        paidUntil: new Date('2026-03-01'),
      }),
    });
  });

  it('rolls back when the organization update fails inside the transaction (S-04)', async () => {
    txPrisma.paymentRecord.create.mockResolvedValue({
      id: 'payment-1',
      status: PaymentRecordStatus.PAID,
    });
    txPrisma.organization.findUnique.mockResolvedValue({ paidUntil: null });
    txPrisma.organization.update.mockRejectedValue(
      new Error('organization update failed'),
    );

    await expect(service.create(validDto())).rejects.toThrow(
      'organization update failed',
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('returns the first record for a retried idempotency key without a second row (S-04)', async () => {
    const existing = {
      id: 'payment-1',
      status: PaymentRecordStatus.PAID,
      idempotencyKey: 'key-1',
    };
    prisma.paymentRecord.findFirst.mockResolvedValue(existing);

    await expect(service.create(validDto())).resolves.toBe(existing);

    expect(prisma.paymentRecord.findFirst).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', idempotencyKey: 'key-1' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
  });

  it('returns the winning record when a concurrent insert loses the unique race (S-04)', async () => {
    const existing = {
      id: 'payment-1',
      status: PaymentRecordStatus.PAID,
      idempotencyKey: 'key-1',
    };
    const uniqueError = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the fields: (`organizationId`,`idempotencyKey`)',
      {
        code: 'P2002',
        clientVersion: '6.19.2',
        meta: { target: ['organizationId', 'idempotencyKey'] },
      },
    );
    prisma.paymentRecord.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValue(existing);
    prisma.$transaction.mockRejectedValueOnce(uniqueError);

    await expect(service.create(validDto())).resolves.toBe(existing);

    expect(txPrisma.paymentRecord.create).not.toHaveBeenCalled();
  });

  it('leaves the organization untouched for a pending payment', async () => {
    const record = { id: 'payment-1', status: PaymentRecordStatus.PENDING };
    txPrisma.paymentRecord.create.mockResolvedValue(record);

    await expect(
      service.create(validDto({ status: PaymentRecordStatus.PENDING })),
    ).resolves.toBe(record);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(txPrisma.$queryRaw).not.toHaveBeenCalled();
    expect(txPrisma.organization.findUnique).not.toHaveBeenCalled();
    expect(txPrisma.organization.update).not.toHaveBeenCalled();
  });
});
