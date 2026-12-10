import { ForbiddenException } from '@nestjs/common';
import { CashRegistersService } from './cash-registers.service';

describe('CashRegistersService — plan quota (S-01/S-05/S-06)', () => {
  const orgId = 'org-1';
  const prismaMock = {
    $transaction: jest.fn(),
    cashRegister: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
  };
  const planLimitServiceMock = {
    invalidateCache: jest.fn(),
    assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
  };
  let service: CashRegistersService;

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof prismaMock) => unknown) =>
        callback(prismaMock),
    );
    service = new CashRegistersService(
      prismaMock as never,
      planLimitServiceMock as never,
    );
  });

  it('creates under quota and invalidates the cached count (previous behaviour)', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);
    prismaMock.cashRegister.create.mockResolvedValue({
      id: 'cr-1',
      name: 'Caja 1',
      organizationId: orgId,
      active: true,
    });

    const result = await service.create({ name: 'Caja 1' }, orgId);

    expect(result.name).toBe('Caja 1');
    expect(planLimitServiceMock.assertCanCreateWithinTx).toHaveBeenCalledWith(
      expect.anything(),
      'cashRegisters',
      orgId,
    );
    expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
      'cashRegisters',
      orgId,
    );
  });

  it('rejects the create inside the transaction when the quota check fails, writing nothing', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);
    planLimitServiceMock.assertCanCreateWithinTx.mockRejectedValueOnce(
      new ForbiddenException('Plan limit exceeded for cashRegisters'),
    );

    await expect(
      service.create({ name: 'Caja 1' }, orgId),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prismaMock.cashRegister.create).not.toHaveBeenCalled();
    expect(prismaMock.cashRegister.updateMany).not.toHaveBeenCalled();
  });

  it('remove invalidates the cached cash-register count so the freed slot is usable immediately', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValue({
      id: 'cr-1',
      name: 'Caja 1',
      organizationId: orgId,
    });
    prismaMock.cashRegister.delete.mockResolvedValue({ id: 'cr-1' });

    await service.remove('cr-1', orgId);

    expect(prismaMock.cashRegister.delete).toHaveBeenCalledWith({
      where: { id: 'cr-1' },
    });
    expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
      'cashRegisters',
      orgId,
    );
  });
});
