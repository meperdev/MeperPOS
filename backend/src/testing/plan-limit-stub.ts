import type {
  LimitType,
  PlanLimitResult,
} from '../plan-limits/plan-limits.constants';
import type { PlanLimitService } from '../plan-limits/plan-limits.service';

/**
 * The one always-allow `PlanLimitService` stand-in for specs that do not
 * exercise quotas. Every method answers "allowed" (unlimited limit, no
 * rows counted, no lock taken), and each one is a `jest.Mock` so a spec can
 * assert or reprogram the call it cares about.
 *
 * The cast lives in this factory, once, because `PlanLimitService` carries
 * private cache fields and a plain object is never assignable to the class
 * type — specs should not each be repeating `as unknown as PlanLimitService`
 * around an anonymous copy of this stub.
 */
export type AlwaysAllowPlanLimitStub = PlanLimitService & {
  assertCanCreateWithinTx: jest.Mock<
    Promise<void>,
    [tx: unknown, type: LimitType, organizationId: string, additional?: number]
  >;
  checkLimit: jest.Mock<
    Promise<{ allowed: boolean; current: number; limit: number }>,
    [type: LimitType, organizationId: string]
  >;
  getLimitStatus: jest.Mock<
    Promise<PlanLimitResult>,
    [type: LimitType, organizationId: string]
  >;
  count: jest.Mock<Promise<number>, [type: LimitType, organizationId: string]>;
  countWithinTx: jest.Mock<
    Promise<number>,
    [tx: unknown, type: LimitType, organizationId: string]
  >;
  lockWithinTx: jest.Mock<
    Promise<void>,
    [tx: unknown, type: LimitType, organizationId: string]
  >;
  invalidateCache: jest.Mock<void, [type: LimitType, organizationId: string]>;
};

export function createAlwaysAllowPlanLimitStub(): AlwaysAllowPlanLimitStub {
  const stub = {
    assertCanCreateWithinTx: jest
      .fn<
        Promise<void>,
        [
          tx: unknown,
          type: LimitType,
          organizationId: string,
          additional?: number,
        ]
      >()
      .mockResolvedValue(undefined),
    checkLimit: jest
      .fn<
        Promise<{ allowed: boolean; current: number; limit: number }>,
        [type: LimitType, organizationId: string]
      >()
      .mockResolvedValue({ allowed: true, current: 0, limit: -1 }),
    getLimitStatus: jest
      .fn<Promise<PlanLimitResult>, [type: LimitType, organizationId: string]>()
      .mockImplementation((type) =>
        Promise.resolve({
          type,
          current: 0,
          limit: -1,
          exceeded: false,
          warningAt: Number.POSITIVE_INFINITY,
          ...(type === 'locations' ? { mustChoose: false } : {}),
        }),
      ),
    count: jest
      .fn<Promise<number>, [type: LimitType, organizationId: string]>()
      .mockResolvedValue(0),
    countWithinTx: jest
      .fn<
        Promise<number>,
        [tx: unknown, type: LimitType, organizationId: string]
      >()
      .mockResolvedValue(0),
    lockWithinTx: jest
      .fn<
        Promise<void>,
        [tx: unknown, type: LimitType, organizationId: string]
      >()
      .mockResolvedValue(undefined),
    invalidateCache: jest.fn<void, [type: LimitType, organizationId: string]>(),
  };
  return stub as unknown as AlwaysAllowPlanLimitStub;
}
