import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LocationType, OrgRole, Prisma } from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { PrismaService } from '../prisma/prisma.service';
import { hasEffectiveRole } from '../common/guards/role-hierarchy';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { PLAN_LIMIT_TRANSACTION_OPTIONS } from '../plan-limits/plan-limits.constants';
import { isOperationalSite, siteLimitForPlan } from './authorized-site';

/**
 * The site shape every location response shares — directory, detail, create,
 * patch and the POS context. The contact details ride along as `null` until an
 * administrator fills them in, so a caller never has to probe for them.
 */
const siteFields = {
  id: true,
  name: true,
  type: true,
  isDefault: true,
  active: true,
  deactivatedByPlan: true,
  address: true,
  phone: true,
} as const;

const DUPLICATE_NAME = 'A location with this name already exists';

const CHOICE_OVER_LIMIT =
  'La cantidad de sedes a conservar supera el límite del plan';

const CHOICE_NOT_OVER_LIMIT =
  'La organización no supera el límite de sedes del plan';

const CHOICE_REQUIRES_STORE = 'Se debe conservar al menos una sucursal';

export interface CreateLocationInput {
  name: string;
  type?: LocationType;
  /** Trimmed by the DTO; an empty value arrives as `null`. */
  address?: string | null;
  phone?: string | null;
}

export interface UpdateLocationInput {
  name?: string;
  type?: LocationType;
  /** `undefined` leaves it untouched; `null` clears it. */
  address?: string | null;
  phone?: string | null;
}

const hasOrgWideAccess = (role: RequestUser['role']) =>
  role === 'SUPER_ADMIN' || hasEffectiveRole(role, OrgRole.ADMIN);

/** PostgreSQL codes that mean another transaction won the same race. */
const SERIALIZATION_PG_CODES = ['40001', '40P01'];

/**
 * `SELECT ... FOR SHARE` runs through `$queryRaw`, and Prisma reports a
 * PostgreSQL serialization failure or deadlock there as `P2010` with the
 * database code in `meta` instead of `P2034`. Map both shapes to the same
 * conflict; never retry a grant replacement on the caller's behalf.
 */
function isConcurrentAssignmentConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (['P2002', 'P2003', 'P2034'].includes(error.code)) return true;
  if (error.code !== 'P2010') return false;
  const databaseCode = (error.meta as { code?: unknown } | undefined)?.code;
  if (
    typeof databaseCode === 'string' &&
    SERIALIZATION_PG_CODES.includes(databaseCode)
  ) {
    return true;
  }
  return SERIALIZATION_PG_CODES.some((code) =>
    error.message.includes(`Code: \`${code}\``),
  );
}

/**
 * A site create or rename can only hit one unique constraint: the
 * case-insensitive `(organizationId, name)` index. `isDefault` is never written
 * by these statements, so the partial principal-site index cannot be involved.
 */
