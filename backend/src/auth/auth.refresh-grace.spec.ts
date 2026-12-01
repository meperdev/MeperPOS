import { ConfigService } from '@nestjs/config';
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
 * delegates. Grace may reissue the exact committed successor, but it cannot
 * rotate that successor or write anything. The fixtures do not contact a DB.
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

type RefreshLookup = Partial<
  Pick<
    RefreshTokenRow,
    'id' | 'token' | 'userId' | 'familyId' | 'organizationId' | 'revokedAt'
  >
> & { expiresAt?: { gt: Date } };

describe('AuthService.refresh — grace eligibility (spec S1)', () => {
  let service: AuthService;
  let jwtService: JwtService;

  const tx = {
    $queryRaw: jest.fn(),
    refreshToken: {
      findUnique: jest.fn<
        Promise<RefreshTokenRow | null>,
        [{ where: RefreshLookup }]
      >(),
      create: jest.fn<
        Promise<{ id: string }>,
        [
          {
            data: Pick<
              RefreshTokenRow,
              'token' | 'familyId' | 'organizationId'
            >;
          },
        ]
      >(),
      updateMany: jest.fn<
        Promise<{ count: number }>,
        [{ where: RefreshLookup; data: Partial<RefreshTokenRow> }]
      >(),
    },
    organizationUser: { findFirst: jest.fn() },
    organization: { findUnique: jest.fn() },
  };
  const prisma = {
    refreshToken: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(
      (work: (client: typeof tx) => unknown) => work(tx),
    );
    tx.$queryRaw.mockResolvedValue([]);
    tx.refreshToken.create.mockResolvedValue({ id: 'rt-new' });
    tx.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    tx.organizationUser.findFirst.mockResolvedValue({
      organizationId: ORG_B,
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    tx.organization.findUnique.mockResolvedValue({
      id: ORG_B,
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      billingStatus: 'ACTIVE',
    });
    const fixtureKey = 'refresh-grace-test-secret';
    jwtService = new JwtService({ secret: fixtureKey });
    service = new AuthService(
      prisma as never,
      jwtService,
      new ConfigService({ JWT_SECRET: fixtureKey }),
    );
  });

  function seed(presented: RefreshTokenRow, ...otherRows: RefreshTokenRow[]) {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: presented.id,
      userId: presented.userId,
    });
    tx.refreshToken.findUnique.mockImplementation(({ where }) => {
      const { expiresAt, ...scope } = where;
      return Promise.resolve(
        [presented, ...otherRows].find(
          (candidate) =>
            (!expiresAt || candidate.expiresAt > expiresAt.gt) &&
            Object.entries(scope).every(
              ([key, value]) =>
                candidate[key as keyof RefreshTokenRow] === value,
            ),
        ) ?? null,
      );
    });
  }

  function rotated(overrides: Partial<RefreshTokenRow> = {}) {
    return row({
      revokedAt: new Date(Date.now() - 1000),
      revocationCause: 'rotated',
      ...overrides,
    });
  }

  async function issueSuccessor() {
    seed(row());
    const pair = await service.refresh(RAW_TOKEN);
    return {
      pair,
      successor: row({ id: 'rt-2', token: sha256(pair.refreshToken) }),
    };
  }

  function expectNoWrites() {
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
  }

  async function expectGraceRejected() {
    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token revoked',
    );
    expectNoWrites();
  }

  function decodeOrg(accessToken: string): string | null {
    return jwtService.verify<{ organizationId: string | null }>(accessToken)
      .organizationId;
  }

  it('reissues the exact live successor in the same family and organization without writing again', async () => {
    const { pair, successor } = await issueSuccessor();
    expect(tx.refreshToken.create.mock.calls[0]?.[0].data).toMatchObject({
      token: successor.token,
      familyId: FAMILY,
      organizationId: ORG_B,
    });
    tx.refreshToken.findUnique.mockClear();
    seed(rotated(), successor);

    const refill = await service.refresh(RAW_TOKEN);

    expect(refill.refreshToken).toBe(pair.refreshToken);
    expect(decodeOrg(refill.accessToken)).toBe(ORG_B);
    const lookup = tx.refreshToken.findUnique.mock.calls[1]?.[0].where;
    expect(lookup).toMatchObject({
      token: successor.token,
      userId: MEMBER.id,
      familyId: FAMILY,
      organizationId: ORG_B,
      revokedAt: null,
    });
    expect(lookup?.expiresAt?.gt).toBeInstanceOf(Date);
    expect(tx.refreshToken.create).toHaveBeenCalledTimes(1);
    expect(tx.refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another family', { familyId: 'other-family' }],
    ['another organization', { organizationId: ORG_A }],
  ])('rejects a candidate in %s without writing', async (_scope, overrides) => {
    const { successor } = await issueSuccessor();
    tx.refreshToken.create.mockClear();
    tx.refreshToken.updateMany.mockClear();
    seed(rotated(), { ...successor, ...overrides });

    await expectGraceRejected();
  });

  it('rejects a token revoked by logout without looking for a successor', async () => {
    seed(rotated({ revocationCause: 'logout' }));

    await expectGraceRejected();
    expect(tx.refreshToken.findUnique).toHaveBeenCalledTimes(1);
  });

  it('fails closed for a historical rotated row without a verifiable successor', async () => {
    seed(
      rotated({ familyId: null }),
      row({ id: 'rt-legacy', familyId: null, token: sha256('unrelated') }),
    );

    await expectGraceRejected();
  });

  it('rejects an expired presented rotated row inside the grace window', async () => {
    seed(rotated({ expiresAt: new Date(Date.now() - 1000) }));

    await expectGraceRejected();
    expect(tx.refreshToken.findUnique).toHaveBeenCalledTimes(1);
  });

  it('rejects an expired active token (unchanged)', async () => {
    seed(row({ expiresAt: new Date(Date.now() - 1000) }));

    await expect(service.refresh(RAW_TOKEN)).rejects.toThrow(
      'Refresh token expired',
    );
    expectNoWrites();
  });

  it('rejects a rotated row beyond the grace window instead of stretching the deadline', async () => {
    seed(
      rotated({
        revokedAt: new Date(Date.now() - REFRESH_REUSE_GRACE_MS - 1000),
      }),
    );

    await expectGraceRejected();
    expect(tx.refreshToken.findUnique).toHaveBeenCalledTimes(1);
  });

  it('rotates an active legacy row under a deterministic family and records the resolved organization', async () => {
    const legacy = row({ organizationId: null, familyId: null });
    seed(legacy);
    tx.organizationUser.findFirst.mockResolvedValue({
      organizationId: ORG_A,
      role: 'CASHIER',
      isPrimaryOwner: false,
    });
    tx.organization.findUnique.mockResolvedValue({
      id: ORG_A,
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      billingStatus: 'ACTIVE',
    });

    const pair = await service.refresh(RAW_TOKEN);

    expect(decodeOrg(pair.accessToken)).toBe(ORG_A);
    expect(tx.refreshToken.create.mock.calls[0]?.[0].data).toMatchObject({
      organizationId: ORG_A,
      familyId: legacy.id,
    });
    const claim = tx.refreshToken.updateMany.mock.calls[0]?.[0];
    expect(claim?.where).toEqual({ id: legacy.id, revokedAt: null });
    expect(claim?.data).toMatchObject({
      familyId: legacy.id,
      organizationId: ORG_A,
      revocationCause: 'rotated',
    });
  });

  it('keeps the platform null organization and the family for a SuperAdmin rotation', async () => {
    seed(
      row({ user: SUPER_ADMIN, userId: SUPER_ADMIN.id, organizationId: null }),
    );

    const pair = await service.refresh(RAW_TOKEN);

    expect(decodeOrg(pair.accessToken)).toBeNull();
    expect(tx.organizationUser.findFirst).not.toHaveBeenCalled();
    expect(tx.refreshToken.create.mock.calls[0]?.[0].data).toMatchObject({
      organizationId: null,
      familyId: FAMILY,
    });
  });
});
