import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import { AuthService } from './auth.service';

/**
 * Atomic refresh rotation and session-family logout (AUDIT-FINDING-001, S2).
 *
 * Rotation used to be two independent round trips — revoke the presented row,
 * then create its successor — so two refreshes of the same row could each mint
 * a replacement and a logout that committed between them was unobserved. Now a
 * rotation re-reads the PRESENTED row and decides the concurrent-tab grace
 * inside one transaction holding the same user-scoped advisory lock logout
 * takes, claims the chosen row with a conditional `id + revokedAt: null` update
 * and creates the successor with the same delegates. A revocation that
 * committed between the outside lookup and the lock therefore wins.
 *
 * The stand-in below is not a query engine: it matches the handful of `where`
 * shapes these two paths send and runs `$transaction` callbacks one at a time
 * over a draft that only commits when the callback resolves.
 */

const USER = {
  id: 'user-1',
  email: 'member@example.com',
  name: 'Member',
  tokenVersion: 0,
  active: true,
  isSuperAdmin: false,
};

const MEMBERSHIP = {
  userId: USER.id,
  organizationId: 'org-1',
  role: 'ADMIN',
  joinedAt: new Date(),
};

const ORGANIZATION = {
  id: 'org-1',
  plan: 'BASIC',
  status: 'ACTIVE',
  trialEndsAt: null,
  billingStatus: 'PAID',
};

function sha256(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function jwtService(): JwtService {
  return {
    sign: jest.fn().mockReturnValue('access-token'),
    verify: jest.fn(),
  } as unknown as JwtService;
}

interface Row {
  id: string;
  token: string;
  userId: string;
  organizationId: string | null;
  familyId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  revocationCause: string | null;
  createdAt: Date;
}

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    token: sha256(`${overrides.id}-raw`),
    userId: USER.id,
    organizationId: 'org-1',
    familyId: `family-${overrides.id}`,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    revokedAt: null,
    revocationCause: null,
    createdAt: new Date(),
    ...overrides,
  };
}

/** The subset of Prisma `where` matching rotation and logout actually send. */
function matches(candidate: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (candidate as unknown as Record<string, unknown>)[key];
    if (expected instanceof Date) {
      return actual instanceof Date && actual.getTime() === expected.getTime();
    }
    if (expected && typeof expected === 'object') {
      const operator = expected as { not?: unknown; gt?: Date; gte?: Date };
      if (operator.not !== undefined) return actual !== operator.not;
      const time = actual instanceof Date ? actual.getTime() : NaN;
      if (operator.gt) return time > operator.gt.getTime();
      if (operator.gte) return time >= operator.gte.getTime();
      return false;
    }
    return actual === expected;
  });
}

/**
 * In-memory stand-in for the delegates rotation and logout use. `$transaction`
 * serializes callbacks (the ordering the advisory lock buys) over a draft that
 * only commits on success, `onTransactionStart` lets a test commit a
 * concurrent writer after the outside lookup but before the lock, and `calls`
 * records the order of the operations that matter.
 */
class SessionStore {
  rows: Row[] = [];
  creates = 0;
  failNextCreate = false;
  loseNextClaim = false;
  onTransactionStart?: () => void;
  calls: string[] = [];
  isolation?: string;
  private queue: Promise<unknown> = Promise.resolve();

  seed(...rows: Row[]): this {
    this.rows.push(...rows);
    return this;
  }

