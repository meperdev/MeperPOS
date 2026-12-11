import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  LocationType,
  OrgRole,
  type PlanType,
  type Prisma,
} from '@prisma/client';
import type { RequestUser } from '../common/interfaces/request-user.interface';
import { hasEffectiveRole } from '../common/guards/role-hierarchy';
import { PLAN_LIMITS } from '../plan-limits/plan-limits.constants';

/** User-facing refusal when a caller needs a store and named a warehouse. */
export const WAREHOUSE_IS_NOT_A_STORE =
  'La sede seleccionada es una bodega: solo una sucursal puede ser el origen de una venta o una financiación';

export interface WritableSiteOptions {
  /**
   * POS money paths only: a sale or a financing originates at a store, because
   * a warehouse has no till. Receipts, transfers and inventory edits accept
   * either type. The rule is checked on the same locked read that authorizes
   * the site, so it cannot race a type change.
   */
  requireStore?: boolean;
  /**
   * Stock leaving a site (a transfer dispatch, or a cancellation returning
   * stock to its origin) may come from a non-operational site: S11 allows
   * extracting stock from an inactive site. Every other write requires the
   * site to be operational.
   */
  allowNonOperational?: boolean;
}

/** User-facing refusal when a caller names a site that cannot operate. */
export const SITE_NOT_OPERATIONAL = 'La sede seleccionada no está operativa';

/**
 * The one operational-site predicate (S11/S12), computed at runtime with no
 * data rewrite: a site operates when it is active AND (the organization is
 * within its sites limit OR the site is the default). Over the limit, only
 * the default operates until the org admin chooses which sites to keep.
 */
export function isOperationalSite(
  site: { active: boolean; isDefault: boolean },
  activeSiteCount: number,
  siteLimit: number,
): boolean {
  if (!site.active) return false;
  if (siteLimit === -1) return true;
  return site.isDefault || activeSiteCount <= siteLimit;
}

/** Throws the shared 400 when `site` is not operational. */
export function assertSiteOperational(
  site: { active: boolean; isDefault: boolean },
  activeSiteCount: number,
  siteLimit: number,
): void {
  if (!isOperationalSite(site, activeSiteCount, siteLimit)) {
    throw new BadRequestException(SITE_NOT_OPERATIONAL);
  }
}

/** The sites limit for an organization's plan (-1 = unlimited). */
export function siteLimitForPlan(plan: PlanType): number {
  return PLAN_LIMITS[plan]?.maxLocations ?? -1;
}

/**
 * Asserts the operational predicate for a site already read inside `tx`:
 * reads the organization's plan and fresh active-site count on the same
 * transaction client, never the plan-limit cache.
 */
export async function assertOperationalSiteWithin(
  tx: Prisma.TransactionClient,
  organizationId: string,
  site: { active: boolean; isDefault: boolean },
): Promise<void> {
  if (site.isDefault) {
    // The default site operates even over the limit (S12), and the database
    // check guarantees it is active.
    assertSiteOperational(site, 0, -1);
    return;
  }
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { plan: true },
  });
  if (!organization) throw new NotFoundException('Location not found');
  const activeSiteCount = await tx.location.count({
    where: { organizationId, active: true },
  });
  assertSiteOperational(
    site,
    activeSiteCount,
    siteLimitForPlan(organization.plan),
  );
}

/**
 * Check the exact site inside the inventory transaction, before acquiring any
 * sequence or stock locks. Keep the authorization rows locked through commit.
 * Transaction failures propagate so the caller can handle the whole operation.
 */
export async function resolveWritableSiteWithin(
  tx: Prisma.TransactionClient,
  actor: RequestUser,
  requestedLocationId: string,
  options: WritableSiteOptions = {},
): Promise<{ organizationId: string; locationId: string }> {
  const { organizationId, userId } = actor;
  if (!organizationId) {
    throw new ForbiddenException('Organization scope required');
  }

  // Lock the parent before its children to order against organization deletion.
  const [organization] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Organization" WHERE "id" = ${organizationId}
    FOR KEY SHARE
  `;
  if (!organization) throw new NotFoundException('Location not found');

  const [user] = await tx.$queryRaw<
    { active: boolean; tokenVersion: number; isSuperAdmin: boolean }[]
  >`
    SELECT "active", "tokenVersion", "isSuperAdmin"
    FROM "User" WHERE "id" = ${userId}
    FOR SHARE
  `;
  const platform = actor.role === 'SUPER_ADMIN';
  if (
    !user?.active ||
    user.tokenVersion !== actor.tokenVersion ||
    user.isSuperAdmin !== platform ||
    actor.isSuperAdmin !== platform
  ) {
    throw new ForbiddenException('Location authorization changed');
  }

  if (!platform) {
    const [membership] = await tx.$queryRaw<{ role: OrgRole }[]>`
      SELECT "role" FROM "OrganizationUser"
      WHERE "userId" = ${userId} AND "organizationId" = ${organizationId}
      FOR SHARE
    `;
    // The route was checked with the session role. Require a fresh request if
    // that role changed, even if the new role could access the same location.
    if (membership?.role !== actor.role) {
      throw new ForbiddenException('Location authorization changed');
    }
  }

  const hasOrgWideAccess =
    platform || hasEffectiveRole(actor.role, OrgRole.ADMIN);
  const [location] = hasOrgWideAccess
    ? await tx.$queryRaw<
        {
          id: string;
          type: LocationType;
          active: boolean;
          isDefault: boolean;
        }[]
      >`
        SELECT "id", "type", "active", "isDefault" FROM "Location"
        WHERE "id" = ${requestedLocationId} AND "organizationId" = ${organizationId}
        FOR SHARE
      `
    : await tx.$queryRaw<
        {
          id: string;
          type: LocationType;
          active: boolean;
          isDefault: boolean;
        }[]
      >`
        SELECT site."id", site."type", site."active", site."isDefault"
        FROM "Location" AS site
        JOIN "MembershipLocation" AS assignment
          ON assignment."locationId" = site."id"
          AND assignment."organizationId" = site."organizationId"
        WHERE site."id" = ${requestedLocationId}
          AND site."organizationId" = ${organizationId}
          AND assignment."userId" = ${userId}
        FOR SHARE OF site, assignment
      `;
  if (!location) throw new NotFoundException('Location not found');
  if (options.requireStore && location.type !== LocationType.STORE) {
    throw new BadRequestException(WAREHOUSE_IS_NOT_A_STORE);
  }
  if (!options.allowNonOperational) {
    await assertOperationalSiteWithin(tx, organizationId, location);
  }
  return { organizationId, locationId: location.id };
}
