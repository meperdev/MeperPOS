import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrgRole } from '@prisma/client';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let service: UsersService;

  const prismaMock = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    organizationUser: {
      findFirst: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
  };

  const planLimitServiceMock = {
    invalidateCache: jest.fn(),
    assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
    lockWithinTx: jest.fn().mockResolvedValue(undefined),
  };

  const authServiceMock = {
    revokeUserTokens: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof prismaMock) => unknown) =>
        callback(prismaMock),
    );
    service = new UsersService(
      prismaMock as never,
      planLimitServiceMock as never,
      authServiceMock as never,
    );
  });

  // These removal tests pin the last-admin and primary-owner rules, so they act
  // as a SUPER_ADMIN, which the admin-account rule always lets through.
  const superAdminActor = {
    userId: 'super-1',
    role: 'SUPER_ADMIN' as const,
    isSuperAdmin: true,
  };

  it('rejects creating a user inside an organization when the in-transaction quota check fails, writing nothing', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    planLimitServiceMock.assertCanCreateWithinTx.mockRejectedValueOnce(
      new ForbiddenException('Plan limit exceeded for users'),
    );

    await expect(
      service.create(
        {
          email: 'over@example.com',
          password: 'S3cure-Passphrase-42',
          name: 'Over Quota',
          role: OrgRole.CASHIER,
        },
        'org-1',
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(planLimitServiceMock.assertCanCreateWithinTx).toHaveBeenCalledWith(
      expect.anything(),
      'users',
      'org-1',
    );
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    // B4: a create queued behind the advisory-lock holder must not abort
    // on Prisma's default 5s transaction timeout first.
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30_000,
      maxWait: 5_000,
    });
  });

  it('creates users without returning password fields', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      name: 'User One',
      active: true,
      createdAt: new Date('2026-03-24T00:00:00.000Z'),
      updatedAt: new Date('2026-03-24T00:00:00.000Z'),
    });

    const result = await service.create({
      email: 'user@example.com',
      password: 'S3cure-Passphrase-42',
      name: 'User One',
    });

    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'user@example.com',
          name: 'User One',
          password: expect.any(String),
        }),
        select: expect.any(Object),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        id: 'user-1',
        email: 'user@example.com',
        name: 'User One',
      }),
    );
    expect(result).not.toHaveProperty('password');
  });

  it('hashes new passwords with the configured bcrypt cost', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: 'user-cost',
      email: 'cost@example.com',
      name: 'Cost Check',
      active: true,
      createdAt: new Date('2026-03-24T00:00:00.000Z'),
      updatedAt: new Date('2026-03-24T00:00:00.000Z'),
    });

    await service.create({
      email: 'cost@example.com',
      password: 'S3cure-Passphrase-42',
      name: 'Cost Check',
    });

    const invocation = prismaMock.user.create.mock.calls[0][0] as {
      data: { password: string };
    };

    // bcrypt embeds the cost factor in the hash prefix ($2a$12$...).
    expect(invocation.data.password).toMatch(/^\$2[aby]\$12\$/);
  });

  it('rejects duplicate emails on update', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'old@example.com',
      active: true,
    });
    prismaMock.user.findFirst.mockResolvedValue({ id: 'user-3' });

    await expect(
      service.update(
        'admin-1',
        'user-2',
        { email: 'taken@example.com' },
        undefined,
        undefined,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns audit context with meaningful field-level summary on update', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'old@example.com',
      name: 'Old Name',
      active: true,
    });
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.update.mockResolvedValue({
      id: 'user-2',
      email: 'new@example.com',
      name: 'New Name',
      active: true,
      createdAt: new Date('2026-03-24T00:00:00.000Z'),
      updatedAt: new Date('2026-03-24T01:00:00.000Z'),
    });

    const result = await service.update(
      'admin-1',
      'user-2',
      {
        email: 'new@example.com',
        name: 'New Name',
      },
      undefined,
      undefined,
    );

    expect(result).toEqual(
      expect.objectContaining({
        id: 'user-2',
        email: 'new@example.com',
        name: 'New Name',
      }),
    );
    expect(Object.getOwnPropertyDescriptor(result, '__auditContext')).toEqual(
      expect.objectContaining({
        enumerable: false,
        value: expect.objectContaining({
          resourceId: 'user-2',
          summary: expect.stringContaining('name, email'),
          metadata: expect.objectContaining({
            changedFields: ['name', 'email'],
          }),
        }),
      }),
    );
  });

  it('prevents admins from deactivating themselves', async () => {
    await expect(
      service.toggleActive('admin-1', 'admin-1', undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('prevents admins from deleting themselves', async () => {
    await expect(
      service.remove('admin-1', 'admin-1', undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it('returns audit context with the deleted user id', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.user.delete.mockResolvedValue({ id: 'user-2' });

    const result = await service.remove(
      'admin-1',
      'user-2',
      undefined,
      undefined,
    );

    expect(result).toEqual({ message: 'User deleted successfully' });
    expect(Object.getOwnPropertyDescriptor(result, '__auditContext')).toEqual(
      expect.objectContaining({
        enumerable: false,
        value: expect.objectContaining({
          resourceId: 'user-2',
          summary: 'Deleted user User Two (user2@example.com)',
        }),
      }),
    );
  });

  it('resets passwords from the users boundary and attaches the audit context', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
    });
    prismaMock.organizationUser.count.mockResolvedValue(1);
    prismaMock.user.update.mockResolvedValue({ id: 'user-2' });

    const result = await service.resetPassword(
      'admin-1',
      'user-2',
      {
        newPassword: 'NuevaClaveSegura123',
      },
      'org-1',
      undefined,
    );

    expect(result).toEqual({ message: 'Contraseña restablecida exitosamente' });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: { password: expect.any(String) },
    });
    // Credential hygiene: the reset revokes the target's active sessions.
    expect(authServiceMock.revokeUserTokens).toHaveBeenCalledWith('user-2');
    // The audit row is written by AuditInterceptor from this attached
    // context; the service must not write it manually anymore.
    expect((result as { __auditContext?: unknown }).__auditContext).toEqual({
      resource: 'User',
      resourceId: 'user-2',
      summary: 'Reset password for user User Two (user2@example.com)',
      metadata: {
        targetUserId: 'user-2',
        targetUserEmail: 'user2@example.com',
        targetUserName: 'User Two',
      },
    });
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it('filters findAll by organizationId when provided', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);

    await service.findAll('org-1');

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationUsers: {
            some: { organizationId: 'org-1' },
          },
        },
      }),
    );
  });

  it('returns each member with its role and primary-owner flag in that organization', async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: 'owner-1',
        email: 'owner@example.com',
        name: 'Owner',
        active: true,
        organizationUsers: [{ role: 'ADMIN', isPrimaryOwner: true }],
      },
      {
        id: 'cashier-1',
        email: 'cashier@example.com',
        name: 'Cashier',
        active: true,
        organizationUsers: [{ role: 'CASHIER', isPrimaryOwner: false }],
      },
    ]);

    const users = await service.findAll('org-1');

    // Only the membership of the caller's organization is read.
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          organizationUsers: {
            where: { organizationId: 'org-1' },
            select: { role: true, isPrimaryOwner: true },
          },
        }),
      }),
    );
    expect(users).toEqual([
      {
        id: 'owner-1',
        email: 'owner@example.com',
        name: 'Owner',
        active: true,
        role: 'ADMIN',
        isPrimaryOwner: true,
      },
      {
        id: 'cashier-1',
        email: 'cashier@example.com',
        name: 'Cashier',
        active: true,
        role: 'CASHIER',
        isPrimaryOwner: false,
      },
    ]);
  });

  it('throws ForbiddenException when updating a user outside the organization', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue(null);

    await expect(
      service.update(
        'admin-1',
        'user-2',
        { name: 'Hacked' },
        'org-1',
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to update a multi-org user and leaves the global row untouched', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'shared-user',
      email: 'shared@example.com',
      name: 'Shared User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'shared-user',
      organizationId: 'org-1',
    });
    // The target belongs to two organizations: org admins must not mutate
    // the global identity other organizations share.
    prismaMock.organizationUser.count.mockResolvedValue(2);

    await expect(
      service.update(
        'admin-1',
        'shared-user',
        { name: 'Mutated' },
        'org-1',
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('refuses to reset the password of a multi-org user without revoking anything', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'shared-user',
      email: 'shared@example.com',
      name: 'Shared User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'shared-user',
      organizationId: 'org-1',
    });
    prismaMock.organizationUser.count.mockResolvedValue(2);

    await expect(
      service.resetPassword(
        'admin-1',
        'shared-user',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(authServiceMock.revokeUserTokens).not.toHaveBeenCalled();
  });

  it('refuses to toggle a multi-org user active flag', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'shared-user',
      email: 'shared@example.com',
      name: 'Shared User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'shared-user',
      organizationId: 'org-1',
    });
    prismaMock.organizationUser.count.mockResolvedValue(2);

    await expect(
      service.toggleActive('admin-1', 'shared-user', 'org-1', undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('prevents removing the primary owner', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'ADMIN',
      isPrimaryOwner: true,
    });

    await expect(
      service.remove('admin-1', 'user-2', 'org-1', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
  });

  it('prevents removing the last admin of an organization', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'ADMIN',
      isPrimaryOwner: false,
    });
    prismaMock.organizationUser.count.mockResolvedValue(1);

    await expect(
      service.remove('admin-1', 'user-2', 'org-1', superAdminActor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
  });

  it('lets an ordinary admin go while the primary owner, now an ADMIN, remains', async () => {
    // The primary owner is an ADMIN membership, so it counts toward "an
    // organization keeps an admin" and an ordinary ADMIN cannot remove it.
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-2',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'ADMIN',
      isPrimaryOwner: false,
    });
    prismaMock.organizationUser.delete.mockResolvedValue({ id: 'ou-2' });
    prismaMock.organizationUser.count.mockImplementation(
      async ({ where }: { where: { role?: string } }) =>
        where.role === 'ADMIN' ? 2 : 1,
    );

    const result = await service.remove(
      'owner-1',
      'user-2',
      'org-1',
      superAdminActor,
    );

    expect(prismaMock.organizationUser.count).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', role: 'ADMIN' },
    });
    expect(prismaMock.organizationUser.delete).toHaveBeenCalledWith({
      where: { id: 'ou-2' },
    });
    expect(result).toEqual({ message: 'User removed from organization' });
  });

  it('removes only the membership when the user belongs to another organization', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'shared@example.com',
      name: 'Shared User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    prismaMock.organizationUser.delete.mockResolvedValue({ id: 'ou-1' });
    // One membership remains in the other organization.
    prismaMock.organizationUser.count.mockResolvedValue(1);

    const result = await service.remove(
      'admin-1',
      'user-2',
      'org-1',
      undefined,
    );

    expect(prismaMock.organizationUser.delete).toHaveBeenCalledWith({
      where: { id: 'ou-1' },
    });
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
    expect(result).toEqual({ message: 'User removed from organization' });
  });

  it('hard-deletes the global account when removing the last membership', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'solo@example.com',
      name: 'Solo User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    prismaMock.organizationUser.delete.mockResolvedValue({ id: 'ou-1' });
    prismaMock.organizationUser.count.mockResolvedValue(0);
    prismaMock.user.delete.mockResolvedValue({ id: 'user-2' });

    const result = await service.remove(
      'admin-1',
      'user-2',
      'org-1',
      undefined,
    );

    expect(prismaMock.organizationUser.delete).toHaveBeenCalledWith({
      where: { id: 'ou-1' },
    });
    expect(prismaMock.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-2' },
    });
    expect(result).toEqual({ message: 'User deleted successfully' });
  });

  it('takes the user-memberships advisory lock after the organization lock when removing a membership (S15)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'solo@example.com',
      name: 'Solo User',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    prismaMock.organizationUser.delete.mockResolvedValue({ id: 'ou-1' });
    prismaMock.organizationUser.count.mockResolvedValue(0);
    prismaMock.user.delete.mockResolvedValue({ id: 'user-2' });

    await service.remove('admin-1', 'user-2', 'org-1', undefined);

    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, key] = prismaMock.$executeRaw.mock.calls[0] as unknown as [
      string[],
      string,
    ];
    expect(strings.join('')).toContain('pg_advisory_xact_lock(hashtext(');
    expect(key).toBe('user-memberships:user-2');
    // Lock ordering: the organization users lock is taken first, the
    // user-memberships lock second, everywhere both are taken.
    expect(
      planLimitServiceMock.lockWithinTx.mock.invocationCallOrder[0],
    ).toBeLessThan(prismaMock.$executeRaw.mock.invocationCallOrder[0]);
  });

  it('rejects removing a member who became the last ADMIN after the unlocked read (S14)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    const cashierMembership = {
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'CASHIER',
      isPrimaryOwner: false,
    };
    // Tenant lookup and the unlocked read see CASHIER; the locked re-read
    // sees the concurrent promotion to ADMIN.
    prismaMock.organizationUser.findFirst
      .mockResolvedValueOnce(cashierMembership)
      .mockResolvedValueOnce(cashierMembership)
      .mockResolvedValueOnce({
        id: 'ou-1',
        userId: 'user-2',
        organizationId: 'org-1',
        role: 'ADMIN',
        isPrimaryOwner: false,
      });
    prismaMock.organizationUser.count.mockResolvedValue(1);

    await expect(
      service.remove('admin-1', 'user-2', 'org-1', superAdminActor),
    ).rejects.toThrow('Cannot remove the last admin of an organization');

    expect(planLimitServiceMock.lockWithinTx).toHaveBeenCalledWith(
      expect.anything(),
      'users',
      'org-1',
    );
    expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it('rejects a non-owner ADMIN removing a member promoted to ADMIN after the unlocked read (S14)', async () => {
    const adminActor = {
      userId: 'admin-1',
      role: 'ADMIN' as const,
      isSuperAdmin: false,
    };
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    // The target reads as CASHIER until the users lock is taken, and as a
    // concurrently promoted ADMIN afterwards; the actor is a plain ADMIN.
    let locked = false;
    planLimitServiceMock.lockWithinTx.mockImplementation(async () => {
      locked = true;
    });
    prismaMock.organizationUser.findFirst.mockImplementation(
      async ({ where }: { where: { userId: string } }) =>
        where.userId === 'admin-1'
          ? {
              id: 'ou-admin',
              userId: 'admin-1',
              organizationId: 'org-1',
              role: 'ADMIN',
              isPrimaryOwner: false,
            }
          : {
              id: 'ou-1',
              userId: 'user-2',
              organizationId: 'org-1',
              role: locked ? 'ADMIN' : 'CASHIER',
              isPrimaryOwner: false,
            },
    );
    prismaMock.organizationUser.count.mockResolvedValue(2);

    await expect(
      service.remove('admin-1', 'user-2', 'org-1', adminActor),
    ).rejects.toThrow(
      'Only the primary owner of the organization or a SUPER_ADMIN can remove an ADMIN',
    );

    expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it('allows removing an admin when there are other admins', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'user-2',
      email: 'user2@example.com',
      name: 'User Two',
      active: true,
    });
    prismaMock.organizationUser.findFirst.mockResolvedValue({
      id: 'ou-1',
      userId: 'user-2',
      organizationId: 'org-1',
      role: 'ADMIN',
      isPrimaryOwner: false,
    });
    // Admin-count query sees other admins; membership count shows this is
    // the user's only membership, so the global account is removed too.
    prismaMock.organizationUser.count.mockImplementation(async ({ where }) =>
      'role' in where ? 2 : 0,
    );
    prismaMock.organizationUser.delete.mockResolvedValue({ id: 'ou-1' });
    prismaMock.user.delete.mockResolvedValue({ id: 'user-2' });

    const result = await service.remove(
      'admin-1',
      'user-2',
      'org-1',
      superAdminActor,
    );

    expect(result).toEqual({ message: 'User deleted successfully' });
    // S14: the ADMIN removal re-checks under the organization users lock.
    expect(planLimitServiceMock.lockWithinTx).toHaveBeenCalledWith(
      expect.anything(),
      'users',
      'org-1',
    );
    expect(prismaMock.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-2' },
    });
  });

  describe('role assignment at creation (S8 b)', () => {
    const createDto = {
      email: 'new@example.com',
      password: 'S3cure-Passphrase-42',
      name: 'New User',
    };
    const createdUser = {
      id: 'user-new',
      email: 'new@example.com',
      name: 'New User',
      active: true,
      createdAt: new Date('2026-03-24T00:00:00.000Z'),
      updatedAt: new Date('2026-03-24T00:00:00.000Z'),
    };

    it('refuses an ADMIN who is not the primary owner creating an ADMIN', async () => {
      prismaMock.organizationUser.findFirst.mockResolvedValue({
        isPrimaryOwner: false,
      });

      await expect(
        service.create({ ...createDto, role: OrgRole.ADMIN }, 'org-1', {
          userId: 'admin-1',
          role: OrgRole.ADMIN,
          isSuperAdmin: false,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prismaMock.organizationUser.findFirst).toHaveBeenCalledWith({
        where: { userId: 'admin-1', organizationId: 'org-1' },
        select: { isPrimaryOwner: true },
      });
      // Refused before any account work: no email check, no insert.
      expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    });

    it('lets the organization primary owner create an ADMIN', async () => {
      prismaMock.organizationUser.findFirst.mockResolvedValue({
        isPrimaryOwner: true,
      });
      prismaMock.user.findFirst.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(createdUser);

      await service.create({ ...createDto, role: OrgRole.ADMIN }, 'org-1', {
        userId: 'owner-1',
        role: OrgRole.ADMIN,
        isSuperAdmin: false,
      });

      expect(prismaMock.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationUsers: {
              create: { organizationId: 'org-1', role: OrgRole.ADMIN },
            },
          }),
        }),
      );
    });

    it('still lets a non-primary ADMIN create a CASHIER', async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(createdUser);

      await service.create({ ...createDto, role: OrgRole.CASHIER }, 'org-1', {
        userId: 'admin-1',
        role: OrgRole.ADMIN,
        isSuperAdmin: false,
      });

      expect(prismaMock.organizationUser.findFirst).not.toHaveBeenCalled();
      expect(prismaMock.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationUsers: {
              create: { organizationId: 'org-1', role: OrgRole.CASHIER },
            },
          }),
        }),
      );
    });
  });

  describe('primary owner password protection (S8 c)', () => {
    const membership = (
      userId: string,
      isPrimaryOwner: boolean,
      role: string = 'ADMIN',
    ) => ({
      id: `ou-${userId}`,
      userId,
      organizationId: 'org-1',
      role,
      isPrimaryOwner,
    });

    function mockTargetAndActor(
      targetUserId: string,
      targetIsPrimaryOwner: boolean,
      actorIsPrimaryOwner: boolean,
      targetRole: string = 'ADMIN',
    ) {
      prismaMock.user.findUnique.mockResolvedValue({
        id: targetUserId,
        email: 'target@example.com',
        name: 'Target User',
        active: true,
      });
      prismaMock.organizationUser.count.mockResolvedValue(1);
      prismaMock.user.update.mockResolvedValue({ id: targetUserId });
      prismaMock.organizationUser.findFirst.mockImplementation(
        (args: unknown) => {
          const { where } = args as { where: { userId: string } };
          return Promise.resolve(
            where.userId === 'admin-1'
              ? membership('admin-1', actorIsPrimaryOwner)
              : membership(targetUserId, targetIsPrimaryOwner, targetRole),
          );
        },
      );
    }

    it('refuses an ADMIN resetting the password of the primary owner', async () => {
      mockTargetAndActor('owner-1', true, false);

      await expect(
        service.resetPassword(
          'admin-1',
          'owner-1',
          { newPassword: 'NuevaClaveSegura123' },
          'org-1',
          { userId: 'admin-1', role: OrgRole.ADMIN, isSuperAdmin: false },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prismaMock.user.update).not.toHaveBeenCalled();
      expect(authServiceMock.revokeUserTokens).not.toHaveBeenCalled();
    });

    it('lets the primary owner reset the primary owner password', async () => {
      mockTargetAndActor('owner-1', true, true);

      const result = await service.resetPassword(
        'owner-1',
        'owner-1',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        { userId: 'owner-1', role: OrgRole.ADMIN, isSuperAdmin: false },
      );

      expect(result).toEqual({
        message: 'Contraseña restablecida exitosamente',
      });
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 'owner-1' },
        data: { password: expect.any(String) },
      });
    });

    it('refuses an ordinary ADMIN resetting another ADMIN password', async () => {
      // An admin account is the top organization role: taking one over is the
      // same escalation as minting one, so only the primary owner (or a
      // SUPER_ADMIN) may reset it, including the primary owner's account.
      // that the migration turned into unflagged ADMINs.
      mockTargetAndActor('admin-2', false, false);

      await expect(
        service.resetPassword(
          'admin-1',
          'admin-2',
          { newPassword: 'NuevaClaveSegura123' },
          'org-1',
          { userId: 'admin-1', role: OrgRole.ADMIN, isSuperAdmin: false },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('lets the primary owner reset another ADMIN password', async () => {
      mockTargetAndActor('admin-2', false, true);

      await service.resetPassword(
        'admin-1',
        'admin-2',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        { userId: 'admin-1', role: OrgRole.ADMIN, isSuperAdmin: false },
      );

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 'admin-2' },
        data: { password: expect.any(String) },
      });
    });

    it('still lets an ordinary ADMIN reset their own password', async () => {
      mockTargetAndActor('admin-1', false, false);

      await service.resetPassword(
        'admin-1',
        'admin-1',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        { userId: 'admin-1', role: OrgRole.ADMIN, isSuperAdmin: false },
      );

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 'admin-1' },
        data: { password: expect.any(String) },
      });
    });

    it('still lets an ordinary ADMIN reset a cashier password', async () => {
      mockTargetAndActor('cashier-2', false, false, 'CASHIER');

      await service.resetPassword(
        'admin-1',
        'cashier-2',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        { userId: 'admin-1', role: OrgRole.ADMIN, isSuperAdmin: false },
      );

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 'cashier-2' },
        data: { password: expect.any(String) },
      });
    });

    it('still lets a SUPER_ADMIN reset the primary owner password', async () => {
      mockTargetAndActor('owner-1', true, false);

      await service.resetPassword(
        'super-1',
        'owner-1',
        { newPassword: 'NuevaClaveSegura123' },
        'org-1',
        { userId: 'super-1', role: 'SUPER_ADMIN', isSuperAdmin: true },
      );

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 'owner-1' },
        data: { password: expect.any(String) },
      });
    });

    describe('editing and deactivating admin-rank accounts', () => {
      const ordinaryAdmin = {
        userId: 'admin-1',
        role: OrgRole.ADMIN,
        isSuperAdmin: false,
      };

      it.each([
        ['the primary owner', 'owner-1', true],
        ['another ADMIN', 'admin-2', false],
      ] as const)(
        'refuses an ordinary ADMIN editing %s',
        async (_label, target, targetIsPrimaryOwner) => {
          mockTargetAndActor(target, targetIsPrimaryOwner, false);

          await expect(
            service.update(
              'admin-1',
              target,
              { name: 'Renamed' },
              'org-1',
              ordinaryAdmin,
            ),
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(prismaMock.user.update).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['the primary owner', 'owner-1', true],
        ['another ADMIN', 'admin-2', false],
      ] as const)(
        'refuses an ordinary ADMIN deactivating %s',
        async (_label, target, targetIsPrimaryOwner) => {
          mockTargetAndActor(target, targetIsPrimaryOwner, false);

          await expect(
            service.toggleActive('admin-1', target, 'org-1', ordinaryAdmin),
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(prismaMock.user.update).not.toHaveBeenCalled();
        },
      );

      it('lets the primary owner edit and deactivate another ADMIN', async () => {
        mockTargetAndActor('admin-2', false, true);

        await service.update(
          'admin-1',
          'admin-2',
          { name: 'Renamed' },
          'org-1',
          ordinaryAdmin,
        );
        await service.toggleActive(
          'admin-1',
          'admin-2',
          'org-1',
          ordinaryAdmin,
        );

        expect(prismaMock.user.update).toHaveBeenCalledTimes(2);
      });

      it('lets a SUPER_ADMIN deactivate the primary owner', async () => {
        mockTargetAndActor('owner-1', true, false);

        await service.toggleActive('super-1', 'owner-1', 'org-1', {
          userId: 'super-1',
          role: 'SUPER_ADMIN',
          isSuperAdmin: true,
        });

        expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
        expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
          'users',
          'org-1',
        );
      });

      it('refuses an ordinary ADMIN removing another ADMIN from the organization', async () => {
        mockTargetAndActor('admin-2', false, false);
        prismaMock.organizationUser.count.mockResolvedValue(2);

        await expect(
          service.remove('admin-1', 'admin-2', 'org-1', ordinaryAdmin),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
        expect(prismaMock.user.delete).not.toHaveBeenCalled();
      });

      it('keeps refusing the primary owner removal with its own message', async () => {
        mockTargetAndActor('owner-1', true, false);

        await expect(
          service.remove('admin-1', 'owner-1', 'org-1', ordinaryAdmin),
        ).rejects.toThrow(
          'Cannot remove the primary owner. Transfer ownership first.',
        );
        expect(prismaMock.organizationUser.delete).not.toHaveBeenCalled();
      });

      it('lets the primary owner remove another ADMIN', async () => {
        mockTargetAndActor('admin-2', false, true);
        prismaMock.organizationUser.count.mockImplementation(
          async ({ where }: { where: { role?: string } }) =>
            where.role === 'ADMIN' ? 2 : 1,
        );
        prismaMock.organizationUser.delete.mockResolvedValue({
          id: 'ou-admin-2',
        });

        await service.remove('admin-1', 'admin-2', 'org-1', ordinaryAdmin);

        expect(prismaMock.organizationUser.delete).toHaveBeenCalledWith({
          where: { id: 'ou-admin-2' },
        });
      });

      it('still lets an ordinary ADMIN remove a cashier', async () => {
        mockTargetAndActor('cashier-2', false, false, 'CASHIER');
        prismaMock.organizationUser.delete.mockResolvedValue({
          id: 'ou-cashier-2',
        });

        await service.remove('admin-1', 'cashier-2', 'org-1', ordinaryAdmin);

        expect(prismaMock.organizationUser.delete).toHaveBeenCalledWith({
          where: { id: 'ou-cashier-2' },
        });
        expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
          'users',
          'org-1',
        );
      });

      it('still lets an ordinary ADMIN edit their own name', async () => {
        mockTargetAndActor('admin-1', false, false);

        await service.update(
          'admin-1',
          'admin-1',
          { name: 'Me' },
          'org-1',
          ordinaryAdmin,
        );

        expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
      });

      it('still lets an ordinary ADMIN edit and deactivate a cashier', async () => {
        mockTargetAndActor('cashier-2', false, false, 'CASHIER');

        await service.update(
          'admin-1',
          'cashier-2',
          { name: 'Caja' },
          'org-1',
          ordinaryAdmin,
        );
        await service.toggleActive(
          'admin-1',
          'cashier-2',
          'org-1',
          ordinaryAdmin,
        );

        expect(prismaMock.user.update).toHaveBeenCalledTimes(2);
      });
    });
  });
});
