import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { ExtractJwt } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';
import { ACCESS_SESSION_CLAIM } from './auth.constants';

/**
 * Access-token claims this guard reads. `sessionId` is the refresh-token
 * family the token was minted for (spec S1); it is optional in the type only
 * so that a token minted before the claim existed is a refusal this guard can
 * explain, never a crash.
 */
type AccessTokenPayload = {
  sub: string;
  email: string;
  tokenVersion: number;
  organizationId: string | null;
  role: string;
  [ACCESS_SESSION_CLAIM]?: string;
};

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: AccessTokenPayload) {
    const sessionId = payload[ACCESS_SESSION_CLAIM];

    // Fail closed for tokens minted before access tokens carried a session
    // claim (spec S1 rollout). Their remaining life is at most one access TTL,
    // and the client's documented 401 path rotates the refresh cookie into a
    // newly bound pair, so no unchecked compatibility window is left open:
    // accepting them without a family check would keep a logged-out session
    // authorized for the rest of its 30 minutes.
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new UnauthorizedException(
        'Invalid token: missing session claim. Please log in again.',
      );
    }

    const [user, liveSession] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: payload.sub },
      }),
      this.sessionFamilyIsLive(payload.sub, sessionId),
    ]);

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    if (user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedException('Token revoked');
    }

    // Spec S1: the access token is only as alive as the session family that
    // minted it. Logout and the explicit revocations close one family, so they
    // end exactly this session's access token; rotation keeps the family, so a
    // tab that rotated a moment ago stays authorized.
    if (!liveSession) {
      throw new UnauthorizedException('Token revoked: session has ended');
    }

    // Reject legacy tokens without organizationId (non-SuperAdmin)
    if (
      !payload.organizationId &&
      !(user.isSuperAdmin || payload.role === 'SUPER_ADMIN')
    ) {
      throw new UnauthorizedException(
        'Invalid token: missing organization scope. Please log in again.',
      );
    }

    // SuperAdmin bypass
    if (user.isSuperAdmin || payload.role === 'SUPER_ADMIN') {
      return {
        userId: payload.sub,
        email: payload.email,
        organizationId: payload.organizationId ?? undefined,
        role: 'SUPER_ADMIN' as const,
        tokenVersion: payload.tokenVersion,
        isSuperAdmin: true,
      };
    }

    const orgUser = await this.prisma.organizationUser.findFirst({
      where: {
        userId: user.id,
        organizationId: payload.organizationId ?? undefined,
      },
    });

    if (!orgUser) {
      throw new UnauthorizedException('Organization membership not found');
    }

    // Fetch organization status for status guard
    const organization = await this.prisma.organization.findUnique({
      where: { id: orgUser.organizationId },
      select: { status: true },
    });

    return {
      userId: payload.sub,
      email: payload.email,
      organizationId: orgUser.organizationId,
      role: orgUser.role,
      tokenVersion: payload.tokenVersion,
      isSuperAdmin: false,
      orgStatus: organization?.status,
    };
  }

  /**
   * Does the family still have a row that can mint this session's next token?
   * One indexed lookup on `RefreshToken.familyId` (the session family) bound
   * to the token's own user, so a family id can never validate another user's
   * token. `revokedAt: null` is the liveness signal logout and the explicit
   * revocations write; a missing `sub` yields null instead of a query with an
   * undefined key, keeping the existing 'User not found' refusal.
   */
  private sessionFamilyIsLive(
    userId: string,
    sessionId: string,
  ): Promise<{ id: string } | null> {
    if (typeof userId !== 'string' || userId.length === 0) {
      return Promise.resolve(null);
    }

    return this.prisma.refreshToken.findFirst({
      where: {
        familyId: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
  }
}
