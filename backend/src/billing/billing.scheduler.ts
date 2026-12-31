import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillingStatus, OrgStatus } from '@prisma/client';
import { TIMEZONE } from '../common/constants/locale.constants';
import { PAST_DUE_GRACE_DAYS } from '../common/constants/trial.constants';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Timeout for the per-candidate suspension transaction (B5). That
 * transaction stays open across the conditional suspension and the whole
 * session revocation — the distinct live-session read, a lock per owner and
 * the bulk revocation update — so Prisma's 5s default can expire on a
 * large organization, rolling the suspension back every night: the safety
 * direction holds (the org stays PAST_DUE and the failure is logged), but
 * it would never suspend. 30s matches the transaction budget the plan
 * downgrade and plan-limit writes already use for similarly bulk,
 * lock-holding work.
 */
const SUSPENSION_TRANSACTION_TIMEOUT_MS = 30_000;

@Injectable()
export class BillingScheduler {
  private readonly logger = new Logger(BillingScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
  ) {}

  // Midnight on the shop's calendar, not UTC midnight — without the zone the
  // job fired at 19:00 in Bogotá, five hours before its own day began.
  //
  // Automatic lifecycle (S2): TRIAL vencido / paid period ended -> PAST_DUE,
  // and PAST_DUE older than the grace -> SUSPENDED with its sessions revoked
  // exactly like the SuperAdmin suspension. Every transition is a
  // conditional updateMany whose WHERE carries the precondition (status +
  // date predicate), so an organization a payment reactivates at the same
  // moment (PaymentRecordsService locks the row and sets ACTIVE/paidUntil)
  // can never be moved out from under that payment: the update simply
  // matches 0 rows. A TRIAL without trialEndsAt and an ACTIVE without
  // paidUntil never satisfy `lt`, so legacy rows stay untouched until an
  // operator backfills them. `now` is injectable so tests can pin the
  // grace boundary exactly; the cron passes nothing.
  //
  // Each lifecycle step runs through `runStep`, so a step that throws is
  // logged (step name + stack) and the following steps still run this run
  // instead of waiting for tomorrow.
  @Cron('0 0 * * *', { timeZone: TIMEZONE })
  async handleBillingTransitions(now: Date = new Date()) {
    try {
      await this.runStep('expired trials to PAST_DUE', async () => {
        const expiredTrials = await this.prisma.organization.updateMany({
          where: {
            status: OrgStatus.TRIAL,
            trialEndsAt: { lt: now },
          },
          data: {
            status: OrgStatus.PAST_DUE,
            pastDueAt: now,
            billingStatus: BillingStatus.OVERDUE,
          },
        });
        this.logger.log(
          `Billing transitions: ${expiredTrials.count} expired trial(s) moved to PAST_DUE`,
        );
      });

      await this.runStep('expired paid periods to PAST_DUE', async () => {
        const expiredPaidPeriods = await this.prisma.organization.updateMany({
          where: {
            status: OrgStatus.ACTIVE,
            paidUntil: { lt: now },
          },
          data: {
            status: OrgStatus.PAST_DUE,
            pastDueAt: now,
            billingStatus: BillingStatus.OVERDUE,
          },
        });
        this.logger.log(
          `Billing transitions: ${expiredPaidPeriods.count} ACTIVE organization(s) with paidUntil in the past moved to PAST_DUE`,
        );
      });

      // A PAST_DUE org without pastDueAt starts its grace today — never an
      // immediate suspension.
      await this.runStep(
        'stamp pastDueAt on PAST_DUE organizations without one',
        async () => {
          const unstampedPastDue = await this.prisma.organization.updateMany({
            where: { status: OrgStatus.PAST_DUE, pastDueAt: null },
            data: { pastDueAt: now },
          });
          this.logger.log(
            `Billing transitions: ${unstampedPastDue.count} PAST_DUE organization(s) without pastDueAt stamped with pastDueAt=now`,
          );
        },
      );

      // Strictly older than the grace: pastDueAt exactly at the cutoff is
      // not yet suspended. Candidates are re-checked per id inside the
      // conditional update, and sessions are revoked only for rows that
      // actually transitioned.
      await this.runStep('suspension sweep', async () => {
        const graceCutoff = new Date(
          now.getTime() - PAST_DUE_GRACE_DAYS * DAY_MS,
        );
        const candidates = await this.prisma.organization.findMany({
          where: {
            status: OrgStatus.PAST_DUE,
            pastDueAt: { lt: graceCutoff },
          },
          select: { id: true },
        });

        // The suspension commits only after its sessions were revoked: a
        // revocation failure (or a crash before commit) rolls the suspension
        // back, the org stays PAST_DUE beyond the grace, and the next run
        // retries both in the same transaction.
        let suspended = 0;
        for (const candidate of candidates) {
          try {
            const transitioned = await this.prisma.$transaction(
              async (tx) => {
                const result = await tx.organization.updateMany({
                  where: {
                    id: candidate.id,
                    status: OrgStatus.PAST_DUE,
                    pastDueAt: { lt: graceCutoff },
                  },
                  data: { status: OrgStatus.SUSPENDED },
                });
                if (result.count === 1) {
                  await this.authService.revokeOrganizationTokens(
                    candidate.id,
                    tx,
                  );
                }
                return result.count === 1;
              },
              { timeout: SUSPENSION_TRANSACTION_TIMEOUT_MS },
            );
            if (transitioned) suspended += 1;
          } catch (suspendError) {
            this.logger.error(
              `Billing transitions: failed to suspend organization ${candidate.id}; it stays PAST_DUE and is retried next run: ${
                suspendError instanceof Error
                  ? suspendError.message
                  : String(suspendError)
              }`,
              suspendError instanceof Error ? suspendError.stack : undefined,
            );
          }
        }
        this.logger.log(
          `Billing transitions: ${suspended} PAST_DUE organization(s) beyond the ${PAST_DUE_GRACE_DAYS}-day grace moved to SUSPENDED`,
        );
      });
    } catch (error) {
      // A scheduler that throws is a scheduler the host disables; the job
      // is idempotent and reruns tomorrow, so log and swallow.
      this.logger.error(
        `Billing transitions failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  // Runs one named lifecycle step in isolation: a failure is logged with
  // the step name and the stack, and the caller proceeds to the next step.
  private async runStep(
    stepName: string,
    step: () => Promise<void>,
  ): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.logger.error(
        `Billing transitions: step "${stepName}" failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
