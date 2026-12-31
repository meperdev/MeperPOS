import {
  Injectable,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { BCRYPT_ROUNDS } from '../common/constants/security.constants';
import { trialEndsAt } from '../common/constants/trial.constants';
import { AuthService } from '../auth/auth.service';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateOrganizationStatusDto } from './dto/update-organization-status.dto';
import { UpdateOrganizationPlanDto } from './dto/update-organization-plan.dto';
import {
  BillingStatus,
  OrgRole,
  OrgStatus,
  PlanType,
  Prisma,
} from '@prisma/client';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { BusinessModulesService } from '../business-modules/business-modules.service';
import {
  LIMIT_TYPES,
  PLAN_LIMITS,
  PLAN_LIMIT_TRANSACTION_OPTIONS,
  LimitType,
} from '../plan-limits/plan-limits.constants';
import { DEFAULT_EXPENSE_TAXONOMY } from '../expenses/default-expense-categories';
import { applySystemKeys } from '../settings/settings.service';
import {
  ELECTRONIC_INVOICING_KEY,
  isElectronicInvoicingActiveForPlan,
} from '../settings/schema';
import { assertPlanFeatureAvailable } from '../settings/plan-features';
import { isOperationalSite } from '../locations/authorized-site';
import { UpdateElectronicInvoicingDto } from './dto/update-electronic-invoicing.dto';

/** A cash register candidate for the downgrade selection (S5). */
interface CashRegisterCandidate {
  id: string;
  isDefault: boolean;
  createdAt: Date | string;
  locationId?: string;
}

