import { Logger } from '@nestjs/common';
import { BillingScheduler } from './billing.scheduler';
import { BillingStatus, OrgStatus } from '@prisma/client';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { TIMEZONE } from '../common/constants/locale.constants';
import { PAST_DUE_GRACE_DAYS } from '../common/constants/trial.constants';

const DAY_MS = 24 * 60 * 60 * 1000;
// A fixed clock makes the 7-day boundary exact: a pastDueAt precisely
// grace-days before `now` is not yet "older than 7 days".
const NOW = new Date('2026-01-05T05:00:00.000Z');
const GRACE_CUTOFF = new Date(NOW.getTime() - PAST_DUE_GRACE_DAYS * DAY_MS);

describe('BillingScheduler', () => {
  let scheduler: BillingScheduler;

  const prismaMock = {
    organization: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const authMock = {
    revokeOrganizationTokens: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.organization.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.organization.findMany.mockResolvedValue([]);
    authMock.revokeOrganizationTokens.mockResolvedValue(undefined);
    prismaMock.$transaction.mockImplementation(
      (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock),
    );
    scheduler = new BillingScheduler(prismaMock as never, authMock as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(scheduler).toBeDefined();
  });

  it('is wired for midnight in America/Bogota, not 19:00 local', () => {
    const options = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      BillingScheduler.prototype.handleBillingTransitions,
    ) as { cronTime: string; timeZone: string };

    expect(options).toEqual({ cronTime: '0 0 * * *', timeZone: TIMEZONE });
    expect(TIMEZONE).toBe('America/Bogota');
  });

  it('the PAST_DUE grace is 7 days (S2)', () => {
    expect(PAST_DUE_GRACE_DAYS).toBe(7);
  });

  describe('handleBillingTransitions', () => {
    it('moves an expired TRIAL to PAST_DUE with pastDueAt=now and OVERDUE, conditionally', async () => {
      prismaMock.organization.updateMany.mockImplementation(
        (args: { data?: { status?: OrgStatus } }) =>
          Promise.resolve(
            args?.data?.status === OrgStatus.PAST_DUE
              ? { count: 1 }
              : { count: 0 },
          ),
      );

      await scheduler.handleBillingTransitions(NOW);

      // The precondition lives in the WHERE (status + date), so an org a
      // payment just reactivated (now ACTIVE) can never match. A null
      // trialEndsAt never satisfies `lt`, so legacy trials stay untouched.
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: {
          status: OrgStatus.TRIAL,
          trialEndsAt: { lt: NOW },
        },
        data: {
          status: OrgStatus.PAST_DUE,
          pastDueAt: NOW,
          billingStatus: BillingStatus.OVERDUE,
        },
      });
      expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
    });

    it('moves an ACTIVE org whose paidUntil has passed to PAST_DUE, conditionally', async () => {
      await scheduler.handleBillingTransitions(NOW);

      // An ACTIVE org without paidUntil never satisfies `lt`.
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: {
          status: OrgStatus.ACTIVE,
          paidUntil: { lt: NOW },
        },
        data: {
          status: OrgStatus.PAST_DUE,
          pastDueAt: NOW,
          billingStatus: BillingStatus.OVERDUE,
        },
      });
      expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
    });

    it('stamps pastDueAt=now on a PAST_DUE org that has none, without suspending it', async () => {
      await scheduler.handleBillingTransitions(NOW);

      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.PAST_DUE, pastDueAt: null },
        data: { pastDueAt: NOW },
      });
      // The suspension sweep only reads rows strictly older than the grace.
      expect(prismaMock.organization.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: OrgStatus.PAST_DUE,
            pastDueAt: { lt: GRACE_CUTOFF },
          },
        }),
      );
      expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
    });

    it('suspends a PAST_DUE org older than the grace and revokes its sessions', async () => {
      prismaMock.organization.findMany.mockResolvedValue([
        { id: 'org-pastdue-1' },
      ]);
      prismaMock.organization.updateMany.mockImplementation(
        (args: { data?: { status?: OrgStatus } }) =>
          Promise.resolve(
            args?.data?.status === OrgStatus.SUSPENDED
              ? { count: 1 }
              : { count: 0 },
          ),
      );

      await scheduler.handleBillingTransitions(NOW);

      // Per-id conditional update: a payment registered after the candidate
      // list was read flips the org to ACTIVE, so this matches 0 rows.
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'org-pastdue-1',
          status: OrgStatus.PAST_DUE,
          pastDueAt: { lt: GRACE_CUTOFF },
        },
        data: { status: OrgStatus.SUSPENDED },
      });
      expect(authMock.revokeOrganizationTokens).toHaveBeenCalledTimes(1);
      expect(authMock.revokeOrganizationTokens).toHaveBeenCalledWith(
        'org-pastdue-1',
        prismaMock,
      );
    });

    it('gives the per-candidate suspension transaction an explicit timeout (B5)', async () => {
      prismaMock.organization.findMany.mockResolvedValue([
        { id: 'org-pastdue-1' },
      ]);

      await scheduler.handleBillingTransitions(NOW);

      // The transaction spans the conditional suspension plus session
      // revocation (a membership read and two bulk updates in the auth
      // service), so it must not ride Prisma's 5s default: a large
      // organization could otherwise roll back every night and never
      // suspend. The auth mock resolves immediately, but the options are
      // asserted at the call boundary.
      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000 },
      );
    });

    it('does not revoke sessions when the conditional suspension matched no row', async () => {
      prismaMock.organization.findMany.mockResolvedValue([
        { id: 'org-just-paid' },
      ]);
      // Every updateMany reports 0: the org was paid/reactivated between the
      // candidate read and the conditional update.
      prismaMock.organization.updateMany.mockResolvedValue({ count: 0 });

      await scheduler.handleBillingTransitions(NOW);

      expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
    });

    it('still runs the later steps when the expired-trial update fails, and logs the step with its stack', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const failure = new Error('expired trials unavailable');
      prismaMock.organization.findMany.mockResolvedValue([
        { id: 'org-pastdue-1' },
      ]);
      prismaMock.organization.updateMany.mockImplementation(
        (args: {
          where?: { status?: OrgStatus };
          data?: { status?: OrgStatus };
        }) => {
          if (args?.where?.status === OrgStatus.TRIAL) {
            return Promise.reject(failure);
          }
          return Promise.resolve(
            args?.data?.status === OrgStatus.SUSPENDED
              ? { count: 1 }
              : { count: 2 },
          );
        },
      );

      await expect(
        scheduler.handleBillingTransitions(NOW),
      ).resolves.toBeUndefined();

      // The paid-period, stamping and suspension steps still ran.
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.ACTIVE, paidUntil: { lt: NOW } },
        data: {
          status: OrgStatus.PAST_DUE,
          pastDueAt: NOW,
          billingStatus: BillingStatus.OVERDUE,
        },
      });
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.PAST_DUE, pastDueAt: null },
        data: { pastDueAt: NOW },
      });
      expect(prismaMock.organization.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: OrgStatus.PAST_DUE,
            pastDueAt: { lt: GRACE_CUTOFF },
          },
        }),
      );
      expect(authMock.revokeOrganizationTokens).toHaveBeenCalledWith(
        'org-pastdue-1',
        prismaMock,
      );
      // The failure log names the failing step and carries the stack.
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('expired trials'),
        failure.stack,
      );
    });

    it('keeps the earlier steps when the suspension candidate query fails, and logs the suspension step with its stack', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const failure = new Error('candidate query unavailable');
      prismaMock.organization.findMany.mockRejectedValue(failure);

      await expect(
        scheduler.handleBillingTransitions(NOW),
      ).resolves.toBeUndefined();

      // The steps before the suspension sweep already ran (and stand).
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.TRIAL, trialEndsAt: { lt: NOW } },
        data: {
          status: OrgStatus.PAST_DUE,
          pastDueAt: NOW,
          billingStatus: BillingStatus.OVERDUE,
        },
      });
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.ACTIVE, paidUntil: { lt: NOW } },
        data: {
          status: OrgStatus.PAST_DUE,
          pastDueAt: NOW,
          billingStatus: BillingStatus.OVERDUE,
        },
      });
      expect(prismaMock.organization.updateMany).toHaveBeenCalledWith({
        where: { status: OrgStatus.PAST_DUE, pastDueAt: null },
        data: { pastDueAt: NOW },
      });
      expect(authMock.revokeOrganizationTokens).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('suspension'),
        failure.stack,
      );
    });

    it('does not crash the process when a transition fails', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      prismaMock.organization.updateMany.mockRejectedValue(
        new Error('database unavailable'),
      );

      await expect(
        scheduler.handleBillingTransitions(NOW),
      ).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalled();
    });
  });
});
