import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { CashRegistersService } from './cash-registers.service';

describe('CashRegistersService — plan quota (S-01/S-05/S-06)', () => {
  const orgId = 'org-1';
  const prismaMock = {
    $transaction: jest.fn(),
    location: {
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    organization: {
      findUnique: jest.fn(),
    },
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
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-1',
      type: 'STORE',
      active: true,
      isDefault: false,
      organizationId: orgId,
    });
    prismaMock.location.count.mockResolvedValue(1);
    prismaMock.organization.findUnique.mockResolvedValue({ plan: 'PRO' });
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

    const result = await service.create(
      { name: 'Caja 1', locationId: 'site-1' },
      orgId,
    );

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
      service.create({ name: 'Caja 1', locationId: 'site-1' }, orgId),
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

  it('rejects a register created at a site that is not in the organization, writing nothing (S13)', async () => {
    prismaMock.location.findFirst.mockResolvedValue(null);
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);

    await expect(
      service.create({ name: 'Caja 1', locationId: 'site-ajena' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.create).not.toHaveBeenCalled();
    expect(planLimitServiceMock.assertCanCreateWithinTx).not.toHaveBeenCalled();
  });

  it('scopes the name conflict and the default clearing to the register site (S13)', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);
    prismaMock.cashRegister.create.mockResolvedValue({
      id: 'cr-1',
      name: 'Caja 1',
      locationId: 'site-1',
      organizationId: orgId,
      active: true,
    });

    await service.create(
      { name: 'Caja 1', locationId: 'site-1', isDefault: true },
      orgId,
    );

    expect(prismaMock.cashRegister.findFirst).toHaveBeenCalledWith({
      where: { organizationId: orgId, locationId: 'site-1', name: 'Caja 1' },
    });
    expect(prismaMock.cashRegister.updateMany).toHaveBeenCalledWith({
      where: { organizationId: orgId, locationId: 'site-1', isDefault: true },
      data: { isDefault: false },
    });
    expect(prismaMock.cashRegister.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ locationId: 'site-1', isDefault: true }),
    });
  });

  it('lists registers by site when a site filter is given (S13)', async () => {
    prismaMock.cashRegister.findMany.mockResolvedValue([]);

    await service.findAll(orgId, 'site-1');

    expect(prismaMock.cashRegister.findMany).toHaveBeenCalledWith({
      where: { organizationId: orgId, locationId: 'site-1' },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('rejects moving a register to a site outside the organization (S13)', async () => {
    prismaMock.cashRegister.findFirst
      .mockResolvedValueOnce({
        id: 'cr-1',
        organizationId: orgId,
        locationId: 'site-1',
        name: 'Caja 1',
      })
      .mockResolvedValue(null);
    prismaMock.location.findFirst.mockResolvedValue(null);

    await expect(
      service.update('cr-1', { locationId: 'site-ajena' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.update).not.toHaveBeenCalled();
  });

  it('checks the rename conflict against the target site when moving (S13)', async () => {
    prismaMock.cashRegister.findFirst
      .mockResolvedValueOnce({
        id: 'cr-1',
        organizationId: orgId,
        locationId: 'site-1',
        name: 'Caja 1',
      })
      .mockResolvedValueOnce({
        id: 'cr-2',
        organizationId: orgId,
        locationId: 'site-2',
        name: 'Caja 2',
      });

    await expect(
      service.update('cr-1', { locationId: 'site-2', name: 'Caja 2' }, orgId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prismaMock.cashRegister.findFirst).toHaveBeenCalledWith({
      where: {
        organizationId: orgId,
        locationId: 'site-2',
        name: 'Caja 2',
        NOT: { id: 'cr-1' },
      },
    });
    expect(prismaMock.cashRegister.update).not.toHaveBeenCalled();
  });

  it('rejects moving the default register to a site that already has a default (A1)', async () => {
    prismaMock.cashRegister.findFirst
      .mockResolvedValueOnce({
        id: 'cr-1',
        organizationId: orgId,
        locationId: 'site-1',
        name: 'Caja 1',
        isDefault: true,
      })
      .mockResolvedValueOnce({
        id: 'cr-2',
        organizationId: orgId,
        locationId: 'site-2',
        name: 'Caja 2',
        isDefault: true,
      });

    await expect(
      service.update('cr-1', { locationId: 'site-2' }, orgId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prismaMock.cashRegister.update).not.toHaveBeenCalled();
    expect(prismaMock.cashRegister.updateMany).not.toHaveBeenCalled();
  });

  it('still moves the default register to a site without a default (previous behaviour)', async () => {
    prismaMock.cashRegister.findFirst
      .mockResolvedValueOnce({
        id: 'cr-1',
        organizationId: orgId,
        locationId: 'site-1',
        name: 'Caja 1',
        isDefault: true,
      })
      .mockResolvedValueOnce(null);
    prismaMock.cashRegister.update.mockResolvedValue({
      id: 'cr-1',
      organizationId: orgId,
      locationId: 'site-2',
      name: 'Caja 1',
      isDefault: true,
    });

    const result = await service.update(
      'cr-1',
      { locationId: 'site-2' },
      orgId,
    );

    expect(result.locationId).toBe('site-2');
    expect(prismaMock.cashRegister.update).toHaveBeenCalledWith({
      where: { id: 'cr-1' },
      data: { locationId: 'site-2' },
    });
  });

  it('rejects creating a register at a warehouse site (A3)', async () => {
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-w',
      type: 'WAREHOUSE',
      active: true,
      isDefault: false,
      organizationId: orgId,
    });
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);

    await expect(
      service.create({ name: 'Caja 1', locationId: 'site-w' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.create).not.toHaveBeenCalled();
    expect(planLimitServiceMock.assertCanCreateWithinTx).not.toHaveBeenCalled();
  });

  it('rejects creating a register at a paused site (A3)', async () => {
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-p',
      type: 'STORE',
      active: false,
      isDefault: false,
      organizationId: orgId,
    });
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);

    await expect(
      service.create({ name: 'Caja 1', locationId: 'site-p' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.create).not.toHaveBeenCalled();
    expect(planLimitServiceMock.assertCanCreateWithinTx).not.toHaveBeenCalled();
  });

  it('rejects creating a register at a site over the plan limit that does not operate (A3)', async () => {
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-o',
      type: 'STORE',
      active: true,
      isDefault: false,
      organizationId: orgId,
    });
    prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
    prismaMock.location.count.mockResolvedValue(3);
    prismaMock.cashRegister.findFirst.mockResolvedValue(null);

    await expect(
      service.create({ name: 'Caja 1', locationId: 'site-o' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.create).not.toHaveBeenCalled();
  });

  it('rejects moving a register onto a warehouse site (A3)', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      organizationId: orgId,
      locationId: 'site-1',
      name: 'Caja 1',
      isDefault: false,
    });
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-w',
      type: 'WAREHOUSE',
      active: true,
      isDefault: false,
      organizationId: orgId,
    });

    await expect(
      service.update('cr-1', { locationId: 'site-w' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.update).not.toHaveBeenCalled();
  });

  it('rejects moving a register onto a paused site (A3)', async () => {
    prismaMock.cashRegister.findFirst.mockResolvedValueOnce({
      id: 'cr-1',
      organizationId: orgId,
      locationId: 'site-1',
      name: 'Caja 1',
      isDefault: false,
    });
    prismaMock.location.findFirst.mockResolvedValue({
      id: 'site-p',
      type: 'STORE',
      active: false,
      isDefault: false,
      organizationId: orgId,
    });

    await expect(
      service.update('cr-1', { locationId: 'site-p' }, orgId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashRegister.update).not.toHaveBeenCalled();
  });
});