function cashRegisterTime(register: CashRegisterCandidate): number {
  const time = new Date(register.createdAt).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * IDs of the excess registers to deactivate on a PRO -> BASIC downgrade.
 *
 * Registers of operational sites are kept first (S13): a register whose
 * site cannot operate under the incoming plan is excess before an older
 * register of a site that still operates. Within each group the default
 * register and then the oldest ones are kept, so the newest are the excess
 * (returned oldest first). The schema has no cash sessions, so the
 * requested "registers without an open session first" rule has nothing to
 * read and reduces to its own fallback: the newest go first.
 */
function selectCashRegistersToDisable(
  registers: CashRegisterCandidate[],
  maxToKeep: number,
  operationalLocationIds: ReadonlySet<string> = new Set(),
): string[] {
  const byIdAsc = (a: CashRegisterCandidate, b: CashRegisterCandidate) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const keepOrder = [...registers].sort((a, b) => {
    const operationalDiff =
      Number(
        b.locationId !== undefined && operationalLocationIds.has(b.locationId),
      ) -
      Number(
        a.locationId !== undefined && operationalLocationIds.has(a.locationId),
      );
    if (operationalDiff !== 0) return operationalDiff;
    const defaultDiff = Number(b.isDefault) - Number(a.isDefault);
    if (defaultDiff !== 0) return defaultDiff;
    const timeDiff = cashRegisterTime(a) - cashRegisterTime(b);
    if (timeDiff !== 0) return timeDiff;
    return byIdAsc(a, b);
  });
  return keepOrder.slice(Math.max(maxToKeep, 0)).map((register) => register.id);
}

/**
 * `-1` is the unlimited sentinel in `PLAN_LIMITS`; every other value,
 * including `0`, is a finite limit. This is the one guard for that
 * meaning in this service (S16): callers must not re-derive it as
 * `limit >= 0` or as a bare `!== -1` with a different intent.
 */
function isUnlimitedPlanLimit(limit: number): boolean {
  return limit === -1;
}

/** `1 fiscal document` / `3 fiscal documents`, for the delete conflict. */
function describeFiscalDocuments(count: number): string {
  return `${count} fiscal document${count === 1 ? '' : 's'}`;
}

/**
 * Whether a failed write was refused by the fiscal document constraint.
 *
 * Only that constraint is translated into a conflict here: other restricted
 * relations (payroll, for one) are real failures with their own diagnosis and
 * must keep it.
 */
function isFiscalDocumentReference(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  if (error.code !== 'P2003') {
    return false;
  }
  // Prisma 6 reports the violated constraint name in `meta.constraint`, e.g.
  // `FiscalDocument_organizationId_fkey`. The runtime type is not part of the
  // public type, so it is narrowed instead of coerced.
  const constraint: unknown = error.meta?.constraint;
  return (
    typeof constraint === 'string' && constraint.includes('FiscalDocument')
  );
}

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private authService: AuthService,
    private planLimitService: PlanLimitService,
    private businessModules: BusinessModulesService,
  ) {}

  async createOrganization(dto: CreateOrganizationDto) {
    return this.prisma.$transaction(async (tx) => {
      const existingOrg = await tx.organization.findFirst({
        where: { slug: dto.slug },
      });

      if (existingOrg) {
        throw new ConflictException('Organization slug already exists');
      }

      let adminUser: { id: string; email: string; name: string } | null = null;
      let tempPassword: string | null = null;

      if (dto.admin) {
        const existingUser = await tx.user.findUnique({
          where: { email: dto.admin.email },
        });

        if (existingUser) {
          adminUser = existingUser;
        } else {
          tempPassword =
            dto.admin.password || crypto.randomBytes(8).toString('hex');
          const hashedPassword = await bcrypt.hash(tempPassword, BCRYPT_ROUNDS);

          adminUser = await tx.user.create({
            data: {
              email: dto.admin.email,
              name: dto.admin.name,
              password: hashedPassword,
            },
          });
        }
      }

      const organization = await tx.organization.create({
        data: {
          name: dto.name,
          slug: dto.slug,
          plan: dto.plan ?? PlanType.BASIC,
          status: OrgStatus.TRIAL,
          trialEndsAt: trialEndsAt(),
          locations: { create: { name: 'Sede principal', isDefault: true } },
        },
      });

      if (adminUser) {
        await tx.organizationUser.create({
          data: {
            userId: adminUser.id,
            organizationId: organization.id,
            role: OrgRole.ADMIN,
            isPrimaryOwner: true,
          },
        });
      }

      const currentYear = new Date().getFullYear();

      await tx.organizationSequence.createMany({
        data: [
          {
            organizationId: organization.id,
            type: 'SALE',
            currentNumber: 0,
            year: currentYear,
          },
          {
            organizationId: organization.id,
            type: 'PO',
            currentNumber: 0,
            year: currentYear,
          },
        ],
      });

      // S13: the initial register lives on the organization's default site
      // (created with the organization above, or by the database trigger).
      const defaultSite = await tx.location.findFirst({
        where: { organizationId: organization.id, isDefault: true },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      if (!defaultSite) {
        throw new Error('Default site missing for new organization');
      }
      await tx.cashRegister.create({
        data: {
          organizationId: organization.id,
          locationId: defaultSite.id,
          name: 'Caja Principal',
          isDefault: true,
        },
      });

      for (const [groupName, labels] of Object.entries(
        DEFAULT_EXPENSE_TAXONOMY,
      )) {
        const group = await tx.expenseGroup.create({
          data: { name: groupName, organizationId: organization.id },
        });
        await tx.expenseLabel.createMany({
          data: labels.map((name) => ({
            name,
            groupId: group.id,
            organizationId: organization.id,
          })),
        });
      }

      return {
        organization,
        adminUser: adminUser
          ? { id: adminUser.id, email: adminUser.email, name: adminUser.name }
          : undefined,
        tempPassword: tempPassword ?? undefined,
        message: adminUser
          ? tempPassword
            ? 'Organization created successfully with a new admin user. Temporary password provided.'
            : 'Organization created successfully. Existing user assigned as admin.'
          : 'Organization created successfully. No admin assigned.',
      };
    });
  }

  async findAllOrganizations() {
    const organizations = await this.prisma.organization.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { users: true },
        },
      },
    });

    const enabledModules =
      await this.businessModules.enabledModulesByOrganization(
        organizations.map((org) => org.id),
      );

    return organizations.map((org) => ({
      ...org,
      userCount: org._count.users,
      enabledModules: enabledModules.get(org.id) ?? [],
      _count: undefined,
    }));
  }

  async findOrganizationById(id: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id },
      include: {
        users: {
          include: {
            user: {
              select: {
                id: true,
                email: true,
                name: true,
                active: true,
              },
            },
          },
        },
        sequences: true,
      },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    return organization;
  }

  async updateStatus(id: string, dto: UpdateOrganizationStatusDto) {
    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUnique({
        where: { id },
      });

      if (!organization) {
        throw new NotFoundException('Organization not found');
      }

      const updated = await tx.organization.update({
        where: { id },
        data: { status: dto.status },
      });

      if (dto.status === OrgStatus.SUSPENDED) {
        await this.authService.revokeOrganizationTokens(id, tx);
      }

      return updated;
    });
  }

  async updatePlan(id: string, dto: UpdateOrganizationPlanDto) {
    const organization = await this.prisma.organization.findUnique({
      where: { id },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    const isDowngrade =
      organization.plan === PlanType.PRO && dto.plan === PlanType.BASIC;
    const isUpgrade =
      organization.plan === PlanType.BASIC && dto.plan === PlanType.PRO;

    const existingSettings =
      organization.settings &&
      typeof organization.settings === 'object' &&
      !Array.isArray(organization.settings)
        ? (organization.settings as Record<string, unknown>)
        : {};
    const existingFlags =
      existingSettings.downgradeFlags &&
      typeof existingSettings.downgradeFlags === 'object' &&
      !Array.isArray(existingSettings.downgradeFlags)
        ? (existingSettings.downgradeFlags as Record<string, unknown>)
        : null;
    const flaggedCashRegisterIds =
      existingFlags && Array.isArray(existingFlags.cashRegistersDisabled)
        ? existingFlags.cashRegistersDisabled.filter(
            (value): value is string => typeof value === 'string',
          )
        : [];

    // PRO -> BASIC recomputes the downgrade flags and really deactivates the
    // excess cash registers (S5/S-07); BASIC -> PRO reactivates exactly the
    // registers the downgrade deactivated and clears the flags, so they
    // cannot outlive the plan they describe. Every other transition (and an
    // upgrade with no flags to clear) is plan-only and never rewrites the
    // settings blob.
    //
    // The upgrade inputs are derived from the settings read above and are
    // safe to compute here: the `settingsVersion` guard below proves that
    // blob is still current when the write lands. The downgrade flags are
    // NOT derived here — see the transaction, where they are computed from
    // fresh in-transaction counts under the plan-limit locks.
    let settings: Prisma.InputJsonObject | undefined;
    let cashRegistersToReactivate: string[] = [];
    let cashRegistersDisabled: string[] = [];
    let locationsReactivated = 0;

    if (isUpgrade && existingFlags) {
      cashRegistersToReactivate = flaggedCashRegisterIds;
      settings = applySystemKeys(existingSettings, {
        downgradeFlags: {
          usersOverLimit: false,
          productsOverLimit: false,
          customersOverLimit: false,
          cashRegistersDisabled: [],
        },
      }) as Prisma.InputJsonObject;
    }

    try {
      // Every plan change, including the one that writes no settings, takes
      // part in the `settingsVersion` guard (spec S9). A single atomic
      // `UPDATE ... RETURNING` gives three properties the previous shapes
      // could not have at once:
      //
      // - the version read above and the write are one statement, so a
      //   plan-only change cannot overwrite a downgrade that landed in between
      //   (nor the reverse), and a concurrent activation or settings write must
      //   retry instead of clobbering;
      // - every plan change consumes the version, so those writers notice it
      //   even though the plan-only path leaves the blob untouched;
      // - the response is the exact row this statement wrote, never a second
      //   read that another writer could have changed in between.
      //
      // The downgrade flags are computed inside this transaction, before
      // the plan flips: taking the same per-type advisory locks the creates
      // take (`lockWithinTx`) serializes the downgrade against concurrent
      // creates, and `countWithinTx` reads fresh counts — never the 60s
      // cache — so a register created mid-downgrade (or in another process)
      // is counted and selected for deactivation instead of escaping. A
      // create that arrives after the commit re-checks under BASIC and is
      // rejected at the limit. That the computation precedes the guarded
      // write changes nothing for a lost race: the write's failure aborts
      // the transaction, so a lost CAS still deactivates nothing.
      //
      // Creates take that lock first, always — even on PRO, whose unlimited
      // quota needs no count — so an in-flight PRO create holds the lock
      // until it commits, the downgrade waits for it, and the fresh count
      // above then sees (and deactivates) its register instead of letting
      // it escape past the downgrade (S5). The interactive transaction gets
      // 30s rather than Prisma's 5s default because acquiring those locks
      // may legitimately wait out a concurrent create: expiring mid-wait
      // would abort a downgrade that was correctly waiting.
      const updated = await this.prisma.$transaction(async (tx) => {
        let effectiveSettings = settings;
        if (isDowngrade) {
          // `LIMIT_TYPES` order (users -> products -> customers ->
          // cashRegisters -> locations) is the fixed lock order every
          // transaction takes, so the downgrade cannot deadlock
          // against a concurrent create; the `locations` lock also
          // serializes against a concurrent site choice or create
          // (L12), so the operational-site reading in
          // calculateDowngradeFlags cannot race the site topology it
          // judges registers by.
          for (const type of LIMIT_TYPES) {
            await this.planLimitService.lockWithinTx(tx, type, id);
          }
          const downgradeFlags = await this.calculateDowngradeFlags(tx, id);
          cashRegistersDisabled = downgradeFlags.cashRegistersDisabled;
          effectiveSettings = applySystemKeys(existingSettings, {
            downgradeFlags,
          }) as Prisma.InputJsonObject;
        }

        const written = await tx.organization.update({
          where: { id, settingsVersion: organization.settingsVersion },
          data: {
            plan: dto.plan,
            ...(effectiveSettings === undefined
              ? {}
              : { settings: effectiveSettings }),
            settingsVersion: { increment: 1 },
          },
        });

        if (cashRegistersDisabled.length > 0) {
          await tx.cashRegister.updateMany({
            where: {
              id: { in: cashRegistersDisabled },
              organizationId: id,
              active: true,
            },
            data: { active: false },
          });
        }

        if (cashRegistersToReactivate.length > 0) {
          await tx.cashRegister.updateMany({
            where: {
              id: { in: cashRegistersToReactivate },
              organizationId: id,
              active: false,
            },
            data: { active: true },
          });
        }

        // S12: an upgrade reactivates exactly the sites the plan choice
        // deactivated (`deactivatedByPlan`), oldest first (default
        // first), up to the new plan's sites limit — in this same
        // transaction and under the same settings-version CAS as the
        // register reactivation above, so a lost CAS rolls it back too.
        // The `locations` lock serializes against a concurrent choice or
        // site create, and the capacity comes from a fresh active count.
        if (isUpgrade) {
          await this.planLimitService.lockWithinTx(tx, 'locations', id);
          const newLimit = PLAN_LIMITS[dto.plan].maxLocations;
          const activeCount = await tx.location.count({
            where: { organizationId: id, active: true },
          });
          const capacity = isUnlimitedPlanLimit(newLimit)
            ? Number.POSITIVE_INFINITY
            : Math.max(0, newLimit - activeCount);
          if (capacity > 0) {
            const candidates = await tx.location.findMany({
              where: {
                organizationId: id,
                active: false,
                deactivatedByPlan: true,
              },
              select: { id: true },
              orderBy: [
                { isDefault: 'desc' },
                { createdAt: 'asc' },
                { id: 'asc' },
              ],
              ...(capacity === Number.POSITIVE_INFINITY
                ? {}
                : { take: capacity }),
            });
            if (candidates.length > 0) {
              const reactivated = await tx.location.updateMany({
                where: {
                  id: { in: candidates.map((site) => site.id) },
                  organizationId: id,
                  active: false,
                  deactivatedByPlan: true,
                },
                data: { active: true, deactivatedByPlan: false },
              });
              locationsReactivated = reactivated.count;
            }
          }
        }

        return written;
      }, PLAN_LIMIT_TRANSACTION_OPTIONS);

      if (
        cashRegistersDisabled.length > 0 ||
        cashRegistersToReactivate.length > 0
      ) {
        this.planLimitService.invalidateCache('cashRegisters', id);
      }
      if (locationsReactivated > 0) {
        this.planLimitService.invalidateCache('locations', id);
      }

      return updated;
    } catch (error) {
      // `update` with a non-unique version filter reports a lost race as P2025
      // ("record to update not found"), exactly like a stale CAS. Anything else
      // is a real failure and must not be disguised as a conflict.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new ConflictException(
          'Organization plan or settings were modified concurrently. Reload and try again.',
        );
      }
      throw error;
    }
  }

  private async calculateDowngradeFlags(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ) {
    const basicLimits = PLAN_LIMITS.BASIC;

    // Fresh counts through the transaction client (never the 60s cache):
    // the caller holds the plan-limit locks, so no create can commit
    // between these counts and the deactivation that follows them.
    const counts = {} as Record<LimitType, number>;
    for (const type of LIMIT_TYPES) {
      counts[type] = await this.planLimitService.countWithinTx(
        tx,
        type,
        organizationId,
      );
    }

    // Nothing can be over an unlimited (-1) limit (isUnlimitedPlanLimit).
    const overLimit = (count: number, limit: number) =>
      !isUnlimitedPlanLimit(limit) && count > limit;

    // S13: operational under the incoming (BASIC) plan — active sites
    // within the BASIC sites limit, plus the default site (S12). Computed
    // from the fresh site rows, never the plan-limit cache.
    const sites = await tx.location.findMany({
      where: { organizationId },
      select: { id: true, active: true, isDefault: true },
    });
    const activeSiteCount = sites.filter((site) => site.active).length;
    const operationalLocationIds = new Set(
      sites
        .filter((site) =>
          isOperationalSite(
            site,
            activeSiteCount,
            PLAN_LIMITS.BASIC.maxLocations,
          ),
        )
        .map((site) => site.id),
    );

    const cashRegistersDisabled = overLimit(
      counts.cashRegisters,
      basicLimits.maxCashRegisters,
    )
      ? selectCashRegistersToDisable(
          await tx.cashRegister.findMany({
            where: { organizationId, active: true },
            select: {
              id: true,
              locationId: true,
              isDefault: true,
              createdAt: true,
            },
          }),
          basicLimits.maxCashRegisters,
          operationalLocationIds,
        )
      : [];

    return {
      usersOverLimit: overLimit(counts.users, basicLimits.maxUsers),
      productsOverLimit: overLimit(counts.products, basicLimits.maxProducts),
      customersOverLimit: overLimit(counts.customers, basicLimits.maxCustomers),
      cashRegistersDisabled,
    };
  }

  async transferPrimaryOwner(
    organizationId: string,
    currentOwnerId: string,
    newOwnerId: string,
  ) {
    if (currentOwnerId === newOwnerId) {
      throw new BadRequestException(
        'Current owner and new owner must be different',
      );
    }

    const currentOwner = await this.prisma.organizationUser.findFirst({
      where: {
        organizationId,
        userId: currentOwnerId,
        isPrimaryOwner: true,
      },
    });

    if (!currentOwner) {
      throw new ForbiddenException(
        'Current user is not the primary owner of this organization',
      );
    }

    const newOwner = await this.prisma.organizationUser.findFirst({
      where: {
        organizationId,
        userId: newOwnerId,
        role: OrgRole.ADMIN,
      },
    });

    if (!newOwner) {
      throw new ForbiddenException(
        'New owner must be an ADMIN member of this organization',
      );
    }

    await this.prisma.$transaction([
      this.prisma.organizationUser.update({
        where: { id: currentOwner.id },
        data: { isPrimaryOwner: false },
      }),
      this.prisma.organizationUser.update({
        where: { id: newOwner.id },
        data: { isPrimaryOwner: true },
      }),
    ]);

    return {
      success: true,
      message: 'Primary ownership transferred successfully',
      organizationId,
      previousOwnerId: currentOwnerId,
      newOwnerId,
    };
  }

  async getMetrics() {
    const now = new Date();
    const weekAhead = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [
      totalOrgs,
      activeOrgs,
      trialOrgs,
      pastDueOrgs,
      suspendedOrgs,
      trialExpiringSoon,
      trialExpired,
      billingOverdue,
      newOrgsThisMonth,
      totalUsers,
      activeUsers,
      orgsByPlan,
    ] = await Promise.all([
      this.prisma.organization.count(),
      this.prisma.organization.count({ where: { status: OrgStatus.ACTIVE } }),
      this.prisma.organization.count({ where: { status: OrgStatus.TRIAL } }),
      this.prisma.organization.count({ where: { status: OrgStatus.PAST_DUE } }),
      this.prisma.organization.count({
        where: { status: OrgStatus.SUSPENDED },
      }),
      this.prisma.organization.count({
        where: {
          status: OrgStatus.TRIAL,
          trialEndsAt: { gte: now, lte: weekAhead },
        },
      }),
      this.prisma.organization.count({
        where: { status: OrgStatus.TRIAL, trialEndsAt: { lt: now } },
      }),
      this.prisma.organization.count({
        where: { billingStatus: BillingStatus.OVERDUE },
      }),
      this.prisma.organization.count({
        where: { createdAt: { gte: monthStart } },
      }),
      this.prisma.user.count(),
      this.prisma.user.count({
        where: { active: true, isSuperAdmin: false },
      }),
      this.prisma.organization.groupBy({
        by: ['plan'],
        _count: { id: true },
      }),
    ]);

    return {
      totalOrganizations: totalOrgs,
      activeOrganizations: activeOrgs,
      trialOrganizations: trialOrgs,
      pastDueOrganizations: pastDueOrgs,
      suspendedOrganizations: suspendedOrgs,
      trialExpiringSoon,
      trialExpired,
      billingOverdue,
      newOrganizationsThisMonth: newOrgsThisMonth,
      totalUsers,
      activeUsers,
      organizationsByPlan: orgsByPlan.reduce(
        (acc, curr) => {
          acc[curr.plan] = curr._count.id;
          return acc;
        },
        {} as Record<string, number>,
      ),
    };
  }

  async updateOrganization(
    id: string,
    dto: {
      name?: string;
      slug?: string;
      taxId?: string;
      phone?: string;
      address?: string;
      logoUrl?: string;
      active?: boolean;
    },
  ) {
    const organization = await this.prisma.organization.findUnique({
      where: { id },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    if (dto.slug && dto.slug !== organization.slug) {
      const slugExists = await this.prisma.organization.findFirst({
        where: { slug: dto.slug, id: { not: id } },
      });

      if (slugExists) {
        throw new ConflictException('Organization slug already exists');
      }
    }

    return this.prisma.organization.update({
      where: { id },
      data: { ...dto },
    });
  }

  /**
   * Spec S9 — activation is a SUPER_ADMIN decision, not an organization one.
   *
   * The flag lives in the backend-managed `electronicInvoicing` system key, so
   * the user settings PUT can neither read nor write it. Its only effect is
   * local: a registered sale writes an internal PENDING fiscal record through
   * `emitFiscalDocumentForSale`. Nothing is signed, numbered or sent, and this
   * method never creates a fiscal document or contacts DIAN (spec S6).
   *
   * The write is guarded by `settingsVersion`, exactly like `SettingsService`,
   * so activation cannot silently clobber a concurrent settings write and a
   * concurrent write cannot resurrect a stale flag.
   */
  async updateElectronicInvoicing(
    id: string,
    dto: UpdateElectronicInvoicingDto,
  ) {
    // Defence in depth: the DTO already refuses anything but a JSON boolean,
    // and a caller that bypasses the HTTP boundary must not activate with a
    // truthy string either.
    if (typeof dto.enabled !== 'boolean') {
      throw new BadRequestException(
        'Electronic invoicing activation requires an explicit boolean',
      );
    }

    const organization = await this.prisma.organization.findUnique({
      where: { id },
      select: { id: true, plan: true, settings: true, settingsVersion: true },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    // Spec S10: electronic invoicing is PRO-only. Activating it on a BASIC
    // organization is rejected with the plan-feature 403 and writes nothing;
    // deactivating stays allowed so a stored flag can always be turned off.
    if (dto.enabled) {
      assertPlanFeatureAvailable(organization.plan, 'electronicInvoicing');
    }

    // A malformed blob must not stop activation: a non-object becomes an empty
    // blob. Otherwise every existing key is preserved and only the activation
    // key is overlaid (`applySystemKeys` never full-replaces).
    const existingSettings =
      organization.settings &&
      typeof organization.settings === 'object' &&
      !Array.isArray(organization.settings)
        ? (organization.settings as Record<string, unknown>)
        : {};

    const settings = applySystemKeys(existingSettings, {
      [ELECTRONIC_INVOICING_KEY]: { enabled: dto.enabled },
    }) as Prisma.InputJsonObject;

    const changed = await this.prisma.organization.updateMany({
      where: { id, settingsVersion: organization.settingsVersion },
      data: { settings, settingsVersion: { increment: 1 } },
    });

    if (changed.count === 0) {
      throw new ConflictException(
        'Organization settings were modified concurrently. Reload and try again.',
      );
    }

    return {
      organizationId: organization.id,
      // Read back through the same plan-aware helper the sale path uses, so
      // the response reports what a reader will actually see (spec S10: a
      // BASIC organization reads off even with a stored flag).
      electronicInvoicing: {
        enabled: isElectronicInvoicingActiveForPlan(
          settings,
          organization.plan,
        ),
      },
    };
  }

  async addOrganizationMember(
    organizationId: string,
    dto: {
      email: string;
      name?: string;
      role: OrgRole;
      password?: string;
    },
  ) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    // S4: the SuperAdmin panel respects the plan user quota like every other
    // path. The quota is re-checked under the plan-limit lock inside the
    // transaction (S-05), so a rejected member leaves neither an orphan user
    // nor a membership behind, and two concurrent additions cannot exceed it.
    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    let tempPassword: string | undefined;
    let hashedPassword: string | undefined;
    if (!existingUser) {
      tempPassword = dto.password || crypto.randomBytes(8).toString('hex');
      hashedPassword = await bcrypt.hash(tempPassword, BCRYPT_ROUNDS);
    }

    const { user, organizationUser } = await this.prisma.$transaction(
      async (tx) => {
        // S16 B3 (L17/L18): decisions on the user row are re-read after
        // the users advisory lock. The pre-transaction lookup above only
        // sized the password hash; a concurrent addition of the same new
        // email may have committed while this transaction waited for the
        // lock, so that account — and the membership conflict below —
        // must be judged on the row visible now, not on the stale `null`
        // that would otherwise reach `tx.user.create` and surface as a
        // unique-violation instead of the already-member conflict.
        // S16 B8: the organization lock alone cannot serialize the same
        // new email added to DIFFERENT organizations, so after it
        // (always in this order, and no other path takes this key) a
        // per-email advisory lock serializes account creation across
        // organizations. The loser waits, then re-reads the winner's
        // committed account below and joins it as a member instead of
        // surfacing P2002; a re-read account gets no temp password,
        // exactly as a pre-existing one does today. The stored email
        // and the lookup stay exact (`dto.email`); only the lock key
        // is normalized.
        await this.planLimitService.lockWithinTx(tx, 'users', organizationId);
        const normalizedEmail = dto.email.trim().toLowerCase();
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'user-email:' + normalizedEmail}))`;

        let member = await tx.user.findUnique({
          where: { email: dto.email },
        });

        if (member) {
          // This account was not created by this call (it pre-existed or a
          // concurrent call created it), so no temp password of ours was
          // ever set on it.
          tempPassword = undefined;
          hashedPassword = undefined;
        }

        // B3: an existing member is a conflict regardless of quota, so the
        // membership check runs before the quota assert — at full quota the
        // answer stays the baseline ConflictException, not a 403. A new
        // user cannot be a member yet, so the check only applies here.
        if (member) {
          const existingMembership = await tx.organizationUser.findFirst({
            where: { organizationId, userId: member.id },
          });

          if (existingMembership) {
            throw new ConflictException(
              'User is already a member of this organization',
            );
          }
        }

        await this.planLimitService.assertCanCreateWithinTx(
          tx,
          'users',
          organizationId,
        );

        if (!member) {
          member = await tx.user.create({
            data: {
              email: dto.email,
              name: dto.name || dto.email,
              password: hashedPassword as string,
            },
          });
        } else {
          // Re-check under the quota lock: a concurrent addition of the
          // same user may have committed while this transaction waited.
          const racedMembership = await tx.organizationUser.findFirst({
            where: { organizationId, userId: member.id },
          });

          if (racedMembership) {
            throw new ConflictException(
              'User is already a member of this organization',
            );
          }
        }

        const membership = await tx.organizationUser.create({
          data: {
            userId: member.id,
            organizationId,
            role: dto.role,
            isPrimaryOwner: false,
          },
        });

        return { user: member, organizationUser: membership };
      },
      // S16 B10: the shared plan-limit budget, so a waiter queued behind
      // a long lock holder completes instead of aborting on Prisma's 5s
      // default ahead of the holder.
      PLAN_LIMIT_TRANSACTION_OPTIONS,
    );

    this.planLimitService.invalidateCache('users', organizationId);

    return {
      user: { id: user.id, email: user.email, name: user.name },
      organizationUser,
      tempPassword,
    };
  }

  async updateMemberRole(
    organizationId: string,
    userId: string,
    role: OrgRole,
  ) {
    const membership = await this.prisma.organizationUser.findFirst({
      where: { organizationId, userId },
    });

    if (!membership) {
      throw new NotFoundException('User is not a member of this organization');
    }

    // S6/S-03: the same invariants `UsersService.remove` enforces. The
    // primary owner is an ADMIN membership by definition, so demoting it
    // would break that contract, and demoting the last ADMIN would leave
    // the organization without anyone who can administer it.
    // S14: every role change re-reads the membership (and, for a
    // demotion, the ADMIN count) inside one transaction, under the
    // per-organization users advisory lock the plan-limit creates and
    // member removals take, so concurrent demotions, promotions and
    // removals are serialized and can never leave the organization without
    // an ADMIN or let a removal miss a fresh promotion.
    return this.prisma.$transaction(async (tx) => {
      await this.planLimitService.lockWithinTx(tx, 'users', organizationId);

      const lockedMembership = await tx.organizationUser.findFirst({
        where: { organizationId, userId },
      });

      if (!lockedMembership) {
        throw new NotFoundException(
          'User is not a member of this organization',
        );
      }

      if (role === OrgRole.ADMIN) {
        return tx.organizationUser.update({
          where: { id: lockedMembership.id },
          data: { role },
        });
      }

      if (lockedMembership.isPrimaryOwner) {
        throw new BadRequestException(
          'Cannot demote the primary owner. Transfer ownership first.',
        );
      }

      if (lockedMembership.role === OrgRole.ADMIN) {
        const adminCount = await tx.organizationUser.count({
          where: {
            organizationId,
            role: OrgRole.ADMIN,
          },
        });

        if (adminCount <= 1) {
          throw new BadRequestException(
            'Cannot demote the last admin of an organization',
          );
        }
      }

      return tx.organizationUser.update({
        where: { id: lockedMembership.id },
        data: { role },
      });
    });
  }

  async removeOrganizationMember(organizationId: string, userId: string) {
    const membership = await this.prisma.organizationUser.findFirst({
      where: { organizationId, userId },
    });

    if (!membership) {
      throw new NotFoundException('User is not a member of this organization');
    }

    if (membership.isPrimaryOwner) {
      throw new BadRequestException(
        'Cannot remove the primary owner. Transfer ownership first.',
      );
    }

    // S15: the same last-ADMIN invariant as updateMemberRole and
    // UsersService.remove. The membership and (for an ADMIN) the ADMIN
    // count are re-read inside one transaction under the per-organization
    // users advisory lock, so concurrent demotions, promotions and
    // removals — through either service — can never leave the
    // organization without an ADMIN. This path removes only the
    // membership, never the global user account, so it takes no
    // user-memberships lock.
    await this.prisma.$transaction(async (tx) => {
      await this.planLimitService.lockWithinTx(tx, 'users', organizationId);

      const lockedMembership = await tx.organizationUser.findFirst({
        where: { organizationId, userId },
      });

      if (!lockedMembership) {
        throw new NotFoundException(
          'User is not a member of this organization',
        );
      }

      if (lockedMembership.isPrimaryOwner) {
        throw new BadRequestException(
          'Cannot remove the primary owner. Transfer ownership first.',
        );
      }

      if (lockedMembership.role === OrgRole.ADMIN) {
        const adminCount = await tx.organizationUser.count({
          where: {
            organizationId,
            role: OrgRole.ADMIN,
          },
        });

        if (adminCount <= 1) {
          throw new BadRequestException(
            'Cannot remove the last admin of an organization',
          );
        }
      }

      await tx.organizationUser.delete({
        where: { id: lockedMembership.id },
      });
    });

    this.planLimitService.invalidateCache('users', organizationId);

    return { success: true };
  }

  async deleteOrganization(
    id: string,
    dto: { confirmOrganizationName: string },
  ) {
    const organization = await this.prisma.organization.findUnique({
      where: { id },
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    if (organization.name !== dto.confirmOrganizationName) {
      throw new BadRequestException(
        'Confirmation name does not match organization name',
      );
    }

    // A fiscal document is evidence of what the organization declared, so it
    // must survive the organization that issued it. The rule itself lives in the
    // database (`FiscalDocument_organizationId_fkey` is ON DELETE RESTRICT); this
    // count only turns that refusal into an answer the caller can act on. A
    // count that went stale between the read and the delete still lands on the
    // same conflict, because the constraint is what actually decides.
    const fiscalDocuments = await this.prisma.fiscalDocument.count({
      where: { organizationId: id },
    });
    if (fiscalDocuments > 0) {
      throw new ConflictException(
        `Organization cannot be deleted: it still holds ${describeFiscalDocuments(fiscalDocuments)}`,
      );
    }

    try {
      await this.prisma.organization.delete({ where: { id } });
    } catch (error) {
      if (isFiscalDocumentReference(error)) {
        throw new ConflictException(
          'Organization cannot be deleted: it still holds fiscal documents',
        );
      }
      throw error;
    }

    return { success: true };
  }
}
