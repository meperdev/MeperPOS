import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';
import { REFRESH_REUSE_GRACE_MS } from './auth.constants';

/**
 * Eligibility of the concurrent-tab refresh reuse grace (spec S1,
 * AUDIT-FINDING-001).
 *
 * The grace keeps a tab alive when a sibling tab's rotation just revoked the
 * shared refresh cookie. It must never reach outside the presented token's own
 * session family, organization and user, it must never outlive the window that
 * started at that row's own rotation, and the presented row must still be
 * inside its own lifetime.
 *
 * Every case drives the public `AuthService.refresh()` with mocked Prisma
 * delegates: the token the caller presents and the row a family-scoped
 * selector would return are fixed per test, so assertions read the credential
 * outcome (organization in the issued access token), the selector's scope and
 * whether anything was persisted at all.
 */

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const FAMILY = 'family-a';
const RAW_TOKEN = 'a'.repeat(80);

interface TestUser {
  id: string;
  email: string;
  name: string;
  tokenVersion: number;
  active: boolean;
  isSuperAdmin: boolean;
}

interface RefreshTokenRow {
  id: string;
  token: string;
  userId: string;
  organizationId: string | null;
  familyId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  revocationCause: string | null;
  createdAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  user: TestUser;
}

const MEMBER: TestUser = {
  id: 'user-member',
  email: 'member@example.com',
  name: 'Multi Org Member',
  tokenVersion: 0,
  active: true,
  isSuperAdmin: false,
};

const SUPER_ADMIN: TestUser = {
  ...MEMBER,
  id: 'user-super-admin',
  email: 'super@example.com',
  isSuperAdmin: true,
};

function sha256(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function daysFromNow(days: number): Date {
  const at = new Date();
  at.setDate(at.getDate() + days);
  return at;
}

function row(overrides: Partial<RefreshTokenRow> = {}): RefreshTokenRow {
  return {
    id: 'rt-1',
    token: sha256(RAW_TOKEN),
    userId: MEMBER.id,
    organizationId: ORG_B,
    familyId: FAMILY,
    expiresAt: daysFromNow(7),
    revokedAt: null,
    revocationCause: null,
    createdAt: new Date(),
    ipAddress: null,
    userAgent: null,
    user: MEMBER,
    ...overrides,
  };
}

describe('AuthService.refresh — grace eligibility (spec S1)', () => {
  let service: AuthService;
  let jwtService: JwtService;

  const prisma = {
    refreshToken: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    organizationUser: { findFirst: jest.fn() },
    organization: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.refreshToken.create.mockResolvedValue({ id: 'rt-new' });
    prisma.refreshToken.update.mockResolvedValue({ id: 'rt-1' });
    prisma.organizationUser.findFirst.mockResolvedValue({
      organizationId: ORG_B,
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    prisma.organization.findUnique.mockResolvedValue({
      id: ORG_B,
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      billingStatus: 'ACTIVE',
    });
    jwtService = new JwtService({ secret: 'refresh-grace-test-secret' });
    service = new AuthService(prisma as never, jwtService);
  });

  function decodeOrg(accessToken: string): string | null {
    return jwtService.verify<{ organizationId: string | null }>(accessToken)
      .organizationId;
  }

  it('refills a rotated row only from its own user, family and organization, keeping the organization', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        revokedAt: new Date(Date.now() - 1000),
        revocationCause: 'rotated',
      }),
    );
    prisma.refreshToken.findFirst.mockResolvedValue(
      row({ id: 'rt-2', token: sha256('sibling-tab') }),
    );

    const pair = await service.refresh(RAW_TOKEN);

    expect(decodeOrg(pair.accessToken)).toBe(ORG_B);
    expect(prisma.refreshToken.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: MEMBER.id,
          familyId: FAMILY,
          organizationId: ORG_B,
          revokedAt: null,
        }),
      }),
    );
    // The successor itself must still be inside its own lifetime.
    const selector = prisma.refreshToken.findFirst.mock.calls[0][0] as {
      where: { expiresAt: { gt: Date } };
    };
    expect(selector.where.expiresAt.gt).toBeInstanceOf(Date);
    expect(prisma.refreshToken.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG_B,
          familyId: FAMILY,
        }),
      }),
    );
    expect(prisma.refreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'rt-2' }),
        data: expect.objectContaining({
          revocationCause: 'rotated',
          familyId: FAMILY,
        }),
      }),
    );
  });

  it('issues nothing when the presented family has no active row, even with other sessions active', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        revokedAt: new Date(Date.now() - 1000),
        revocationCause: 'rotated',
      }),
    );
    prisma.refreshToken.findFirst.mockResolvedValue(null);

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token revoked',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('still rejects a token revoked by logout before consulting the family selector', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        revokedAt: new Date(Date.now() - 1000),
        revocationCause: 'logout',
      }),
    );

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token revoked',
    );
    expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('fails closed for a revoked row that carries no family provenance', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        familyId: null,
        revokedAt: new Date(Date.now() - 1000),
        revocationCause: 'rotated',
      }),
    );

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token revoked',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects an expired presented rotated row inside the grace window and issues nothing', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        expiresAt: new Date(Date.now() - 1000),
        revokedAt: new Date(Date.now() - 1000),
        revocationCause: 'rotated',
      }),
    );
    prisma.refreshToken.findFirst.mockResolvedValue(row({ id: 'rt-2' }));

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token expired',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects an expired active token (unchanged)', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({ expiresAt: new Date(Date.now() - 1000) }),
    );

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token expired',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects a rotated row beyond the grace window instead of stretching the deadline', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({
        revokedAt: new Date(Date.now() - REFRESH_REUSE_GRACE_MS - 1000),
        revocationCause: 'rotated',
      }),
    );

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token revoked',
    );
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rotates an active legacy row under a deterministic family and records the resolved organization', async () => {
    const legacy = row({ organizationId: null, familyId: null });
    prisma.refreshToken.findUnique.mockResolvedValue(legacy);
    prisma.organizationUser.findFirst.mockResolvedValue({
      organizationId: ORG_A,
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    prisma.organization.findUnique.mockResolvedValue({
      id: ORG_A,
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      billingStatus: 'ACTIVE',
    });

    const pair = await service.refresh(RAW_TOKEN);

    expect(decodeOrg(pair.accessToken)).toBe(ORG_A);
    expect(prisma.refreshToken.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG_A,
          familyId: legacy.id,
        }),
      }),
    );
    expect(prisma.refreshToken.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: legacy.id }),
        data: expect.objectContaining({
          familyId: legacy.id,
          organizationId: ORG_A,
        }),
      }),
    );
  });

  it('keeps the platform null organization and the family for a SuperAdmin rotation', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue(
      row({ user: SUPER_ADMIN, organizationId: null }),
    );

    const pair = await service.refresh(RAW_TOKEN);

    expect(decodeOrg(pair.accessToken)).toBeNull();
    expect(prisma.organizationUser.findFirst).not.toHaveBeenCalled();
    expect(prisma.refreshToken.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          familyId: FAMILY,
        }),
      }),
    );
  });
});
