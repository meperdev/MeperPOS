import { OrgRole, PlanType, PrismaClient } from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { AdminService } from './admin.service';

jest.setTimeout(60_000);

/**
 * S16 B8 (verifier, L23): two organizations adding the same brand-new email
 * concurrently. The per-organization 'users' advisory lock only serializes
 * additions within one organization, so cross-org calls can both re-read
 * "no such user" and race `tx.user.create`: the loser surfaces the email
 * unique violation (P2002, a 500) instead of joining the account the winner
 * just created. Both organizations must end up with the membership, there
 * must be exactly one account, and neither call may fail.
 */
describe('AdminService.addOrganizationMember cross-org race (integration)', () => {
  let prisma: PrismaClient;
  let adminService: AdminService;

  const orgIds: string[] = [];
  const userIds: string[] = [];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

  async function createOrg(suffix: string) {
    const org = await prisma.organization.create({
      data: {
        name: `add-member-cross-org ${suffix}`,
        slug: `add-member-cross-org-${stamp}-${suffix}`,
        plan: PlanType.PRO,
        active: true,
      },
    });
    orgIds.push(org.id);
    return org.id;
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

  it('lets both organizations add the same brand-new email concurrently, with one account (6 rounds)', async () => {
    for (let round = 0; round < 6; round += 1) {
      const organizationIdA = await createOrg(`a-${round}`);
      const organizationIdB = await createOrg(`b-${round}`);
      const email = `add-member-cross-org-${stamp}-${round}@example.test`;

      const outcomes = await Promise.allSettled([
        adminService.addOrganizationMember(organizationIdA, {
          email,
          name: 'Cross Org',
          role: OrgRole.CASHIER,
        }),
        adminService.addOrganizationMember(organizationIdB, {
          email,
          name: 'Cross Org',
          role: OrgRole.CASHIER,
        }),
      ]);

      // Neither call may surface the loser's unique violation (P2002/500):
      // surface the rejection reason directly so a RED run names it.
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') {
          throw outcome.reason instanceof Error
            ? outcome.reason
            : new Error(String(outcome.reason));
        }
      }
      expect(outcomes.map((outcome) => outcome.status)).toEqual([
        'fulfilled',
        'fulfilled',
      ]);

      const results = outcomes.map(
        (
          outcome,
        ): {
          user: { id: string; email: string };
          tempPassword?: string;
        } =>
          (
            outcome as PromiseFulfilledResult<{
              user: { id: string; email: string };
              tempPassword?: string;
            }>
          ).value,
      );
      // One account, shared by both memberships.
      expect(new Set(results.map((result) => result.user.id)).size).toBe(1);
      // Only the call that created the account hands out a temp password;
      // the call that re-read it after the lock-set gets none.
      expect(results.filter((result) => result.tempPassword).length).toBe(1);

      await expect(prisma.user.count({ where: { email } })).resolves.toBe(1);

      const user = await prisma.user.findUnique({ where: { email } });
      expect(user).not.toBeNull();
      userIds.push(user!.id);
      await expect(
        prisma.organizationUser.count({ where: { userId: user!.id } }),
      ).resolves.toBe(2);
    }
  });
});
