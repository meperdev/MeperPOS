import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { OrgStatus } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../app.module';
import { configureApp } from '../app-configuration';
import { PrismaService } from '../prisma/prisma.service';
import { asSessionPair, findCookie } from '../testing/auth-session';
import { AdminService } from '../admin/admin.service';
import { AuthService } from './auth.service';
import { ACCESS_TOKEN_TTL_SECONDS } from './auth.constants';
import { CSRF_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from './cookies.helper';

/**
 * Session-scoped access revocation (medios round 1, spec S1).
 *
 * The bug: POST /api/auth/logout revoked the refresh-token family but left the
 * already-issued access JWT valid for its full 30-minute lifetime, so a
 * logged-out session kept reading the API. The rule: an access token is bound
 * to the refresh-token family of the session that minted it, and the guard
 * fails closed once that family has no live row — without touching any other
 * session of the same user.
 *
 * Every assertion below crosses the real HTTP boundary of the booted
 * AppModule (JwtAuthGuard → JwtStrategy → controller), against isolated rows
 * created for this suite only.
 */
describe('Auth access token — session-scoped revocation (S1)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let authService: AuthService;
  let jwtService: JwtService;
  let orgAId: string;
  let orgBId: string;
  let singleUserId: string;
  let singleEmail: string;
  let multiUserId: string;
  let multiEmail: string;
  let superAdminEmail: string;

  const password = 'Session-Revocation-Pass-123!';
  const unique = `session-revocation-${Date.now()}`;

  /** The access token of an HTTP auth response (login/refresh/select-org). */
  function bodyAccessToken(response: { body: unknown }): string {
    const body = response.body as { accessToken?: unknown };
    expect(typeof body.accessToken).toBe('string');
    return body.accessToken as string;
  }

  /** One Set-Cookie entry split into its `name=value` pair and raw value. */
  function readCookie(
    header: unknown,
    name: string,
  ): { pair: string; value: string } {
    const raw = findCookie(header, name);
    expect(raw).toBeDefined();
    const pair = (raw as string).split(';')[0];
    return { pair, value: pair.slice(name.length + 1) };
  }

  /** GET /api/auth/profile with a Bearer access token (the guarded surface). */
  function profile(accessToken: string) {
    return request(app.getHttpServer())
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${accessToken}`);
  }

  /**
   * Logout through the public endpoint, authenticated by the Bearer skip of
   * the CSRF guard so the refresh token travels in its documented body field
   * instead of the browser cookie jar.
   */
  function logout(refreshToken: string) {
    return request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Authorization', 'Bearer session-revocation-spec')
      .send({ refreshToken });
  }

  function refresh(refreshToken: string) {
    return request(app.getHttpServer())
      .post('/api/auth/refresh')
      .set('Authorization', 'Bearer session-revocation-spec')
      .send({ refreshToken });
  }

  /** A real login issuing a fresh session pair pinned to one organization. */
  function loginInOrganization(email: string, organizationId: string) {
    return authService
      .login({ email, password, organizationId })
      .then(asSessionPair);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    authService = app.get(AuthService);
    jwtService = app.get(JwtService);

    const hashed = await bcrypt.hash(password, 4);

    const [orgA, orgB] = await Promise.all([
      prisma.organization.create({
        data: {
          name: `${unique} Org A`,
          slug: `${unique}-org-a`,
          plan: 'BASIC',
          active: true,
        },
      }),
      prisma.organization.create({
        data: {
          name: `${unique} Org B`,
          slug: `${unique}-org-b`,
          plan: 'BASIC',
          active: true,
        },
      }),
    ]);
    orgAId = orgA.id;
    orgBId = orgB.id;

    const [single, multi, superAdmin] = await Promise.all([
      prisma.user.create({
        data: {
          email: `${unique}-single@example.com`,
          password: hashed,
          name: 'Single Org Cashier',
          organizationUsers: {
            create: { organizationId: orgAId, role: 'CASHIER' },
          },
        },
      }),
      prisma.user.create({
        data: {
          email: `${unique}-multi@example.com`,
          password: hashed,
          name: 'Multi Org Admin',
          organizationUsers: {
            create: [
              {
                organizationId: orgAId,
                role: 'CASHIER',
                joinedAt: new Date(Date.now() - 60000),
              },
              { organizationId: orgBId, role: 'ADMIN' },
            ],
          },
        },
      }),
      prisma.user.create({
        data: {
          email: `${unique}-super@example.com`,
          password: hashed,
          name: 'Platform Super Admin',
          isSuperAdmin: true,
        },
      }),
    ]);
    singleUserId = single.id;
    singleEmail = single.email;
    multiUserId = multi.id;
    multiEmail = multi.email;
    superAdminEmail = superAdmin.email;
  }, 60000);

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { email: { in: [singleEmail, multiEmail, superAdminEmail] } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: [orgAId, orgBId] } },
    });
    await app.close();
  });

  it('S1: an access token stops authorizing after its own session logs out', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: singleEmail, password });

    expect(login.status).toBe(201);
    const accessToken = bodyAccessToken(login);
    const refreshCookie = readCookie(
      login.headers['set-cookie'],
      REFRESH_TOKEN_COOKIE,
    );
    const csrfCookie = readCookie(
      login.headers['set-cookie'],
      CSRF_TOKEN_COOKIE,
    );

    // Precondition: the freshly issued access token authorizes.
    await profile(accessToken).expect(200);

    // Browser-shaped logout: both cookies plus the double-submit header.
    await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Cookie', `${refreshCookie.pair}; ${csrfCookie.pair}`)
      .set('x-csrf-token', csrfCookie.value)
      .send({})
      .expect(201);

    const afterLogout = await profile(accessToken);
    expect(afterLogout.status).toBe(401);
    expect(afterLogout.body).not.toHaveProperty('accessToken');
  });

  it('S1: logging out one session never closes another session of the same user', async () => {
    // Two independent logins: two families, one user.
    const sessionA = asSessionPair(
      await authService.login({
        email: singleEmail,
        password,
        organizationId: orgAId,
      }),
    );
    const sessionB = asSessionPair(
      await authService.login({
        email: singleEmail,
        password,
        organizationId: orgAId,
      }),
    );

    await profile(sessionA.accessToken).expect(200);
    await profile(sessionB.accessToken).expect(200);

    await logout(sessionA.refreshToken).expect(201);

    await profile(sessionA.accessToken).expect(401);
    await profile(sessionB.accessToken).expect(200);

    // The surviving session can still rotate, and its new access token is bound
    // to the family that is still live.
    const rotated = await refresh(sessionB.refreshToken).expect(201);
    await profile(bodyAccessToken(rotated)).expect(200);
  });

  it('S1: rotation keeps the session alive and a later logout kills the pre-rotation access token too', async () => {
    const login = asSessionPair(
      await authService.login({
        email: singleEmail,
        password,
        organizationId: orgAId,
      }),
    );

    const rotated = await refresh(login.refreshToken).expect(201);
    const rotatedToken = bodyAccessToken(rotated);
    const rotatedRefreshToken = readCookie(
      rotated.headers['set-cookie'],
      REFRESH_TOKEN_COOKIE,
    ).value;

    // Rotation is not a logout: both tabs of the same session still read.
    await profile(login.accessToken).expect(200);
    await profile(rotatedToken).expect(200);

    await logout(rotatedRefreshToken).expect(201);

    // The whole family is closed, including the token minted before rotation.
    await profile(login.accessToken).expect(401);
    await profile(rotatedToken).expect(401);
    await refresh(rotatedRefreshToken).expect(401);
  });

  it('S1: switching organization issues a session-bound access token and retires the old one', async () => {
    const login = asSessionPair(
      await authService.login({
        email: multiEmail,
        password,
        organizationId: orgAId,
      }),
    );
    await profile(login.accessToken).expect(200);

    const switched = await request(app.getHttpServer())
      .post('/api/auth/select-org')
      .set('Authorization', `Bearer ${login.accessToken}`)
      .send({ organizationId: orgBId })
      .expect(201);

    const switchedToken = bodyAccessToken(switched);
    const switchedProfile = await profile(switchedToken).expect(200);
    expect(switchedProfile.body).toMatchObject({
      email: multiEmail,
      organizationId: orgBId,
      role: 'ADMIN',
    });

    // Preserved behavior: the previous organization's token is retired by the
    // tokenVersion bump that the switch already performed.
    await profile(login.accessToken).expect(401);

    // And the new session is revocable like any other.
    const switchedRefreshToken = readCookie(
      switched.headers['set-cookie'],
      REFRESH_TOKEN_COOKIE,
    ).value;
    await logout(switchedRefreshToken).expect(201);
    await profile(switchedToken).expect(401);
  });

  it('S1 rollout: a legacy access token without a session claim is refused and one refresh recovers the session', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: singleEmail, password });
    expect(login.status).toBe(201);

    const user = await prisma.user.findUnique({ where: { id: singleUserId } });
    expect(user).not.toBeNull();

    // Exactly the pre-change payload: no session claim, everything else valid.
    const legacyToken = jwtService.sign(
      {
        sub: singleUserId,
        email: singleEmail,
        organizationId: orgAId,
        role: 'CASHIER',
        tokenVersion: user?.tokenVersion,
      },
      { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
    );

    await profile(legacyToken).expect(401);

    // The documented recovery path of the client: refresh once, retry.
    const refreshCookie = readCookie(
      login.headers['set-cookie'],
      REFRESH_TOKEN_COOKIE,
    );
    const refreshed = await refresh(refreshCookie.value).expect(201);
    await profile(bodyAccessToken(refreshed)).expect(200);
  });

  it('S3/S6: suspending organization A revokes only A sessions, leaving B usable and refreshable', async () => {
    const adminService = app.get(AdminService);
    const originalStatus = (
      await prisma.organization.findUniqueOrThrow({ where: { id: orgAId } })
    ).status;
    const sessionA = await loginInOrganization(multiEmail, orgAId);
    const sessionB = await loginInOrganization(multiEmail, orgBId);

    await profile(sessionA.accessToken).expect(200);
    const beforeB = await profile(sessionB.accessToken).expect(200);
    expect(beforeB.body).toMatchObject({
      email: multiEmail,
      organizationId: orgBId,
    });

    try {
      await adminService.updateStatus(orgAId, {
        status: OrgStatus.SUSPENDED,
      });

      await profile(sessionA.accessToken).expect(401);
      await refresh(sessionA.refreshToken).expect(401);

      const afterB = await profile(sessionB.accessToken).expect(200);
      expect(afterB.body).toMatchObject({
        email: multiEmail,
        organizationId: orgBId,
        role: 'ADMIN',
      });

      const rotatedB = await refresh(sessionB.refreshToken).expect(201);
      const rotatedProfile = await profile(bodyAccessToken(rotatedB)).expect(
        200,
      );
      expect(rotatedProfile.body).toMatchObject({
        email: multiEmail,
        organizationId: orgBId,
        role: 'ADMIN',
      });
    } finally {
      await prisma.organization.update({
        where: { id: orgAId },
        data: { status: originalStatus },
      });
    }

    // A status check alone would let the old session return on reactivation.
    await profile(sessionA.accessToken).expect(401);
    await refresh(sessionA.refreshToken).expect(401);
  });

  it('S2: changing the password revokes every existing access and refresh session of the account', async () => {
    const before = await prisma.user.findUniqueOrThrow({
      where: { id: multiUserId },
      select: { password: true, tokenVersion: true },
    });
    const sessionA = await loginInOrganization(multiEmail, orgAId);
    const sessionB = await loginInOrganization(multiEmail, orgBId);
    await profile(sessionA.accessToken).expect(200);
    await profile(sessionB.accessToken).expect(200);
    const newPassword = `${password}-changed`;

    try {
      const changed = await request(app.getHttpServer())
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${sessionA.accessToken}`)
        .send({ currentPassword: password, newPassword });
      expect(changed.status).toBe(201);
      expect(changed.body).toMatchObject({
        message: 'Password changed successfully',
      });
      await profile(bodyAccessToken(changed)).expect(200);

      await profile(sessionA.accessToken).expect(401);
      await refresh(sessionA.refreshToken).expect(401);
      await profile(sessionB.accessToken).expect(401);
      await refresh(sessionB.refreshToken).expect(401);
    } finally {
      await prisma.user.update({
        where: { id: multiUserId },
        data: before,
      });
    }
  });

  it('preserved: SuperAdmin sessions carry the claim and are revocable on logout', async () => {
    const login = asSessionPair(
      await authService.login({
        email: superAdminEmail,
        password,
      }),
    );

    const before = await profile(login.accessToken).expect(200);
    expect(before.body).toMatchObject({
      role: 'SUPER_ADMIN',
      isSuperAdmin: true,
    });

    await logout(login.refreshToken).expect(201);
    await profile(login.accessToken).expect(401);
  });

  it('preserved: a stale tokenVersion is still refused with 401', async () => {
    const login = asSessionPair(
      await authService.login({
        email: multiEmail,
        password,
        organizationId: orgAId,
      }),
    );
    await profile(login.accessToken).expect(200);

    await prisma.user.update({
      where: { id: multiUserId },
      data: { tokenVersion: { increment: 1 } },
    });

    await profile(login.accessToken).expect(401);

    // Restore the fixture so the suite leaves no bumped counter behind.
    await prisma.user.update({
      where: { id: multiUserId },
      data: { tokenVersion: 0 },
    });
  });

  it('preserved: a removed membership still fails with 401, not an accepted session', async () => {
    const login = asSessionPair(
      await authService.login({
        email: multiEmail,
        password,
        organizationId: orgBId,
      }),
    );
    await profile(login.accessToken).expect(200);

    const membership = await prisma.organizationUser.findFirst({
      where: { userId: multiUserId, organizationId: orgBId },
    });
    expect(membership).not.toBeNull();

    await prisma.organizationUser.delete({
      where: { id: membership?.id },
    });

    const afterRemoval = await profile(login.accessToken);
    expect(afterRemoval.status).toBe(401);

    // Restore the membership for a deterministic teardown.
    await prisma.organizationUser.create({
      data: { userId: multiUserId, organizationId: orgBId, role: 'ADMIN' },
    });
  });
});
