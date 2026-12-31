import {
  BillingStatus,
  OrgStatus,
  PaymentMethod,
  PaymentRecordStatus,
  PlanType,
  PrismaClient,
} from '@prisma/client';
import { BillingScheduler } from './billing.scheduler';
import { PaymentRecordsService } from './payment-records.service';
import { PAST_DUE_GRACE_DAYS } from '../common/constants/trial.constants';
import type { CreatePaymentRecordDto } from './dto/create-payment-record.dto';

jest.setTimeout(30_000);

const DAY_MS = 24 * 60 * 60 * 1000;
// A fixed clock makes the grace boundary exact: exactly 7 days old is not
// yet "older than 7 days"; 7 days + 1 ms is. The date sits before the
// paid-until fixtures other suites leave in the shared test database, so
// this suite's global sweep cannot flip their organizations mid-assert.
const NOW = new Date('2026-01-05T05:00:00.000Z');
const daysAgo = (days: number, extraMs = 0) =>
  new Date(NOW.getTime() - days * DAY_MS - extraMs);

/**
 * S2 against the real test database (meperpos_test via global setup).
 * Each case owns an organization with a unique slug, so the untouched
 * snapshots are checked against exactly what that case set up. All cases
 * run the job at the same fixed `NOW`, so orgs left behind by earlier
 * cases never cross a threshold in a later run.
 */
