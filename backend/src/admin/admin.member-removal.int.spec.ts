import { BadRequestException } from '@nestjs/common';
import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { AdminService } from './admin.service';

jest.setTimeout(60_000);

/**
 * S15 (SuperAdmin member removal): `AdminService.removeOrganizationMember`
 * carries the same last-ADMIN invariant as the organization-side removal —
 * removing the last ADMIN through the SuperAdmin panel is rejected and
 * changes nothing, serialized under the organization users lock.
 */
describe('AdminService.removeOrganizationMember (integration)', () => {
  let prisma: PrismaClient;
  let adminService: AdminService;

  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

  async function createOrgWithAdmins(suffix: string, adminCount: number) {
    const org = await prisma.organization.create({
      data: {
        name: `member-removal ${suffix}`,
        slug: `member-removal-${stamp}-${suffix}`,
        plan: PlanType.PRO,
        active: true,
      },
    });
    orgIds.push(org.id);

    const ids: string[] = [];
    for (let index = 0; index < adminCount; index += 1) {
      const user = await prisma.user.create({
        data: {
          name: `Member removal ${suffix} ${index}`,
          email: `member-removal-${stamp}-${suffix}-${index}@example.test`,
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
    return { organizationId: org.id, adminIds: ids };
  }

  const membershipCount = (organizationId: string) =>
    prisma.organizationUser.count({ where: { organizationId } });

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

  it('rejects removing the last ADMIN with the exact message and leaves the membership intact', async () => {
    const { organizationId, adminIds } = await createOrgWithAdmins('last', 1);

    await expect(
      adminService.removeOrganizationMember(organizationId, adminIds[0]),
    ).rejects.toThrow('Cannot remove the last admin of an organization');
    await expect(
      adminService.removeOrganizationMember(organizationId, adminIds[0]),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(membershipCount(organizationId)).resolves.toBe(1);
  });

  it('allows removing an ADMIN when another ADMIN remains', async () => {
    const { organizationId, adminIds } = await createOrgWithAdmins('other', 2);

    await expect(
      adminService.removeOrganizationMember(organizationId, adminIds[0]),
    ).resolves.toEqual({ success: true });

    await expect(membershipCount(organizationId)).resolves.toBe(1);
    await expect(
      prisma.organizationUser.findFirst({
        where: { organizationId, userId: adminIds[1] },
      }),
    ).resolves.not.toBeNull();
  });

  it('lets exactly one of two concurrent removals of the last two ADMINs through', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { organizationId, adminIds } = await createOrgWithAdmins(
        `race-${round}`,
        2,
      );

      const outcomes = await Promise.allSettled([
        adminService.removeOrganizationMember(organizationId, adminIds[0]),
        adminService.removeOrganizationMember(organizationId, adminIds[1]),
      ]);

      expect(
        outcomes.filter((outcome) => outcome.status === 'fulfilled'),
      ).toHaveLength(1);
      const rejected = outcomes.filter(
        (outcome) => outcome.status === 'rejected',
      );
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(BadRequestException);
      expect((rejected[0].reason as Error).message).toContain(
        'Cannot remove the last admin of an organization',
      );
      await expect(membershipCount(organizationId)).resolves.toBe(1);
    }
  });
});