  row(id: string): Row {
    const found = this.rows.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`missing refresh token row ${id}`);
    return found;
  }

  active(): Row[] {
    return this.rows.filter((candidate) => candidate.revokedAt === null);
  }

  root() {
    return {
      ...this.delegates(() => this.rows),
      $transaction: (
        callback: (tx: unknown) => Promise<unknown>,
        options?: { isolationLevel?: string },
      ) => {
        this.isolation = options?.isolationLevel;
        const run = this.queue.then(async () => {
          this.onTransactionStart?.();
          const draft = this.rows.map((candidate) => ({ ...candidate }));
          const result = await callback(this.delegates(() => draft));
          this.rows = draft;
          return result;
        });
        this.queue = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    };
  }

  private delegates(rows: () => Row[]) {
    return {
      refreshToken: {
        findUnique: ({
          where,
          include,
        }: {
          where: Record<string, unknown>;
          include?: { user?: boolean };
        }) => {
          this.calls.push('read');
          const found = rows().find((candidate) => matches(candidate, where));
          return Promise.resolve(
            found
              ? { ...found, ...(include?.user ? { user: { ...USER } } : {}) }
              : null,
          );
        },
        findFirst: ({ where }: { where: Record<string, unknown> }) => {
          this.calls.push('grace');
          const newest = rows()
            .filter((candidate) => matches(candidate, where))
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
          return Promise.resolve(
            newest ? { ...newest, user: { ...USER } } : null,
          );
        },
        updateMany: ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Partial<Row>;
        }) => {
          if (this.loseNextClaim) {
            this.loseNextClaim = false;
            return Promise.resolve({ count: 0 });
          }
          this.calls.push('claim');
          const affected = rows().filter((candidate) =>
            matches(candidate, where),
          );
          for (const candidate of affected) Object.assign(candidate, data);
          return Promise.resolve({ count: affected.length });
        },
        create: ({ data }: { data: Partial<Row> }) => {
          this.calls.push('create');
          this.creates += 1;
          if (this.failNextCreate) {
            this.failNextCreate = false;
            return Promise.reject(new Error('refresh token create failed'));
          }
          const created: Row = {
            ...row({ id: `rt-new-${this.creates}` }),
            ...data,
          };
          rows().push(created);
          return Promise.resolve({ ...created });
        },
      },
      organizationUser: {
        findFirst: () => Promise.resolve({ ...MEMBERSHIP }),
      },
      organization: {
        findUnique: () => Promise.resolve({ ...ORGANIZATION }),
      },
      $queryRaw: () => {
        this.calls.push('lock');
        return Promise.resolve([]);
      },
    };
  }
}