describe('Subscription lifecycle (BillingScheduler) — Integration', () => {
  let prisma: PrismaClient;
  let scheduler: BillingScheduler;
  let payments: PaymentRecordsService;
  const stamp = `${Date.now()}`;
  const createdOrgIds: string[] = [];
  let orgCounter = 0;

  const authMock = {
    revokeOrganizationTokens: jest.fn().mockResolvedValue(undefined),
  };

  function expectNoRevocationFor(organizationId: string): void {
    const calls = authMock.revokeOrganizationTokens.mock.calls;
    expect(calls.some(([id]) => id === organizationId)).toBe(false);
  }

  async function createOrg(overrides: Record<string, unknown> = {}) {
    orgCounter += 1;
    const org = await prisma.organization.create({
      data: {
        name: `subscription-lifecycle-int ${orgCounter}`,
        slug: `subscription-lifecycle-int-${stamp}-${orgCounter}`,
        plan: PlanType.BASIC,
        active: true,
        status: OrgStatus.TRIAL,
        billingStatus: BillingStatus.PENDING,
        trialEndsAt: null,
        pastDueAt: null,
        paidUntil: null,
        ...overrides,
      },
    });
    createdOrgIds.push(org.id);
    return org;
  }

  async function snapshot(organizationId: string) {
    return prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: {
        status: true,
        billingStatus: true,
        pastDueAt: true,
        trialEndsAt: true,
        paidUntil: true,
      },
    });
  }

  async function expectUntouched(organizationId: string) {
    const before = await snapshot(organizationId);
    await scheduler.handleBillingTransitions(NOW);
    expect(await snapshot(organizationId)).toEqual(before);
    expectNoRevocationFor(organizationId);
  }

  const paidDtoFor = (organizationId: string) =>
    ({
      organizationId,
      amount: 150000,
      method: PaymentMethod.CASH,
      status: PaymentRecordStatus.PAID,
      periodStart: '2025-12-01',
      periodEnd: '2026-02-01',
      idempotencyKey: `paid-${stamp}`,
    }) as CreatePaymentRecordDto;

  beforeAll(() => {
    prisma = new PrismaClient();
    scheduler = new BillingScheduler(prisma as never, authMock as never);
    payments = new PaymentRecordsService(prisma as never);
  });

  beforeEach(() => {
    authMock.revokeOrganizationTokens.mockClear();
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

  it('grace constant is 7 days', () => {
    expect(PAST_DUE_GRACE_DAYS).toBe(7);
  });

  it('TRIAL with trialEndsAt in the past -> PAST_DUE, pastDueAt=now, OVERDUE', async () => {
    const org = await createOrg({
      status: OrgStatus.TRIAL,
      trialEndsAt: daysAgo(1),
    });

    await scheduler.handleBillingTransitions(NOW);

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: NOW,
      trialEndsAt: daysAgo(1),
      paidUntil: null,
    });
    expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
  });

  it('TRIAL without trialEndsAt is untouched (legacy)', async () => {
    const org = await createOrg({
      status: OrgStatus.TRIAL,
      trialEndsAt: null,
    });
    await expectUntouched(org.id);
  });

  it('TRIAL whose trialEndsAt has not passed is untouched', async () => {
    const org = await createOrg({
      status: OrgStatus.TRIAL,
      trialEndsAt: new Date(NOW.getTime() + DAY_MS),
    });
    await expectUntouched(org.id);
  });

  it('ACTIVE with paidUntil in the past -> PAST_DUE, pastDueAt=now, OVERDUE', async () => {
    const org = await createOrg({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      paidUntil: daysAgo(0, 1),
    });

    await scheduler.handleBillingTransitions(NOW);

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: NOW,
      trialEndsAt: null,
      paidUntil: daysAgo(0, 1),
    });
    expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
  });

  it('ACTIVE without paidUntil is untouched (legacy)', async () => {
    const org = await createOrg({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      paidUntil: null,
    });
    await expectUntouched(org.id);
  });

  it('ACTIVE whose paidUntil is still in the future is untouched', async () => {
    const org = await createOrg({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      paidUntil: new Date(NOW.getTime() + DAY_MS),
    });
    await expectUntouched(org.id);
  });

  it('PAST_DUE without pastDueAt gets pastDueAt=now and is never suspended in the same run', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: null,
    });

    await scheduler.handleBillingTransitions(NOW);

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: NOW,
      trialEndsAt: null,
      paidUntil: null,
    });
    expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
  });

  it('PAST_DUE exactly 7 days old is not yet suspended', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(PAST_DUE_GRACE_DAYS),
    });
    await expectUntouched(org.id);
  });

  it('PAST_DUE 7 days + 1 ms old -> SUSPENDED and sessions revoked once', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(PAST_DUE_GRACE_DAYS, 1),
    });

    await scheduler.handleBillingTransitions(NOW);

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.SUSPENDED,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(PAST_DUE_GRACE_DAYS, 1),
      trialEndsAt: null,
      paidUntil: null,
    });
    expect(authMock.revokeOrganizationTokens).toHaveBeenCalledTimes(1);
    expect(authMock.revokeOrganizationTokens).toHaveBeenCalledWith(
      org.id,
      expect.anything(),
    );
  });

  it('a failed session revocation keeps the org PAST_DUE so the next run suspends and revokes it', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(PAST_DUE_GRACE_DAYS, 1),
    });
    authMock.revokeOrganizationTokens.mockRejectedValueOnce(
      new Error('revocation unavailable'),
    );

    await scheduler.handleBillingTransitions(NOW);

    expect((await snapshot(org.id)).status).toBe(OrgStatus.PAST_DUE);

    await scheduler.handleBillingTransitions(NOW);

    expect((await snapshot(org.id)).status).toBe(OrgStatus.SUSPENDED);
    expect(authMock.revokeOrganizationTokens).toHaveBeenCalledTimes(2);
    expect(authMock.revokeOrganizationTokens).toHaveBeenLastCalledWith(
      org.id,
      expect.anything(),
    );
  });

  it('PAST_DUE inside the grace window is untouched', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(3),
    });
    await expectUntouched(org.id);
  });

  it('SUSPENDED is untouched and never re-revoked', async () => {
    const org = await createOrg({
      status: OrgStatus.SUSPENDED,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(30),
    });
    await expectUntouched(org.id);
  });

  it('a just-paid TRIAL org (ACTIVE, paidUntil in the future) is not moved to PAST_DUE', async () => {
    const org = await createOrg({
      status: OrgStatus.TRIAL,
      trialEndsAt: daysAgo(1),
    });
    // Payment registration locks the org row and reactivates it; the
    // scheduler runs afterwards and must leave the paid org alone.
    await payments.create(paidDtoFor(org.id));

    await scheduler.handleBillingTransitions(NOW);

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      pastDueAt: null,
      trialEndsAt: daysAgo(1),
      paidUntil: new Date('2026-02-01T00:00:00.000Z'),
    });
    expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
  });

  it('a PAST_DUE org paid between candidate selection and the conditional update is neither suspended nor revoked', async () => {
    const org = await createOrg({
      status: OrgStatus.PAST_DUE,
      billingStatus: BillingStatus.OVERDUE,
      pastDueAt: daysAgo(30),
    });

    // Interleave a real payment registration after the scheduler reads its
    // suspension candidates but before its conditional per-org update:
    // the payment flips the org to ACTIVE, so the WHERE precondition
    // (status + pastDueAt) must refuse the stale transition.
    const delegate = prisma.organization as unknown as {
      findMany: (args: unknown) => Promise<Array<{ id: string }>>;
    };
    const originalFindMany = delegate.findMany;
    delegate.findMany = async (args: unknown) => {
      const candidates = await originalFindMany(args);
      if (candidates.some((candidate) => candidate.id === org.id)) {
        await payments.create(paidDtoFor(org.id));
      }
      return candidates;
    };

    try {
      await scheduler.handleBillingTransitions(NOW);
    } finally {
      delegate.findMany = originalFindMany;
    }

    expect(await snapshot(org.id)).toEqual({
      status: OrgStatus.ACTIVE,
      billingStatus: BillingStatus.PAID,
      pastDueAt: null,
      trialEndsAt: null,
      paidUntil: new Date('2026-02-01T00:00:00.000Z'),
    });
    expectNoRevocationFor(org.id);
  });
});
