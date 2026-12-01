import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../app.module';
import { configureApp } from '../app-configuration';

/**
 * Auth-material exposure surface (issue #48, spec 3.R2 — design Option B).
 *
 * Boots the real AppModule with production wiring and drives the actual HTTP
 * auth flows: accessToken stays in the JSON body (the documented controlled
 * path that seeds the frontend memory store), while refreshToken is NEVER
 * present in any response body — the httpOnly, /api/auth-scoped cookie is the
 * only refresh transport.
 */
describe('Auth body exposure — cookie-only refresh transport (spec 3.R2, Option B)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let orgAId: string;
  let orgBId: string;
  let singleOrgEmail: string;
  let multiOrgEmail: string;

  const password = 'Body-Exposure-Pass-123!';
  const unique = `body-exposure-${Date.now()}`;

  function findCookie(
    cookies: string[] | undefined,
    name: string,
  ): string | undefined {
    return cookies?.find((c) => c.startsWith(`${name}=`));
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();

    prisma = new PrismaClient();

    const [orgA, orgB, hashed] = await Promise.all([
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
      bcrypt.hash(password, 4),
    ]);
    orgAId = orgA.id;
    orgBId = orgB.id;

    const [single, multi] = await Promise.all([
      prisma.user.create({
        data: {
          email: `${unique}-single@example.com`,
          password: hashed,
          name: 'Single Org User',
          organizationUsers: { create: { organizationId: orgAId } },
        },
      }),
      prisma.user.create({
        data: {
          email: `${unique}-multi@example.com`,
          password: hashed,
          name: 'Multi Org User',
          organizationUsers: {
            create: [
              {
                organizationId: orgAId,
                joinedAt: new Date(Date.now() - 60000),
                role: 'CASHIER',
              },
              { organizationId: orgBId, role: 'ADMIN' },
            ],
          },
        },
      }),
    ]);
    singleOrgEmail = single.email;
    multiOrgEmail = multi.email;
  }, 60000);

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { email: { in: [singleOrgEmail, multiOrgEmail] } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: [orgAId, orgBId] } },
    });
    await prisma.$disconnect();
    await app.close();
  });

  it('login returns accessToken but no refreshToken in the body (cookie set instead)', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: singleOrgEmail, password });

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeUndefined();
    expect(
      findCookie(res.headers['set-cookie'], 'refresh_token'),
    ).toBeDefined();
  });

  it('refresh returns accessToken but no refreshToken in the body (rotated cookie only)', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: singleOrgEmail, password });
    const refreshCookie = findCookie(
      login.headers['set-cookie'],
      'refresh_token',
    );
    expect(refreshCookie).toBeDefined();

    // SEC-005: refresh is no longer CSRF-exempt; the real frontend sends the
    // double-submit header minted at login alongside the refresh cookie.
    const csrfCookie = findCookie(login.headers['set-cookie'], 'csrf_token');
    expect(csrfCookie).toBeDefined();
    const csrfValue = (csrfCookie as string).split(';')[0].split('=')[1];

    const res = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .set('Cookie', `${refreshCookie}; ${csrfCookie}`)
      .set('x-csrf-token', csrfValue)
      .send({});

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeUndefined();
    // Rotation re-issues the refresh cookie for the next cycle.
    expect(
      findCookie(res.headers['set-cookie'], 'refresh_token'),
    ).toBeDefined();
  });

  it('select-organization returns accessToken but no refreshToken in the body', async () => {
    const pre = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: multiOrgEmail, password });

    expect(pre.status).toBe(201);
    expect(pre.body.requiresOrganizationSelection).toBe(true);
    expect(pre.body.refreshToken).toBeUndefined();

    const res = await request(app.getHttpServer())
      .post('/api/auth/select-organization')
      .send({
        preAuthToken: pre.body.preAuthToken,
        organizationId: orgBId,
      });

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeUndefined();
  });

  it('select-org returns accessToken but no refreshToken in the body and restores the selected profile', async () => {
    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: multiOrgEmail, password, organizationId: orgAId });

    expect(login.status).toBe(201);
    expect(login.body.accessToken).toBeDefined();

    const res = await request(app.getHttpServer())
      .post('/api/auth/select-org')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ organizationId: orgBId });

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeUndefined();

    const refreshCookie = findCookie(
      res.headers['set-cookie'],
      'refresh_token',
    );
    const csrfCookie = findCookie(res.headers['set-cookie'], 'csrf_token');
    expect(refreshCookie).toBeDefined();
    expect(csrfCookie).toBeDefined();
    const csrfValue = (csrfCookie as string).split(';')[0].split('=')[1];

    const refreshed = await request(app.getHttpServer())
      .post('/api/auth/refresh')
      .set('Cookie', `${refreshCookie}; ${csrfCookie}`)
      .set('x-csrf-token', csrfValue)
      .send({})
      .expect(201);
    expect(refreshed.body.accessToken).toBeDefined();
    expect(refreshed.body.refreshToken).toBeUndefined();

    const authorization = `Bearer ${refreshed.body.accessToken}`;
    const profile = await request(app.getHttpServer())
      .get('/api/auth/profile')
      .set('Authorization', authorization)
      .expect(200);
    expect(profile.body).toMatchObject({
      email: multiOrgEmail,
      organizationId: orgBId,
      organization: { id: orgBId },
      role: 'ADMIN',
      isSuperAdmin: false,
    });
    expect(profile.body).not.toHaveProperty('password');

    const withConflictingScope = await request(app.getHttpServer())
      .get('/api/auth/profile')
      .set('Authorization', authorization)
      .set('X-Organization-Id', orgAId)
      .query({ organizationId: orgAId })
      .expect(200);
    expect(withConflictingScope.body).toEqual(profile.body);
  });

  /**
   * A restricted subscription (PAST_DUE/SUSPENDED) closes every write of the
   * tenant, and that boundary is enforced after route authentication by
   * `OrganizationStatusInterceptor`. Changing the account password is not a
   * tenant write: it is how the person recovers their own credential, so the
   * route must stay reachable while the organization cannot write, and only
   * that route.
   *
   * `login` allows 5 attempts per client per minute (common/throttle-limits.ts),
   * and this block signs in twice on top of the flows above, so each request
   * presents its own client address through the configured single trusted hop.
   */
  describe('password change for an organization in a restricted subscription state', () => {
    const restrictedPassword = 'Restricted-Org-Pass-123!';
    const changedPassword = 'Restricted-Org-Changed-Pass-456!';
    let restrictedOrgId: string;
    let pastDueEmail: string;
    let suspendedEmail: string;
    let writeDeniedEmail: string;

    let clientCounter = 100;
    const asDistinctClient = (): Record<string, string> => {
      clientCounter += 1;
      return { 'X-Forwarded-For': `10.0.1.${clientCounter}` };
    };

    const setRestrictedOrgStatus = (
      status: 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED',
    ) =>
      prisma.organization.update({
        where: { id: restrictedOrgId },
        data: { status },
      });

    /** Signs in while the organization is still ACTIVE. */
    async function signIn(email: string): Promise<string> {
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .set(asDistinctClient())
        .send({ email, password: restrictedPassword });

      expect(res.status).toBe(201);
      const body: unknown = res.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        !('accessToken' in body) ||
        typeof body.accessToken !== 'string'
      ) {
        throw new Error('Sign-in did not return an access token');
      }
      return body.accessToken;
    }

    function changePassword(
      accessToken: string,
      newPassword: string = changedPassword,
    ) {
      return request(app.getHttpServer())
        .post('/api/auth/change-password')
        .set(asDistinctClient())
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: restrictedPassword, newPassword });
    }

    beforeAll(async () => {
      const hashed = await bcrypt.hash(restrictedPassword, 4);
      const org = await prisma.organization.create({
        data: {
          name: `${unique} Restricted org`,
          slug: `${unique}-restricted`,
          plan: 'BASIC',
          active: true,
          status: 'ACTIVE',
        },
      });
      restrictedOrgId = org.id;

      const [pastDue, suspended, writeDenied] = await Promise.all(
        ['past-due', 'suspended', 'write-denied'].map((suffix) =>
          prisma.user.create({
            data: {
              email: `${unique}-${suffix}@example.com`,
              password: hashed,
              name: `Restricted ${suffix} admin`,
              organizationUsers: {
                create: { organizationId: restrictedOrgId, role: 'ADMIN' },
              },
            },
          }),
        ),
      );
      pastDueEmail = pastDue.email;
      suspendedEmail = suspended.email;
      // Keeps its password: the two write-denial cases below only need a
      // session, never a credential change.
      writeDeniedEmail = writeDenied.email;
    }, 60000);

    afterEach(async () => {
      await setRestrictedOrgStatus('ACTIVE');
    });

    afterAll(async () => {
      await prisma.user.deleteMany({
        where: {
          email: { in: [pastDueEmail, suspendedEmail, writeDeniedEmail] },
        },
      });
      await prisma.organization.delete({ where: { id: restrictedOrgId } });
    });

    it('changes the password of a PAST_DUE organization and the new credential signs in', async () => {
      const accessToken = await signIn(pastDueEmail);
      await setRestrictedOrgStatus('PAST_DUE');

      const res = await changePassword(accessToken);

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty(
        'message',
        'Password changed successfully',
      );
      expect(res.body).toHaveProperty('accessToken', expect.any(String));
      expect(res.body).not.toHaveProperty('refreshToken');

      // The change is real: the stored credential, not just the answer, moved.
      await setRestrictedOrgStatus('ACTIVE');
      const login = await request(app.getHttpServer())
        .post('/api/auth/login')
        .set(asDistinctClient())
        .send({ email: pastDueEmail, password: changedPassword });

      expect(login.status).toBe(201);
      expect(login.body).toHaveProperty('accessToken', expect.any(String));
    });

    it('changes the password of a SUSPENDED organization', async () => {
      const accessToken = await signIn(suspendedEmail);
      await setRestrictedOrgStatus('SUSPENDED');

      const res = await changePassword(accessToken);

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty(
        'message',
        'Password changed successfully',
      );
    });

    it('keeps the sibling profile write blocked while the organization is restricted', async () => {
      const accessToken = await signIn(writeDeniedEmail);
      await setRestrictedOrgStatus('PAST_DUE');

      const res = await request(app.getHttpServer())
        .put('/api/auth/profile')
        .set(asDistinctClient())
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Blocked rename' });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ status: 'PAST_DUE' });
    });

    it('keeps an ordinary business write blocked while the organization is restricted', async () => {
      const accessToken = await signIn(writeDeniedEmail);
      await setRestrictedOrgStatus('SUSPENDED');

      const res = await request(app.getHttpServer())
        .post('/api/products')
        .set(asDistinctClient())
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: `${unique} Blocked product`, price: 1000 });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ status: 'SUSPENDED' });
    });

    it('keeps requiring authentication for change-password (401)', async () => {
      // A Bearer header keeps the cookie-CSRF guard out of the way so the
      // assertion reaches the authentication boundary this route keeps.
      const res = await request(app.getHttpServer())
        .post('/api/auth/change-password')
        .set(asDistinctClient())
        .set('Authorization', 'Bearer not-a-session-token')
        .send({
          currentPassword: restrictedPassword,
          newPassword: changedPassword,
        });

      expect(res.status).toBe(401);
    });
  });
});
