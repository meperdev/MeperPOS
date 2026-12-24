import { BadRequestException } from '@nestjs/common';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { UsersService } from '../users/users.service';
import { AdminService } from './admin.service';

jest.setTimeout(60_000);

/**
 * S14 (last ADMIN): concurrent demotions/removals of the last two ADMINs
 * must never both pass the last-admin guard. The guard allows demoting or
 * removing an ADMIN while the ADMIN count is above 1, so an org with
 * exactly two ADMINs — neither of them the primary owner, who is protected
 * by a separate check — makes each operation legal on its own while both
 * together would leave the org without an ADMIN. The concurrent attempt
 * is looped over fresh orgs so a count-then-write race cannot hide behind
 * one lucky ordering.
 */
describe('Last ADMIN race (integration)', () => {
  let prisma: PrismaClient;
  let adminService: AdminService;
  let usersService: UsersService;

  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const superAdminActor = {
    userId: 'super-admin-race',
    role: 'SUPER_ADMIN' as const,
    isSuperAdmin: true,
  };

  async function createOrgWithTwoAdmins(suffix: string) {
    const org = await prisma.organization.create({
      data: {
        name: `last-admin-race ${suffix}`,
        slug: `last-admin-race-${stamp}-${suffix}`,
        plan: PlanType.PRO,
        active: true,
      },
    });
    orgIds.push(org.id);

    const ids: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const user = await prisma.user.create({
        data: {
          name: `Last admin race ${suffix} ${index}`,
          email: `last-admin-race-${stamp}-${suffix}-${index}@example.test`,
          password: 'not-a-login-credential',
        },
      });
      userIds.push(user.id);
      ids.push(user.id);
      await prisma.organizationUser.create({
        data: {
          userId: user.id,
          organizationId: org.id,
          role: OrgRole.ADMIN,
          isPrimaryOwner: false,
        },
      });
    }
    return { organizationId: org.id, firstId: ids[0], secondId: ids[1] };
  }

  const adminCount = (organizationId: string) =>
    prisma.organizationUser.count({
      where: { organizationId, role: OrgRole.ADMIN },
    });

  function expectExactlyOneLastAdminRejection(
    outcomes: PromiseSettledResult<unknown>[],
    message: string,
  ) {
    const fulfilled = outcomes.filter(
      (outcome) => outcome.status === 'fulfilled',
    );
    const rejected = outcomes.filter(
      (outcome) => outcome.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = rejected[0].reason;
    expect(reason).toBeInstanceOf(BadRequestException);
    expect((reason as Error).message).toContain(message);
  }

  beforeAll(async () => {
    prisma = new PrismaClient();
    const planLimits = new PlanLimitService(prisma as never);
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
    usersService = new UsersService(
      prisma as never,
      planLimits as never,
      {
        revokeUserTokens: jest.fn().mockResolvedValue({ id: 'stub' }),
      } as never,
    );
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({
        where: { id: { in: orgIds } },
      });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  it('lets exactly one of two concurrent demotions of the last two ADMINs through', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { organizationId, firstId, secondId } =
        await createOrgWithTwoAdmins(`demote-${round}`);
      await expect(adminCount(organizationId)).resolves.toBe(2);

      const outcomes = await Promise.allSettled([
        adminService.updateMemberRole(organizationId, firstId, OrgRole.CASHIER),
        adminService.updateMemberRole(
          organizationId,
          secondId,
          OrgRole.CASHIER,
        ),
      ]);

      expectExactlyOneLastAdminRejection(
        outcomes,
        'Cannot demote the last admin of an organization',
      );
      await expect(adminCount(organizationId)).resolves.toBeGreaterThanOrEqual(
        1,
      );
    }
  });

  it('deletes the global user when concurrent removals from two organizations remove its last memberships (S15)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const orgA = await prisma.organization.create({
        data: {
          name: `orphan-race-a ${round}`,
          slug: `orphan-race-a-${stamp}-${round}`,
          plan: PlanType.PRO,
          active: true,
        },
      });
      const orgB = await prisma.organization.create({
        data: {
          name: `orphan-race-b ${round}`,
          slug: `orphan-race-b-${stamp}-${round}`,
          plan: PlanType.PRO,
          active: true,
        },
      });
      orgIds.push(orgA.id, orgB.id);

      const sharedUser = await prisma.user.create({
        data: {
          name: `Orphan race ${round}`,
          email: `orphan-race-${stamp}-${round}@example.test`,
          password: 'not-a-login-credential',
        },
      });
      userIds.push(sharedUser.id);
      await prisma.organizationUser.createMany({
        data: [
          {
            userId: sharedUser.id,
            organizationId: orgA.id,
            role: OrgRole.CASHIER,
            isPrimaryOwner: false,
          },
          {
            userId: sharedUser.id,
            organizationId: orgB.id,
            role: OrgRole.CASHIER,
            isPrimaryOwner: false,
          },
        ],
      });

      const outcomes = await Promise.allSettled([
        usersService.remove(
          superAdminActor.userId,
          sharedUser.id,
          orgA.id,
          superAdminActor,
        ),
        usersService.remove(
          superAdminActor.userId,
          sharedUser.id,
          orgB.id,
          superAdminActor,
        ),
      ]);

      // At least one removal succeeds; the other may lose the race at its
      // pre-transaction read once the global account is gone, but no other
      // rejection is acceptable.
      expect(
        outcomes.filter((outcome) => outcome.status === 'fulfilled'),
      ).not.toHaveLength(0);
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') {
          expect((outcome.reason as Error).message).toContain('User not found');
        }
      }
      await expect(
        prisma.organizationUser.count({
          where: { userId: sharedUser.id },
        }),
      ).resolves.toBe(0);
      await expect(
        prisma.user.findUnique({ where: { id: sharedUser.id } }),
      ).resolves.toBeNull();
    }
  });

  it('lets exactly one of two concurrent removals of the last two ADMINs through', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { organizationId, firstId, secondId } =
        await createOrgWithTwoAdmins(`remove-${round}`);
      await expect(adminCount(organizationId)).resolves.toBe(2);

      const outcomes = await Promise.allSettled([
        usersService.remove(
          superAdminActor.userId,
          firstId,
          organizationId,
          superAdminActor,
        ),
        usersService.remove(
          superAdminActor.userId,
          secondId,
          organizationId,
          superAdminActor,
        ),
      ]);

      expectExactlyOneLastAdminRejection(
        outcomes,
        'Cannot remove the last admin of an organization',
      );
      await expect(adminCount(organizationId)).resolves.toBeGreaterThanOrEqual(
        1,
      );
    }
  });
});
