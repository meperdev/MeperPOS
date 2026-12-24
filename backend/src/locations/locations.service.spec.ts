import { OrgRole } from '@prisma/client';
import { LocationsService } from './locations.service';
import type { RequestUser } from '../common/interfaces/request-user.interface';

describe('LocationsService.create — plan quota transaction (S9/B4)', () => {
  const orgId = 'org-1';
  const txMock = {
    location: { create: jest.fn() },
  };
  const prismaMock = {
    $transaction: jest.fn(),
  };
  const planLimitServiceMock = {
    invalidateCache: jest.fn(),
    assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
  };

  const admin: RequestUser = {
    userId: 'admin-1',
    email: 'admin@example.test',
    organizationId: orgId,
    role: OrgRole.ADMIN,
    tokenVersion: 0,
    isSuperAdmin: false,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof txMock) => unknown) => callback(txMock),
    );
    txMock.location.create.mockResolvedValue({
      id: 'site-1',
      name: 'Sede norte',
      organizationId: orgId,
    });
  });

  it('creates under quota inside one transaction with the lock-wait budget (B4)', async () => {
    const service = new LocationsService(
      prismaMock as never,
      planLimitServiceMock as never,
    );

    const created = await service.create(admin, { name: 'Sede norte' });

    expect(created).toMatchObject({ id: 'site-1', name: 'Sede norte' });
    expect(planLimitServiceMock.assertCanCreateWithinTx).toHaveBeenCalledWith(
      expect.anything(),
      'locations',
      orgId,
    );
    // B4: a create queued behind the advisory-lock holder must not abort
    // on Prisma's default 5s transaction timeout first.
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
      maxWait: 5_000,
    });
    expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
      'locations',
      orgId,
    );
  });
});