describe('AuthService.refresh — atomic rotation (S2)', () => {
  it('rejects a presented row whose family was revoked after the outside lookup, minting nothing', async () => {
    const raw = 'observed-rotated-token';
    const db = new SessionStore().seed(
      {
        ...row({ id: 'rt-1', token: sha256(raw), familyId: 'family-1' }),
        revokedAt: new Date(Date.now() - 1_000),
        revocationCause: 'rotated',
      },
      row({ id: 'rt-other', token: sha256('other'), familyId: 'family-other' }),
    );
    // A logout of family-1 commits after the outside lookup observed the row
    // rotated but before the rotation takes the lock. `rt-other` stays live, so
    // a grace replacement chosen before the lock would still issue.
    db.onTransactionStart = () =>
      Object.assign(db.row('rt-1'), { revocationCause: 'logout' });
    const jwt = jwtService();
    const service = new AuthService(db.root() as never, jwt);

    await expect(service.refresh(raw)).rejects.toThrow('Refresh token revoked');

    // Lock first, then the under-lock read of the PRESENTED row: no grace
    // lookup, no claim, no successor, no credentials.
    expect(db.calls).toEqual(['read', 'lock', 'read']);
    expect(db.creates).toBe(0);
    expect(db.active().map((candidate) => candidate.id)).toEqual(['rt-other']);
    expect(jwt.sign).not.toHaveBeenCalled();
    expect(db.isolation).toBe(Prisma.TransactionIsolationLevel.ReadCommitted);
  });

  it('repeats the stored live successor on grace without rotating it again', async () => {
    const raw = 'rotated-entry-token';
    const db = new SessionStore().seed(
      row({ id: 'rt-1', token: sha256(raw), familyId: 'family-1' }),
    );
    const service = new AuthService(db.root() as never, jwtService());

    const first = await service.refresh(raw);
    const afterRotation = db.rows.map((candidate) => ({ ...candidate }));

    // The losing tab presents the same predecessor: same value, no writes.
    const again = await service.refresh(raw);

    expect(again.refreshToken).toBe(first.refreshToken);
    expect(db.creates).toBe(1);
    expect(db.rows).toEqual(afterRotation);
  });

  it('hands simultaneous tab refreshes the same live successor, never a newer session', async () => {
    const raw = 'contended-refresh-token';
    const db = new SessionStore().seed(
      row({ id: 'rt-1', token: sha256(raw), familyId: 'family-1' }),
    );
    // A newer session of another organization appears between the requests.
    const newer = row({ id: 'rt-other', organizationId: 'org-2' });
    newer.createdAt = new Date(Date.now() + 1_000);
    db.onTransactionStart = () => {
      db.seed(newer);
      db.onTransactionStart = undefined;
    };
    const service = new AuthService(db.root() as never, jwtService());

    const pairs = await Promise.all([
      service.refresh(raw),
      service.refresh(raw),
    ]);

    const live = db.active().filter((entry) => entry.familyId === 'family-1');
    expect(live[0].token).toBe(sha256(pairs[0].refreshToken));
    expect(pairs[1].refreshToken).toBe(pairs[0].refreshToken);
    expect(db.creates).toBe(1);
    // The newer session was neither rotated nor handed off across sessions.
    expect(db.row('rt-other').revocationCause).toBeNull();
  });

  it('rejects without a successor when the conditional claim matches no row', async () => {
    const raw = 'claim-miss-token';
    const db = new SessionStore().seed(
      row({ id: 'rt-1', token: sha256(raw), familyId: 'family-1' }),
    );
    db.loseNextClaim = true;
    const service = new AuthService(db.root() as never, jwtService());

    await expect(service.refresh(raw)).rejects.toThrow('Refresh token revoked');

    expect(db.calls).not.toContain('create');
    expect(db.creates).toBe(0);
    expect(db.row('rt-1').revokedAt).toBeNull();
  });

  it('rolls the claim back when the successor cannot be created, leaving the token usable', async () => {
    const raw = 'rollback-refresh-token';
    const db = new SessionStore().seed(
      row({ id: 'rt-1', token: sha256(raw), familyId: 'family-1' }),
    );
    db.failNextCreate = true;
    const service = new AuthService(db.root() as never, jwtService());

    await expect(service.refresh(raw)).rejects.toThrow(
      'refresh token create failed',
    );

    // Same transaction: no successor without a claim, no claim without one.
    expect(db.row('rt-1')).toMatchObject({
      revokedAt: null,
      revocationCause: null,
    });
    expect(db.rows).toHaveLength(1);

    await expect(service.refresh(raw)).resolves.toMatchObject({
      accessToken: 'access-token',
    });
    expect(db.row('rt-1')).toMatchObject({ revocationCause: 'rotated' });
    expect(db.active()).toHaveLength(1);
  });

  it('closes only the rotated session when logout arrives after its rotation, keeping the old timestamp', async () => {
    const rawA = 'session-a-refresh-token';
    const rawB = 'session-b-refresh-token';
    const db = new SessionStore().seed(
      row({ id: 'rt-a', token: sha256(rawA), familyId: 'family-a' }),
      row({ id: 'rt-b', token: sha256(rawB), familyId: 'family-b' }),
    );
    const service = new AuthService(db.root() as never, jwtService());

    const rotatedA = await service.refresh(rawA);
    const rotatedAt = db.row('rt-a').revokedAt;
    expect(rotatedAt).toBeInstanceOf(Date);

    // Logout of the token the caller still holds: that row is the rotated
    // entry point and its successor is live.
    await service.logout(rawA);

    const successor = db.rows.find(
      (candidate) => candidate.token === sha256(rotatedA.refreshToken),
    );
    expect(successor).toMatchObject({
      familyId: 'family-a',
      revocationCause: 'logout',
    });
    // The entry point becomes a logout but keeps its rotation timestamp, so the
    // grace path (which only refills `rotated`) can never reopen the session.
    expect(db.row('rt-a')).toMatchObject({
      revocationCause: 'logout',
      revokedAt: rotatedAt,
    });
    // Another session of the same user is untouched.
    expect(db.row('rt-b').revokedAt).toBeNull();

    await expect(service.refresh(rawA)).rejects.toThrow(
      'Refresh token revoked',
    );
    await expect(service.refresh(rawB)).resolves.toMatchObject({
      accessToken: 'access-token',
    });
  });
});
