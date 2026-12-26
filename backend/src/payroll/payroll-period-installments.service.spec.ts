import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { CacheService } from '../common/services/cache.service';
import { testPayrollFinancialCache } from '../../test/payroll-financial-cache';
import type { PrismaService } from '../prisma/prisma.service';
import { PayrollPeriodInstallmentsService } from './payroll-period-installments.service';

const actor = {
  userId: 'u',
  organizationId: 'org',
  role: 'ADMIN',
} as RequestUser;
const input = {
  employeeId: 'emp',
  obligationId: 'period',
  amount: '40.00',
  date: '2024-02-29',
  method: 'CASH',
};

function setup() {
  const cache = new CacheService();
  const period = {
    id: 'period',
    kind: 'FIXED_PERIOD',
    status: 'PENDING',
    periodAmount: new Prisma.Decimal('100'),
    // Null is the unspecified stored choice, never "disabled".
    expenseEnabled: null as boolean | null,
    selectedExpenseDate: null as Date | null,
    installments: [
      {
        outflow: {
          id: 'old-cash',
          amount: new Prisma.Decimal('30'),
          date: new Date('2024-01-15T00:00:00.000Z'),
          method: 'CASH',
          _count: { installments: 1 },
        },
      },
    ],
    // Installments of a completed payment this one counts as already paid (L327).
    installmentReferences: [] as Array<{
      amount: Prisma.Decimal;
      sourceInstallment: {
        outflow: {
          id: string;
          amount: Prisma.Decimal;
          date: Date;
          method: string;
        };
      };
    }>,
  };
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ id: 'emp' }])
      .mockResolvedValueOnce([{ id: 'period' }])
      // Third lookup is the Organization lock of the category resolution.
      .mockResolvedValue([{ id: 'org' }]),
    payrollObligation: {
      findFirst: jest.fn().mockResolvedValue(period),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payrollCashOutflow: { create: jest.fn().mockResolvedValue({ id: 'cash' }) },
    payrollInstallment: {
      create: jest.fn().mockResolvedValue({ id: 'installment' }),
    },
    payrollExpenseCategory: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ labelId: 'lbl', groupId: 'grp' }),
    },
    expenseGroup: {
      findUnique: jest.fn().mockResolvedValue({ id: 'grp', active: true }),
    },
    expenseLabel: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'lbl',
        groupId: 'grp',
        active: true,
        group: { active: true },
      }),
    },
    payrollObligationExpense: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    expense: { create: jest.fn().mockResolvedValue({ id: 'expense' }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit' }) },
  };
  const transaction = jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
    fn(tx),
  );
  return {
    cache,
    period,
    tx,
    transaction,
    service: new PayrollPeriodInstallmentsService(
      { $transaction: transaction } as unknown as PrismaService,
      cache,
    ),
  };
}