function isDuplicateSiteName(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class LocationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planLimitService: PlanLimitService,
  ) {}

  list(user: RequestUser) {
    return this.prisma.location.findMany({
      where: this.accessibleTo(user),
      select: siteFields,
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
  }

  async posContext(user: RequestUser) {
    const organizationId = this.requireOrganization(user);

    return this.prisma.$transaction(
      async (tx) => {
        // T3g: only stores charge. A warehouse has no till, so the POS never
        // lists one and the picker cannot offer one. S11/S12: only
        // operational stores are listed — an inactive site, or a
        // non-default site while the org is over its sites limit, operates
        // as inactive and never appears as a checkout site.
        const organization = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
          select: { plan: true },
        });
        const activeSiteCount = await tx.location.count({
          where: { organizationId, active: true },
        });
        const limit = siteLimitForPlan(organization.plan);
        const stores = await tx.location.findMany({
          where: {
            ...this.accessibleTo(user),
            type: LocationType.STORE,
          },
          select: siteFields,
          orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        });
        const locations = stores
          .filter((site) => isOperationalSite(site, activeSiteCount, limit))
          .map((site) => ({ ...site, operational: true }));
        // S13: the POS offers only the active registers of the checkout
        // site, so each listed store carries its own registers. The sale
        // transaction re-validates the choice; this list is a convenience.
        const registerRows =
          locations.length > 0
            ? await tx.cashRegister.findMany({
                where: {
                  organizationId,
                  locationId: { in: locations.map((site) => site.id) },
                  active: true,
                },
                select: {
                  id: true,
                  locationId: true,
                  name: true,
                  isDefault: true,
                },
                orderBy: [
                  { isDefault: 'desc' },
                  { name: 'asc' },
                  { id: 'asc' },
                ],
              })
            : [];
        const registersByLocation = new Map<string, typeof registerRows>();
        for (const register of registerRows) {
          const rows = registersByLocation.get(register.locationId) ?? [];
          rows.push(register);
          registersByLocation.set(register.locationId, rows);
        }
        const locationsWithRegisters = locations.map((site) => ({
          ...site,
          cashRegisters: (registersByLocation.get(site.id) ?? []).map(
            (register) => ({
              id: register.id,
              name: register.name,
              isDefault: register.isDefault,
            }),
          ),
        }));
        // `hasOperationalSite` answers over every accessible site (any type):
        // a cashier assigned only to non-operational sites sees no checkout
        // site at all, and the UI can say why (S11).
        const accessible = await tx.location.findMany({
          where: this.accessibleTo(user),
          select: { active: true, isDefault: true },
        });
        const hasOperationalSite = accessible.some((site) =>
          isOperationalSite(site, activeSiteCount, limit),
        );
        const principal = await tx.location.findFirst({
          where: { organizationId, isDefault: true },
          select: { id: true, type: true },
          orderBy: { id: 'asc' },
        });
        const reachable = new Set(locations.map(({ id }) => id));
        // The server nominates the principal store when the caller reaches it,
        // and the single reachable store when there is only one; otherwise the
        // cashier chooses from the list above (checkoutLocationId: null).
        // A nomination is a convenience, never a grant: the sale transaction
        // authorizes the named site again.
        const checkoutLocationId =
          principal &&
          principal.type === LocationType.STORE &&
          reachable.has(principal.id)
            ? principal.id
            : locations.length === 1
              ? locations[0].id
              : null;
        return {
          locations: locationsWithRegisters,
          checkoutLocationId,
          hasOperationalSite,
        };
      },
      // Permissions and topology must come from one snapshot, so a list and the
      // principal site it is compared against cannot disagree.
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async findAccessible(user: RequestUser, id: string) {
    const location = await this.prisma.location.findFirst({
      where: { ...this.accessibleTo(user), id },
      select: siteFields,
    });
    if (!location) throw new NotFoundException('Location not found');
    return location;
  }

  /**
   * Creates a store or warehouse in the caller's organization.
   *
   * S3: this never writes a `MembershipLocation` grant. A new site starts
   * visible to owners and administrators only (they derive access from their
   * organization role); every restricted membership keeps exactly the sites an
   * administrator assigned it.
   */
  async create(actor: RequestUser, input: CreateLocationInput) {
    const organizationId = this.requireAdmin(actor);
    let created;
    try {
      // S9/S-05: re-check the sites quota inside the write transaction,
      // under the per-organization advisory lock, so concurrent creates
      // cannot both take the last slot. The route guard already checked,
      // but two racing creates can both pass it at quota-1. B4: the
      // transaction carries the shared lock-wait budget, not Prisma's
      // 5s default.
      created = await this.prisma.$transaction(async (tx) => {
        await this.planLimitService.assertCanCreateWithinTx(
          tx,
          'locations',
          organizationId,
        );
        return tx.location.create({
          data: {
            organizationId,
            name: input.name,
            type: input.type ?? LocationType.STORE,
            // A created site is never the principal site: that one is owned by
            // provisioning and keeps the organization's default topology.
            isDefault: false,
            address: input.address ?? null,
            phone: input.phone ?? null,
          },
          select: siteFields,
        });
      }, PLAN_LIMIT_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isDuplicateSiteName(error)) {
        throw new ConflictException(DUPLICATE_NAME);
      }
      throw error;
    }
    this.planLimitService.invalidateCache('locations', organizationId);
    return created;
  }

  /** Renames a site and/or changes its type, always inside the active tenant. */
  async update(actor: RequestUser, id: string, input: UpdateLocationInput) {
    const organizationId = this.requireAdmin(actor);
    const current = await this.prisma.location.findFirst({
      where: { id, organizationId },
      select: siteFields,
    });
    if (!current) throw new NotFoundException('Location not found');

    // The principal site hosts POS checkout, so it must stay a store.
    if (current.isDefault && input.type === LocationType.WAREHOUSE) {
      throw new BadRequestException(
        'The principal site cannot become a warehouse',
      );
    }
    if (
      input.name === undefined &&
      input.type === undefined &&
      input.address === undefined &&
      input.phone === undefined
    ) {
      return current;
    }

    try {
      return await this.prisma.location.update({
        where: { id_organizationId: { id, organizationId } },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.type === undefined ? {} : { type: input.type }),
          ...(input.address === undefined ? {} : { address: input.address }),
          ...(input.phone === undefined ? {} : { phone: input.phone }),
        },
        select: siteFields,
      });
    } catch (error) {
      if (isDuplicateSiteName(error)) {
        throw new ConflictException(DUPLICATE_NAME);
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        // Deleted between the scoped read and the write.
        throw new NotFoundException('Location not found');
      }
      throw error;
    }
  }

  /**
   * S12/L11: while the organization is over its plan's sites limit, the org
   * admin chooses exactly which active sites to keep — any sites, as long
   * as the kept total fits the limit and at least one kept site is a store.
   * Every other active site becomes inactive and is marked
   * `deactivatedByPlan` so a later upgrade reactivates exactly those. The
   * choice is accepted only while over the limit, so it happens once per
   * over-limit episode. When the current default site is not kept, the
   * oldest kept store becomes the default first — the database check
   * forbids an inactive default, so the old default is demoted (still
   * active) and only paused after its replacement holds the flag. Runs
   * under the `locations` plan-limit lock, like a create.
   */
  async chooseSitesToKeep(actor: RequestUser, locationIds: string[]) {
    const organizationId = this.requireAdmin(actor);
    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.planLimitService.lockWithinTx(
          tx,
          'locations',
          organizationId,
        );
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { plan: true },
        });
        if (!organization) throw new NotFoundException('Location not found');
        const limit = siteLimitForPlan(organization.plan);

        const sites = await tx.location.findMany({
          where: { organizationId },
          select: {
            id: true,
            type: true,
            active: true,
            isDefault: true,
          },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
        });
        const activeSites = sites.filter((site) => site.active);
        // L11: the choice exists only while over the limit — once within
        // it (including right after a first choice), it is refused.
        if (limit === -1 || activeSites.length <= limit) {
          throw new BadRequestException(CHOICE_NOT_OVER_LIMIT);
        }
        // Every requested id must name an active site of this org; anything
        // else (foreign, unknown, already inactive) is the usual 404.
        for (const locationId of locationIds) {
          if (!activeSites.some((site) => site.id === locationId)) {
            throw new NotFoundException('Location not found');
          }
        }
        const keep = new Set(locationIds);
        if (keep.size > limit) {
          throw new BadRequestException(CHOICE_OVER_LIMIT);
        }
        const keptSites = activeSites.filter((site) => keep.has(site.id));
        const newDefaultCandidate = keptSites.find(
          (site) => site.type === LocationType.STORE,
        );
        if (!newDefaultCandidate) {
          throw new BadRequestException(CHOICE_REQUIRES_STORE);
        }

        const currentDefault = sites.find((site) => site.isDefault);
        if (!currentDefault || !keep.has(currentDefault.id)) {
          // Move the default before pausing the old one: demote it while
          // still active (the check constraint), promote the kept store,
          // and let the pause below retire the old default.
          if (currentDefault) {
            await tx.location.update({
              where: {
                id_organizationId: {
                  id: currentDefault.id,
                  organizationId,
                },
              },
              data: { isDefault: false },
            });
          }
          await tx.location.update({
            where: {
              id_organizationId: {
                id: newDefaultCandidate.id,
                organizationId,
              },
            },
            data: { isDefault: true, deactivatedByPlan: false },
          });
        }

        const toDeactivate = activeSites.filter((site) => !keep.has(site.id));
        if (toDeactivate.length > 0) {
          await tx.location.updateMany({
            where: {
              organizationId,
              id: { in: toDeactivate.map((site) => site.id) },
              active: true,
            },
            data: { active: false, deactivatedByPlan: true },
          });
        }
        // A kept site is operational by choice, never plan-deactivated.
        await tx.location.updateMany({
          where: { organizationId, id: { in: [...keep] }, active: true },
          data: { deactivatedByPlan: false },
        });

        const updated = await tx.location.findMany({
          where: { organizationId },
          select: siteFields,
          orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        });
        const activeSiteCount = activeSites.length - toDeactivate.length;
        return updated.map((site) => ({
          ...site,
          operational: isOperationalSite(site, activeSiteCount, limit),
        }));
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    this.planLimitService.invalidateCache('locations', organizationId);
    return result;
  }

  /**
   * Reads the access of one membership in the active organization: the explicit
   * assignment rows `replaceAssignments` owns, plus whether the role itself
   * already reaches every site. An organization-wide membership holds no rows —
   * its access comes from the role, never from an empty assignment set.
   */
  async findAssignments(actor: RequestUser, userId: string) {
    const organizationId = this.requireAdmin(actor);
    const membership = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, user: { select: { isSuperAdmin: true } } },
    });
    if (!membership) throw new NotFoundException('Membership not found');

    const grants = await this.prisma.membershipLocation.findMany({
      where: { userId, organizationId },
      select: { locationId: true },
      orderBy: [{ locationId: 'asc' }],
    });
    return {
      locationIds: grants.map(({ locationId }) => locationId),
      orgWideAccess:
        hasOrgWideAccess(membership.role) || membership.user.isSuperAdmin,
    };
  }

  async replaceAssignments(
    actor: RequestUser,
    userId: string,
    locationIds: string[],
  ) {
    if (!hasOrgWideAccess(actor.role)) {
      throw new ForbiddenException(
        'Only organization administrators can assign locations',
      );
    }
    const organizationId = this.requireOrganization(actor);
    const membershipKey = { userId, organizationId };

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Lock the target membership and its user inside this transaction.
          // A promotion in another READ COMMITTED transaction must wait here
          // instead of landing between this check and the grant delete.
          const [membership] = await tx.$queryRaw<
            { role: OrgRole; isSuperAdmin: boolean }[]
          >`
            SELECT membership."role", target."isSuperAdmin"
            FROM "OrganizationUser" AS membership
            JOIN "User" AS target ON target."id" = membership."userId"
            WHERE membership."userId" = ${userId}
              AND membership."organizationId" = ${organizationId}
            FOR SHARE OF membership, target
          `;
          if (!membership) throw new NotFoundException('Membership not found');
          if (hasOrgWideAccess(membership.role) || membership.isSuperAdmin) {
            throw new ConflictException(
              'Membership already has organization-wide location access',
            );
          }

          const count = await tx.location.count({
            where: { id: { in: locationIds }, organizationId },
          });
          if (count !== locationIds.length) {
            throw new NotFoundException('Location not found');
          }

          await tx.membershipLocation.deleteMany({ where: membershipKey });
          if (locationIds.length) {
            await tx.membershipLocation.createMany({
              data: locationIds.map((locationId) => ({
                ...membershipKey,
                locationId,
              })),
            });
          }
          return { locationIds };
        },
        // Concurrent replacements must not accidentally combine their grants.
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (isConcurrentAssignmentConflict(error)) {
        throw new ConflictException(
          'Location assignments changed concurrently',
        );
      }
      throw error;
    }
  }

  private accessibleTo(user: RequestUser): Prisma.LocationWhereInput {
    const organizationId = this.requireOrganization(user);
    return hasOrgWideAccess(user.role)
      ? { organizationId }
      : {
          organizationId,
          assignments: { some: { userId: user.userId, organizationId } },
        };
  }

  private requireAdmin(user: RequestUser): string {
    if (!hasOrgWideAccess(user.role)) {
      throw new ForbiddenException(
        'Only organization administrators can manage locations',
      );
    }
    return this.requireOrganization(user);
  }

  private requireOrganization(user: RequestUser): string {
    if (!user.organizationId) {
      throw new ForbiddenException('Organization scope required');
    }
    return user.organizationId;
  }
}
