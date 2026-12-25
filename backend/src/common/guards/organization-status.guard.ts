import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/**
 * Route metadata that keeps one handler reachable for an organization whose
 * subscription is `PAST_DUE` or `SUSPENDED`.
 *
 * Reserved for what belongs to the caller and not to the tenant: its own
 * credential (blocking a password change would close the person's only
 * self-service recovery path for as long as the billing dispute lasts) and its
 * own reading state (which notices it has read). It
 * exempts nothing else — authentication (`JwtAuthGuard`), roles and the request
 * pipeline stay exactly as they are, and every other route keeps failing with
 * the status message. It is deliberately handler-only: a controller-wide
 * exemption would let a whole module grow past its scope.
 */
export const RESTRICTED_ORGANIZATION_WRITE_EXEMPT =
  'restrictedOrganizationWriteExempt';

/** Marks one handler as exempt from the subscription-status write boundary. */
export const AllowWhileOrganizationRestricted = (): MethodDecorator =>
  SetMetadata(RESTRICTED_ORGANIZATION_WRITE_EXEMPT, true);

@Injectable()
export class OrganizationStatusGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    // SuperAdmin bypass
    if (user?.isSuperAdmin || user?.role === 'SUPER_ADMIN') {
      return true;
    }

    const orgStatus = user?.orgStatus;

    if (!orgStatus) {
      return true;
    }

    if (orgStatus === 'SUSPENDED' || orgStatus === 'PAST_DUE') {
      const method = request.method;

      // Reading stays available so the tenant can see its own billing state.
      if (method === 'GET' || method === 'HEAD') {
        return true;
      }

      if (this.isExemptFromStatus(context)) {
        return true;
      }

      throw new ForbiddenException({
        message:
          orgStatus === 'PAST_DUE'
            ? 'Organization is past due. Write operations are disabled until the payment is settled.'
            : 'Organization is suspended. Write operations are disabled.',
        status: orgStatus,
      });
    }

    return true;
  }

  /**
   * Reads the exemption from the exact route handler, which is the only way a
   * write survives a restricted subscription. Absent metadata means the request
   * is treated exactly as before.
   */
  private isExemptFromStatus(context: ExecutionContext): boolean {
    return (
      this.reflector.get<boolean>(
        RESTRICTED_ORGANIZATION_WRITE_EXEMPT,
        context.getHandler(),
      ) === true
    );
  }
}