describe('PayrollPeriodInstallmentsService (mock transaction only)', () => {
  it('maps a transaction timeout to a retryable service error', async () => {
    const { service, transaction } = setup();
    transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('transaction expired', {
        code: 'P2028',
        clientVersion: 'test',
      }),
    );
    await expect(service.create(input, 'org', actor)).rejects.toMatchObject({
      status: 503,
      message:
        'No se pudo confirmar la operación. Verifique su estado antes de reintentar',
    });
  });

  it('records a real outflow and installment under employee then obligation locks, including for inactive employees', async () => {
    const { tx, service } = setup();
    const result = await service.create(input, 'org', actor);
    expect(result).toMatchObject({
      paid: '70.00',
      balance: '30.00',
      status: 'PENDING',
    });
    expect(tx.$queryRaw.mock.calls[0][0].join('?')).toMatch(
      /FROM "Employee"[\s\S]*FOR UPDATE/,
    );
    expect(tx.$queryRaw.mock.calls[1][0].join('?')).toMatch(
      /FROM "PayrollObligation"[\s\S]*FOR UPDATE/,
    );
    expect(tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['emp', 'org']);
    expect(tx.$queryRaw.mock.calls[1].slice(1)).toEqual([
      'period',
      'org',
      'emp',
    ]);
    expect(tx.payrollCashOutflow.create).toHaveBeenCalledWith({
      data: {
        organizationId: 'org',
        employeeId: 'emp',
        actorId: 'u',
        amount: new Prisma.Decimal('40'),
        date: new Date('2024-02-29T00:00:00.000Z'),
        method: 'CASH',
      },
    });
    expect(tx.payrollInstallment.create).toHaveBeenCalledWith({
      data: {
        organizationId: 'org',
        employeeId: 'emp',
        obligationId: 'period',
        outflowId: 'cash',
      },
    });
  });
  it('completes only at the exact outstanding balance', async () => {
    const { tx, service } = setup();
    expect(
      await service.create({ ...input, amount: '70' }, 'org', actor),
    ).toMatchObject({ paid: '100.00', balance: '0.00', status: 'COMPLETED' });
    expect(tx.payrollObligation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED' }),
      }),
    );
  });
  it('rejects overpayment without creating an outflow', async () => {
    const { tx, service } = setup();
    await expect(
      service.create({ ...input, amount: '70.01' }, 'org', actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
  });
  it('fails closed on a shared cash identity until correction semantics exist', async () => {
    const { tx, service } = setup();
    const period = await tx.payrollObligation.findFirst();
    period.installments[0].outflow._count.installments = 2;
    await expect(service.create(input, 'org', actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
  });
  it('rejects a shared outflow before an ordinary installment without writes', async () => {
    const { tx, service } = setup();
    const period = await tx.payrollObligation.findFirst();
    period.installments[0].outflow._count.installments = 2;
    period.installments.push({
      outflow: {
        amount: new Prisma.Decimal('20'),
        _count: { installments: 1 },
      },
    });
    await expect(service.create(input, 'org', actor)).rejects.toEqual(
      new ConflictException(
        'Abono compartido requiere protocolo de corrección',
      ),
    );
    expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
    expect(tx.payrollInstallment.create).not.toHaveBeenCalled();
    expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
  });
  it.each(['40', '50'])(
    'rejects a shared outflow after an ordinary installment for amount %s without writes',
    async (amount) => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.installments.push({
        outflow: {
          amount: new Prisma.Decimal('20'),
          _count: { installments: 2 },
        },
      });
      await expect(
        service.create({ ...input, amount }, 'org', actor),
      ).rejects.toEqual(
        new ConflictException(
          'Abono compartido requiere protocolo de corrección',
        ),
      );
      expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
      expect(tx.payrollInstallment.create).not.toHaveBeenCalled();
      expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
    },
  );
  it.each(['0', '-1', '1e2', '0.001', '1'.repeat(131073)])(
    'rejects invalid amount before transaction',
    async (amount) => {
      const { service, transaction } = setup();
      await expect(
        service.create({ ...input, amount }, 'org', actor),
      ).rejects.toThrow();
      expect(transaction).not.toHaveBeenCalled();
    },
  );
  it.each(['COMPLETED', 'SHIFT_GROUP'])(
    'rejects unavailable obligation %s',
    async (value) => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      if (value === 'COMPLETED') period.status = value;
      else period.kind = value;
      await expect(service.create(input, 'org', actor)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
    },
  );
  it('propagates a write error without claiming rollback', async () => {
    const { tx, service } = setup();
    const error = new Error('write failed');
    tx.payrollInstallment.create.mockRejectedValueOnce(error);
    await expect(service.create(input, 'org', actor)).rejects.toBe(error);
    expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
  });
  it('rejects a zero-count status update after both create calls', async () => {
    const { tx, service } = setup();
    tx.payrollObligation.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.create(input, 'org', actor)).rejects.toEqual(
      new ConflictException('Pago modificado'),
    );
    expect(tx.payrollCashOutflow.create).toHaveBeenCalledTimes(1);
    expect(tx.payrollInstallment.create).toHaveBeenCalledTimes(1);
    expect(tx.payrollObligation.updateMany).toHaveBeenCalledTimes(1);
    expect(
      tx.payrollCashOutflow.create.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.payrollInstallment.create.mock.invocationCallOrder[0]);
    expect(
      tx.payrollInstallment.create.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.payrollObligation.updateMany.mock.invocationCallOrder[0]);
  });
  it.each(['outflow', 'installment', 'status'] as const)(
    'propagates the %s write error and stops at that boundary',
    async (boundary) => {
      const { tx, service } = setup();
      const error = new Error(`${boundary} write failed`);
      const writes = [
        tx.payrollCashOutflow.create,
        tx.payrollInstallment.create,
        tx.payrollObligation.updateMany,
      ];
      const failingIndex = ['outflow', 'installment', 'status'].indexOf(
        boundary,
      );
      writes[failingIndex].mockRejectedValueOnce(error);
      await expect(service.create(input, 'org', actor)).rejects.toBe(error);
      writes.forEach((write, index) => {
        expect(write).toHaveBeenCalledTimes(index <= failingIndex ? 1 : 0);
        if (index > 0 && index <= failingIndex)
          expect(writes[index - 1].mock.invocationCallOrder[0]).toBeLessThan(
            write.mock.invocationCallOrder[0],
          );
      });
    },
  );
  it('rejects unauthorized actors before a transaction', async () => {
    const { service, transaction } = setup();
    await expect(
      service.create(input, 'org', {
        ...actor,
        role: 'CASHIER',
      } as RequestUser),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
  });

  // S5/S8: the optional expense is written inside the completing transaction,
  // after the payroll locks and the tenant lock of the category resolution.
  // These mocks prove ordering and requested effects only; real rollback and
  // PostgreSQL locking stay unverified.
  describe('completion expense', () => {
    it('creates the expense, its payment mirrors and the payroll link in the same transaction', async () => {
      const { tx, transaction, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;

      await expect(
        service.create({ ...input, amount: '70' }, 'org', actor),
      ).resolves.toMatchObject({ status: 'COMPLETED' });

      // The category resolution reuses this transaction and locks the tenant row
      // after the employee and obligation locks.
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(4);
      expect(tx.$queryRaw.mock.calls[2][0].join('?')).toMatch(
        /FROM "Organization"[\s\S]*FOR UPDATE/,
      );
      expect(tx.$queryRaw.mock.calls[3][0].join('?')).toMatch(
        /FROM "ExpenseLabel"[\s\S]*JOIN "ExpenseGroup"[\s\S]*FOR UPDATE OF g, l/,
      );
      expect(tx.$queryRaw.mock.calls[2].slice(1)).toEqual(['org']);
      // Employee and obligation locks both precede the tenant lock.
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.$queryRaw.mock.invocationCallOrder[2],
      );
      expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
        tx.$queryRaw.mock.invocationCallOrder[2],
      );
      expect(tx.payrollExpenseCategory.findUnique).toHaveBeenCalledWith({
        where: { organizationId: 'org' },
      });

      // Tenant and actor come from the validated request, never from the input.
      expect(tx.expense.create).toHaveBeenCalledTimes(1);
      expect(tx.expense.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org',
          labelId: 'lbl',
          description: null,
          date: new Date('2024-02-29T05:00:00.000Z'),
          total: new Prisma.Decimal('100.00'),
          status: 'PAID',
          createdById: 'u',
          payments: {
            create: [
              {
                organizationId: 'org',
                amount: new Prisma.Decimal('30.00'),
                method: 'CASH',
                date: new Date('2024-01-15T05:00:00.000Z'),
              },
              {
                organizationId: 'org',
                amount: new Prisma.Decimal('70.00'),
                method: 'CASH',
                date: new Date('2024-02-29T05:00:00.000Z'),
              },
            ],
          },
        },
        select: { id: true },
      });
      expect(tx.payrollObligationExpense.create).toHaveBeenCalledWith({
        data: {
          obligationId: 'period',
          organizationId: 'org',
          employeeId: 'emp',
          expenseId: 'expense',
        },
      });
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'u',
            organizationId: 'org',
            action: 'EXPENSE_CREATED',
            resource: 'Expense',
            resourceId: 'expense',
          }),
        }),
      );
      // The expense is written before the status transition it belongs to.
      expect(tx.expense.create.mock.invocationCallOrder[0]).toBeLessThan(
        tx.payrollObligation.updateMany.mock.invocationCallOrder[0],
      );
    });

    it('uses the stored expense date when the payment selected one', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;
      period.selectedExpenseDate = new Date('2024-03-05T00:00:00.000Z');

      await service.create({ ...input, amount: '70' }, 'org', actor);

      expect(
        (tx.expense.create.mock.calls[0][0] as { data: { date: Date } }).data
          .date,
      ).toEqual(new Date('2024-03-05T05:00:00.000Z'));
    });

    it.each([
      ['disabled', false],
      ['unknown', null],
    ])(
      'writes no expense and resolves no category when the choice is %s',
      async (_case, choice) => {
        const { tx, service } = setup();
        const period = await tx.payrollObligation.findFirst();
        period.expenseEnabled = choice;

        await expect(
          service.create({ ...input, amount: '70' }, 'org', actor),
        ).resolves.toMatchObject({ status: 'COMPLETED' });

        expect(tx.expense.create).not.toHaveBeenCalled();
        expect(tx.payrollObligationExpense.create).not.toHaveBeenCalled();
        // No category work at all: only the employee and obligation locks ran.
        expect(tx.payrollExpenseCategory.findUnique).not.toHaveBeenCalled();
        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(tx.payrollObligation.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED' }),
          }),
        );
      },
    );

    it('writes no expense while the payment is not completed', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;

      await expect(service.create(input, 'org', actor)).resolves.toMatchObject({
        status: 'PENDING',
      });

      expect(tx.expense.create).not.toHaveBeenCalled();
      expect(tx.payrollExpenseCategory.findUnique).not.toHaveBeenCalled();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('fails closed with no expense or status writes when the payroll category is inactive', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;
      tx.expenseGroup.findUnique.mockResolvedValueOnce({
        id: 'grp',
        active: false,
      });

      await expect(
        service.create({ ...input, amount: '70' }, 'org', actor),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(tx.expense.create).not.toHaveBeenCalled();
      expect(tx.payrollObligationExpense.create).not.toHaveBeenCalled();
      expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
    });

    it('fails the whole completion above the expense limit without expense or status writes', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;
      period.periodAmount = new Prisma.Decimal('10000000000');
      period.installments.length = 0;

      await expect(
        service.create({ ...input, amount: '10000000000' }, 'org', actor),
      ).rejects.toThrow(
        'El gasto de nómina supera $9.999.999.999,99; el pago no se puede completar con gasto',
      );

      // The limit is decided before any category or expense work.
      expect(tx.payrollExpenseCategory.findUnique).not.toHaveBeenCalled();
      expect(tx.expense.create).not.toHaveBeenCalled();
      expect(tx.payrollObligationExpense.create).not.toHaveBeenCalled();
      expect(tx.auditLog.create).not.toHaveBeenCalled();
      expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
      // The mock has no rollback: it only proves the failed completion never
      // requests the later writes. Real rollback of the outflow/installment needs
      // PostgreSQL.
      expect(tx.payrollCashOutflow.create).toHaveBeenCalledTimes(1);
    });
  });

  // L327/L338: a replacement payment references the valid installments of a
  // completed payment, so their cash already counts as paid here. Paying the
  // remaining balance is what completes it - without a second outflow for the
  // referenced money and without double counting.
  describe('referenced cash', () => {
    const reference = (
      amount: string,
      id = 'ref-cash',
      sourceAmount = amount,
    ) => ({
      amount: new Prisma.Decimal(amount),
      sourceInstallment: {
        outflow: {
          id,
          amount: new Prisma.Decimal(sourceAmount),
          date: new Date('2024-01-20T00:00:00.000Z'),
          method: 'TRANSFER',
        },
      },
    });

    // Regression guard for the read this whole block depends on: without the
    // relation in the locked query, references would silently count as zero.
    it('requests referenced installments in the locked payment read', async () => {
      const { tx, service } = setup();
      await service.create(input, 'org', actor);
      expect(
        JSON.stringify(tx.payrollObligation.findFirst.mock.calls[0][0]),
      ).toContain('installmentReferences');
    });

    it('counts referenced installments as already paid when the balance is paid', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.installmentReferences = [reference('40')];

      await expect(
        service.create({ ...input, amount: '30' }, 'org', actor),
      ).resolves.toMatchObject({
        paid: '100.00',
        balance: '0.00',
        status: 'COMPLETED',
      });
      // Only the installment the caller actually paid creates cash.
      expect(tx.payrollCashOutflow.create).toHaveBeenCalledTimes(1);
      expect(tx.payrollCashOutflow.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ amount: new Prisma.Decimal('30') }),
      });
      expect(tx.payrollObligation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'COMPLETED' }),
        }),
      );
    });

    it('rejects a new installment when referenced cash already covers the balance', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.installmentReferences = [reference('70')];

      await expect(
        service.create({ ...input, amount: '1' }, 'org', actor),
      ).rejects.toEqual(new ConflictException('Saldo de pago inconsistente'));
      expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
      expect(tx.payrollInstallment.create).not.toHaveBeenCalled();
      expect(tx.payrollObligation.updateMany).not.toHaveBeenCalled();
    });

    it('fails closed when a reference disagrees with the live source cash', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      // The snapshot says 40 but the referenced cash is 30: no money may be shown.
      period.installmentReferences = [reference('40', 'ref-cash', '30')];

      await expect(service.create(input, 'org', actor)).rejects.toEqual(
        new ConflictException('Historial de referencias inconsistente'),
      );
      expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
      expect(tx.payrollInstallment.create).not.toHaveBeenCalled();
    });

    it('fails closed when a reference points at cash this payment already holds', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      // Same real outflow as an own installment: counting it twice is not money.
      period.installmentReferences = [reference('30', 'old-cash')];

      await expect(service.create(input, 'org', actor)).rejects.toEqual(
        new ConflictException('Historial de referencias inconsistente'),
      );
      expect(tx.payrollCashOutflow.create).not.toHaveBeenCalled();
    });

    it('mirrors referenced real cash in the completion expense', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;
      period.installmentReferences = [reference('40')];

      await service.create({ ...input, amount: '30' }, 'org', actor);

      // The expense keeps the original date and method of the referenced cash and
      // adds the installment that completed the payment. No third mirror exists.
      expect(tx.expense.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          total: new Prisma.Decimal('100.00'),
          payments: {
            create: [
              {
                organizationId: 'org',
                amount: new Prisma.Decimal('30.00'),
                method: 'CASH',
                date: new Date('2024-01-15T05:00:00.000Z'),
              },
              {
                organizationId: 'org',
                amount: new Prisma.Decimal('40.00'),
                method: 'TRANSFER',
                date: new Date('2024-01-20T05:00:00.000Z'),
              },
              {
                organizationId: 'org',
                amount: new Prisma.Decimal('30.00'),
                method: 'CASH',
                date: new Date('2024-02-29T05:00:00.000Z'),
              },
            ],
          },
        }),
        select: { id: true },
      });
      expect(tx.payrollCashOutflow.create).toHaveBeenCalledTimes(1);
    });

    // S5: a replacement now stores its own expense choice, so the completion seam
    // must apply it to the replacement's total - referenced real cash plus the
    // installment that completed the payment - exactly once.
    it('writes one expense whose payments equal the completed replacement total', async () => {
      const { tx, service } = setup();
      const period = await tx.payrollObligation.findFirst();
      period.expenseEnabled = true;
      period.selectedExpenseDate = new Date('2026-11-15T00:00:00.000Z');
      period.installmentReferences = [reference('40')];

      await expect(
        service.create({ ...input, amount: '30' }, 'org', actor),
      ).resolves.toMatchObject({ status: 'COMPLETED', paid: '100.00' });

      expect(tx.expense.create).toHaveBeenCalledTimes(1);
      const data = tx.expense.create.mock.calls[0][0].data as {
        total: Prisma.Decimal;
        date: Date;
        payments: {
          create: { amount: Prisma.Decimal; method: string; date: Date }[];
        };
      };
      const payments = data.payments.create;
      const sum = payments.reduce(
        (total, payment) => total.plus(payment.amount.toFixed(2)),
        new Prisma.Decimal(0),
      );
      // One expense, mirroring every real outflow it pays for: the payment's own
      // cash, the referenced cash and the installment that completed it.
      expect(payments).toHaveLength(3);
      expect(sum.toFixed(2)).toBe(data.total.toFixed(2));
      expect(data.total).toEqual(new Prisma.Decimal('100.00'));
      // The stored choice supplies the expense date, and it is not the completion
      // day of the new installment.
      expect(data.date).toEqual(new Date('2026-11-15T05:00:00.000Z'));
      expect(tx.payrollCashOutflow.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['disabled', false],
      ['unspecified', null],
    ])(
      'writes no expense when a completing replacement has a %s expense choice',
      async (_case, choice) => {
        const { tx, service } = setup();
        const period = await tx.payrollObligation.findFirst();
        period.expenseEnabled = choice;
        period.installmentReferences = [reference('40')];

        await expect(
          service.create({ ...input, amount: '30' }, 'org', actor),
        ).resolves.toMatchObject({ status: 'COMPLETED', paid: '100.00' });

        expect(tx.expense.create).not.toHaveBeenCalled();
        expect(tx.payrollObligationExpense.create).not.toHaveBeenCalled();
        // No category work at all: only the employee and obligation locks ran.
        expect(tx.payrollExpenseCategory.findUnique).not.toHaveBeenCalled();
        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(tx.payrollObligation.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'COMPLETED' }),
          }),
        );
      },
    );
  });
});

testPayrollFinancialCache((expenseEnabled) => {
  const { cache, period, service, transaction, tx } = setup();
  period.expenseEnabled = expenseEnabled;
  return {
    cache,
    transaction,
    createExpense: tx.expense.create,
    responseKeys: ['balance', 'installment', 'outflow', 'paid', 'status'],
    write: (partial) =>
      service.create(
        { ...input, amount: partial ? '40.00' : '70' },
        'org',
        actor,
      ),
  };
});
