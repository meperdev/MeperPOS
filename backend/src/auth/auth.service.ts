import {
  Injectable,
  Optional,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { BCRYPT_ROUNDS } from '../common/constants/security.constants';
import {
  LoginDto,
  RegisterDto,
  UpdateProfileDto,
  ChangePasswordDto,
} from './dto/auth.dto';
import { OrgRole, OrgStatus, Prisma } from '@prisma/client';
import {
  ACCESS_SESSION_CLAIM,
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_REUSE_GRACE_MS,
} from './auth.constants';

/** The delegates a rotation needs, so it can run inside its own transaction. */
type AuthTransactionClient = Pick<
  Prisma.TransactionClient,
  'refreshToken' | 'organization' | 'organizationUser'
>;

/** One refresh-token row and the user facts rotation revalidates under lock. */
type RotationRow = Prisma.RefreshTokenGetPayload<{ include: { user: true } }>;

/** Domain-separated HMAC context for the rotation hand-off derivation. */
const HANDOFF = 'meperpos:auth:refresh-handoff:1:';

/**
 * The narrow observation of the presented token made before the lock: enough
 * to name the row, its owner and raw, never enough to decide with.
 */
type PresentedToken = {
  id: string;
  userId: string;
  raw: string;
};

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  async register(registerDto: RegisterDto) {
    const { email, password, name } = registerDto;

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('User already exists');
    }

    const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);

    const user = await this.prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        name,
      },
    });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password: _password, ...result } = user;
    return result;
  }

  async login(loginDto: LoginDto, ipAddress?: string, userAgent?: string) {
    const { email, password, organizationId } = loginDto;

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // SuperAdmin bypass
    if (user.isSuperAdmin) {
      return this.generateTokenPair(
        user,
        { organizationId: null, role: 'SUPER_ADMIN' as const },
        ipAddress,
        userAgent,
      );
    }

    // If organizationId is explicitly provided, validate membership directly
    if (organizationId) {
      const orgUser = await this.prisma.organizationUser.findFirst({
        where: {
          userId: user.id,
          organizationId,
        },
      });

      if (!orgUser) {
        throw new UnauthorizedException('Organization membership not found');
      }

      const org = await this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { status: true },
      });

      if (org?.status === OrgStatus.SUSPENDED) {
        throw new UnauthorizedException('Organization is suspended');
      }

      return this.generateTokenPair(user, orgUser, ipAddress, userAgent);
    }

    // No organizationId provided — count user's organizations
    const userOrgs = await this.prisma.organizationUser.findMany({
      where: { userId: user.id },
      orderBy: { joinedAt: 'asc' },
      include: {
        organization: {
          select: { id: true, name: true, plan: true, status: true },
        },
      },
    });

    if (userOrgs.length === 0) {
      throw new UnauthorizedException('User has no organizations');
    }

    if (userOrgs.length === 1) {
      const orgUser = userOrgs[0];

      if (orgUser.organization.status === OrgStatus.SUSPENDED) {
        throw new UnauthorizedException('Organization is suspended');
      }

      return this.generateTokenPair(
        user,
        {
          organizationId: orgUser.organizationId,
          role: orgUser.role,
          isPrimaryOwner: orgUser.isPrimaryOwner,
        },
        ipAddress,
        userAgent,
      );
    }

    // 2+ organizations — require selection
    const preAuthToken = this.jwtService.sign(
      {
        sub: user.id,
        email: user.email,
        type: 'pre-auth',
      },
      { expiresIn: '5m' },
    );

    return {
      requiresOrganizationSelection: true,
      preAuthToken,
      organizations: userOrgs.map((uo) => ({
        id: uo.organizationId,
        name: uo.organization.name,
        role: uo.role,
        plan: uo.organization.plan,
      })),
    };
  }

  async selectOrganization(preAuthToken: string, organizationId: string) {
    let payload: { sub: string; email: string; type: string };

    try {
      payload = this.jwtService.verify(preAuthToken);
    } catch {
      throw new UnauthorizedException('Invalid pre-authentication token');
    }

    if (payload.type !== 'pre-auth') {
      throw new UnauthorizedException('Invalid pre-authentication token');
    }

    const userId = payload.sub;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    const orgUser = await this.prisma.organizationUser.findFirst({
      where: {
        userId,
        organizationId,
      },
    });

    if (!orgUser) {
      throw new UnauthorizedException('Organization membership not found');
    }

    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { status: true, name: true, plan: true },
    });

    if (!org) {
      throw new UnauthorizedException('Organization not found');
    }

    if (org.status === OrgStatus.SUSPENDED) {
      throw new ForbiddenException('Organization is suspended');
    }

    return this.generateTokenPair(user, orgUser);
  }

  private async generateTokenPair(
    user: {
      id: string;
      email: string;
      name: string;
      tokenVersion: number;
    },
    orgUser: {
      organizationId: string | null;
      role: OrgRole | 'SUPER_ADMIN';
      /** The membership's flag; absent (SUPER_ADMIN, no membership) is false. */
      isPrimaryOwner?: boolean;
    },
    ipAddress?: string,
    userAgent?: string,
    /**
     * Rotation runs inside its own transaction and reuses that transaction's
     * delegates, so claiming the predecessor and creating the successor either
     * both commit or neither does. Anything else (login, organization switch,
     * password change) creates its rows directly and starts a NEW family.
     * `rotateFrom` derives the successor bearer; `reissue` replays one, and
     * both must pass the family the access claim will name.
     */
    session: {
      client?: AuthTransactionClient;
      familyId?: string;
      rotateFrom?: string;
      reissue?: boolean;
    } = {},
  ) {
    const client = session.client ?? this.prisma;

    // Rotation keeps the family; a new session gets its own.
    const familyId = session.familyId ?? crypto.randomUUID();

    const payload = {
      sub: user.id,
      email: user.email,
      organizationId: orgUser.organizationId,
      role: orgUser.role,
      tokenVersion: user.tokenVersion,
      [ACCESS_SESSION_CLAIM]: familyId,
    };

    const accessToken = this.jwtService.sign(payload, {
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    });

    const rawRefreshToken = session.rotateFrom
      ? this.deriveSuccessorRefreshToken(session.rotateFrom)
      : crypto.randomBytes(40).toString('hex');
    const refreshTokenHash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    const successorRow = {
      userId: user.id,
      token: refreshTokenHash,
      organizationId: orgUser.organizationId,
      familyId,
      expiresAt,
      ipAddress: ipAddress ?? null,
      userAgent: userAgent ?? null,
    };

    if (!session.reissue) {
      await client.refreshToken.create({ data: successorRow });
    }

    // The browser needs the organization facts the bell, the billing banner and
    // the status interceptor read. Only `/auth/profile` used to return them, so a
    // fresh login or an organization switch left the client without an
    // organization until a full reload.
    const organization = orgUser.organizationId
      ? await client.organization.findUnique({
          where: { id: orgUser.organizationId },
          select: {
            id: true,
            plan: true,
            status: true,
            trialEndsAt: true,
            billingStatus: true,
          },
        })
      : null;

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        organizationId: orgUser.organizationId,
        role: orgUser.role,
        isPrimaryOwner: orgUser.isPrimaryOwner === true,
        organization,
      },
    };
  }

  async refresh(rawRefreshToken: string) {
    const tokenHash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    // Identify the lock owner only. Eligibility is decided under the lock.
    const presented = await this.prisma.refreshToken.findUnique({
      where: { token: tokenHash },
      select: { id: true, userId: true },
    });

    if (!presented) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return this.rotateRefreshSession({ ...presented, raw: rawRefreshToken });
  }

  /** Successor bearer of a presented token; a missing key fails closed. */
  private deriveSuccessorRefreshToken(presentedRaw: string): string {
    const secret =
      this.configService?.get<string>('JWT_SECRET') ?? process.env.JWT_SECRET;
    if (!secret) {
      throw new Error('JWT_SECRET is required to rotate');
    }
    const mac = crypto.createHmac('sha512', secret);
    return mac.update(`${HANDOFF}${presentedRaw}`).digest('hex').slice(0, 80);
  }

  /**
   * Rotates the presented refresh-token row and issues its replacement inside
   * one `ReadCommitted` transaction holding the user's session lock.
   *
   * Re-read the presented row before deciding grace, so a committed logout
   * wins. Concurrent tabs serialize on this lock: grace re-signs the exact
   * successor of the presented row instead of claiming a rival.
   */
  private async rotateRefreshSession(presented: PresentedToken) {
    const now = new Date();
    return this.prisma.$transaction(
      async (tx) => {
        await this.lockSessionWriter(tx, presented.userId);

        const current = await tx.refreshToken.findUnique({
          where: { id: presented.id },
          include: { user: true },
        });

        if (!current) {
          throw new UnauthorizedException('Invalid refresh token');
        }

        if (current.revokedAt) {
          // Only rotation with a verifiable family qualifies for grace.
          if (current.revocationCause !== 'rotated' || !current.familyId) {
            throw new UnauthorizedException('Refresh token revoked');
          }

          if (
            current.expiresAt <= now ||
            now.getTime() - current.revokedAt.getTime() > REFRESH_REUSE_GRACE_MS
          ) {
            throw new UnauthorizedException('Refresh token revoked');
          }

          // Re-sign the EXACT successor of this raw; nothing is written.
          const successor = await tx.refreshToken.findUnique({
            where: {
              token: crypto
                .createHash('sha256')
                .update(this.deriveSuccessorRefreshToken(presented.raw))
                .digest('hex'),
              userId: current.userId,
              familyId: current.familyId,
              organizationId: current.organizationId,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            include: { user: true },
          });

          if (!successor || !successor.user.active) {
            throw new UnauthorizedException('Refresh token revoked');
          }

          return this.generateTokenPair(
            successor.user,
            await this.resolveRotationOrganization(tx, successor),
            undefined,
            undefined,
            {
              client: tx,
              familyId: current.familyId,
              rotateFrom: presented.raw,
              reissue: true,
            },
          );
        }

        return this.claimAndIssue(tx, current, presented.raw);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  /**
   * Conditionally claims one active row and creates its successor with the
   * caller's transaction delegates: `id + revokedAt: null` matches nothing
   * once another writer revoked the row (zero means no credentials), and a
   * failed create rolls the claim back.
   */
  private async claimAndIssue(
    tx: AuthTransactionClient,
    refreshToken: RotationRow,
    presentedRaw: string,
  ) {
    if (refreshToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh token expired');
    }

    if (!refreshToken.user.active) {
      throw new UnauthorizedException('User inactive');
    }

    const orgUser = await this.resolveRotationOrganization(tx, refreshToken);

    const familyId = refreshToken.familyId ?? refreshToken.id;
    const claimed = await tx.refreshToken.updateMany({
      where: { id: refreshToken.id, revokedAt: null },
      // Bind the resolved org to the predecessor so a legacy/null row and the
      // successor it just produced agree on one exact session context.
      data: {
        revokedAt: new Date(),
        revocationCause: 'rotated',
        familyId,
        organizationId: orgUser.organizationId,
      },
    });

    if (claimed.count === 0) {
      throw new UnauthorizedException('Refresh token revoked');
    }

    return this.generateTokenPair(
      refreshToken.user,
      orgUser,
      undefined,
      undefined,
      { client: tx, familyId, rotateFrom: presentedRaw },
    );
  }

  /**
   * Serializes every writer of one user's refresh sessions with a transaction
   * advisory lock: rotation, logout and organization revocation take the same
   * key. Organization revocation locks the distinct users with live rows of
   * that organization in stable order before revoking the rows, so it never
   * races a rotation into resurrecting a session closed by a suspension. The
   * advisory key takes no row and no table. `hashtextextended(text, 0)` is
   * deterministic inside a database, and the statement selects a constant
   * instead of decoding the function's void result.
   */
  private async lockSessionWriter(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`meperpos:auth:refresh:${userId}`}, 0))`;
  }

  /**
   * Resolves the organization context of the row being rotated (design D3.1):
   * rows issued after the org-binding migration carry the session's selected
   * org, so a refresh cannot silently flip a multi-org user back to their
   * first-joined organization. Legacy/null rows fall back to the first-joined
   * membership. Every read runs under the session lock.
   */
  private async resolveRotationOrganization(
    tx: AuthTransactionClient,
    refreshToken: RotationRow,
  ): Promise<{
    organizationId: string | null;
    role: OrgRole | 'SUPER_ADMIN';
    isPrimaryOwner?: boolean;
  }> {
    // SuperAdmin bypass
    if (refreshToken.user.isSuperAdmin) {
      return { organizationId: null, role: 'SUPER_ADMIN' as const };
    }

    const orgUser =
      refreshToken.organizationId !== null
        ? await tx.organizationUser.findFirst({
            where: {
              userId: refreshToken.user.id,
              organizationId: refreshToken.organizationId,
            },
          })
        : await tx.organizationUser.findFirst({
            where: { userId: refreshToken.user.id },
            orderBy: { joinedAt: 'asc' },
          });

    if (!orgUser) {
      throw new UnauthorizedException(
        refreshToken.organizationId !== null
          ? 'Organization membership not found'
          : 'User has no organizations',
      );
    }

    // Revalidate organization status for the resolved org
    const org = await tx.organization.findUnique({
      where: { id: orgUser.organizationId },
      select: { status: true },
    });

    if (org?.status === OrgStatus.SUSPENDED) {
      throw new UnauthorizedException('Organization is suspended');
    }

    return orgUser;
  }

  /**
   * Ends the session the presented refresh token belongs to (POST /auth/logout).
   *
   * Takes the same user-scoped session lock as rotation and re-reads the row
   * under it, so a logout that commits first makes an in-flight rotation
   * reject, and a logout that arrives after a rotation still finds the
   * successor and closes it. Earlier rotated rows of the same family are
   * marked as logged out, so tab grace cannot refill the closed session
   * through another live one.
   *
   * Closing the family also revokes its access JWTs: JwtStrategy requires
   * a live refresh row in the named family. Other sessions are untouched.
   *
   * Idempotent: unknown or already-ended tokens resolve without error so logout
   * never fails for the client.
   */
  async logout(rawRefreshToken?: string | null): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const tokenHash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    const presented = await this.prisma.refreshToken.findUnique({
      where: { token: tokenHash },
      select: { id: true, userId: true },
    });

    if (!presented) {
      return;
    }

    await this.prisma.$transaction(
      async (tx) => {
        await this.lockSessionWriter(tx, presented.userId);

        const current = await tx.refreshToken.findUnique({
          where: { id: presented.id },
          select: {
            id: true,
            familyId: true,
            revokedAt: true,
            revocationCause: true,
          },
        });

        if (!current) {
          return;
        }

        if (!current.familyId) {
          // A pre-family row cannot prove which rows came after it. Close only
          // this exact entry point: revoke it if it is still active, or stop a
          // rotation-revoked row from refilling through the grace, keeping the
          // timestamp that revocation already recorded.
          if (!current.revokedAt) {
            await tx.refreshToken.updateMany({
              where: { id: current.id, revokedAt: null },
              data: { revokedAt: new Date(), revocationCause: 'logout' },
            });
          } else if (current.revocationCause === 'rotated') {
            await tx.refreshToken.updateMany({
              where: { id: current.id, revocationCause: 'rotated' },
              data: { revocationCause: 'logout' },
            });
          }
          return;
        }

        await tx.refreshToken.updateMany({
          where: { familyId: current.familyId, revokedAt: null },
          data: { revokedAt: new Date(), revocationCause: 'logout' },
        });

        await tx.refreshToken.updateMany({
          where: {
            familyId: current.familyId,
            revokedAt: { not: null },
            revocationCause: 'rotated',
          },
          data: { revocationCause: 'logout' },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async revokeUserTokens(userId: string) {
    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });

    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revocationCause: 'revoke-all' },
    });

    return updatedUser;
  }

  async validateUser(userId: string, organizationId: string | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password: _password, ...result } = user;

    if (user.isSuperAdmin) {
      return {
        ...result,
        role: 'SUPER_ADMIN',
        isSuperAdmin: true,
        isPrimaryOwner: false,
      };
    }

    if (!organizationId) {
      throw new UnauthorizedException('Organization membership not found');
    }

    const orgUser = await this.prisma.organizationUser.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      include: {
        organization: {
          select: {
            id: true,
            plan: true,
            status: true,
            trialEndsAt: true,
            billingStatus: true,
          },
        },
      },
    });

    if (!orgUser) {
      throw new UnauthorizedException('Organization membership not found');
    }

    // S9: the role column only holds current enum values, so no legacy mapping
    // is needed — every membership already reads as ADMIN, CASHIER or
    // INVENTORY_USER.
    const role = orgUser.role;

    return {
      ...result,
      role,
      organizationId: orgUser.organizationId,
      organization: orgUser.organization,
      isSuperAdmin: false,
      // Only the primary owner may create admins; the team screen reads this.
      isPrimaryOwner: orgUser.isPrimaryOwner,
    };
  }

  /**
   * Revokes the live sessions scoped to one organization inside the caller's
   * transaction, so the suspension and its revocation commit or roll back
   * together. Only rows bound to the organization are closed: a member's
   * session in another organization stays alive, and the account-wide
   * tokenVersion is never advanced here. Locking the distinct live-session
   * owners in stable order first serializes this revocation with rotation and
   * logout for every affected user.
   */
  async revokeOrganizationTokens(
    organizationId: string,
    tx: Prisma.TransactionClient,
  ) {
    const liveOwners = await tx.refreshToken.findMany({
      where: { organizationId, revokedAt: null },
      select: { userId: true },
      distinct: ['userId'],
      orderBy: { userId: 'asc' },
    });

    for (const { userId } of liveOwners) {
      await this.lockSessionWriter(tx, userId);
    }

    await tx.refreshToken.updateMany({
      where: { organizationId, revokedAt: null },
      data: { revokedAt: new Date(), revocationCause: 'revoke-all' },
    });
  }

  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    const { name, email } = updateProfileDto;

    if (email) {
      const existingUser = await this.prisma.user.findFirst({
        where: {
          email,
          NOT: { id: userId },
        },
      });

      if (existingUser) {
        throw new ConflictException('Email already in use');
      }
    }

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(name && { name }),
        ...(email && { email }),
      },
    });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password: _password, ...result } = user;
    return result;
  }

  /**
   * Changes the password and revokes EVERY existing session (tokenVersion
   * bump + refresh-token revocation), then re-issues a token pair for the
   * calling session only — the same guarantee as the admin reset flow, so
   * a stolen refresh token cannot outlive the old password. The session
   * context (org/role) is only used to decide which pair to re-issue; the
   * membership is re-derived from the database, never from the claim.
   */
  async changePassword(
    userId: string,
    changePasswordDto: ChangePasswordDto,
    session?: { organizationId: string | null; role?: OrgRole | 'SUPER_ADMIN' },
    ipAddress?: string,
    userAgent?: string,
  ) {
    const { currentPassword, newPassword } = changePasswordDto;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    const isPasswordValid = await bcrypt.compare(
      currentPassword,
      user.password,
    );

    if (!isPasswordValid) {
      throw new BadRequestException('Current password is incorrect');
    }

    const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    // Kill every session (not just this one): revokeUserTokens bumps the
    // tokenVersion — invalidating all outstanding access JWTs — and revokes
    // every active refresh row. Its return value carries the bumped
    // tokenVersion, which is exactly what the re-issued pair needs.
    const updatedUser = await this.revokeUserTokens(userId);

    // Re-issue the caller's own session so the legitimate user stays signed
    // in while every other session dies (same pattern as login/selectOrg).
    if (updatedUser.isSuperAdmin || session?.role === 'SUPER_ADMIN') {
      const superAdminPair = await this.generateTokenPair(
        updatedUser,
        { organizationId: null, role: 'SUPER_ADMIN' as const },
        ipAddress,
        userAgent,
      );
      return { ...superAdminPair, message: 'Password changed successfully' };
    }

    if (session?.organizationId) {
      // DB truth, not the claim: the caller must still be a member of the
      // organization for its org/role pair to be embedded in the new token.
      const orgUser = await this.prisma.organizationUser.findFirst({
        where: {
          userId,
          organizationId: session.organizationId,
        },
      });

      if (orgUser) {
        const orgPair = await this.generateTokenPair(
          updatedUser,
          {
            organizationId: orgUser.organizationId,
            role: orgUser.role,
            isPrimaryOwner: orgUser.isPrimaryOwner,
          },
          ipAddress,
          userAgent,
        );
        return { ...orgPair, message: 'Password changed successfully' };
      }
    }

    // No org context to re-issue for (or the membership no longer exists):
    // return without tokens; the client re-authenticates on the next 401.
    return { message: 'Password changed successfully' };
  }

  async getUserOrganizations(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    const userOrgs = await this.prisma.organizationUser.findMany({
      where: { userId },
      orderBy: { joinedAt: 'asc' },
      include: { organization: true },
    });

    return {
      organizations: userOrgs.map((uo) => ({
        id: uo.organizationId,
        name: uo.organization.name,
        role: uo.role,
        plan: uo.organization.plan,
        status: uo.organization.status,
      })),
    };
  }

  async selectOrg(userId: string, organizationId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('User not found or inactive');
    }

    const orgUser = await this.prisma.organizationUser.findFirst({
      where: {
        userId,
        organizationId,
      },
    });

    if (!orgUser) {
      throw new UnauthorizedException('Organization membership not found');
    }

    // Check organization status
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { status: true },
    });

    if (org?.status === OrgStatus.SUSPENDED) {
      throw new UnauthorizedException('Organization is suspended');
    }

    const updatedUser = await this.revokeUserTokens(userId);

    return this.generateTokenPair(updatedUser, orgUser);
  }
}
