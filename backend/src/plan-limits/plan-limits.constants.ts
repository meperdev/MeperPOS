import type { PlanType } from '@prisma/client';

export interface PlanLimits {
  maxUsers: number;
  maxProducts: number;
  maxCustomers: number;
  maxCashRegisters: number;
  maxLocations: number;
  hasForceClose: boolean;
}

/**
 * One entry per `PlanType` in the Postgres enum. The `Record` is the guard: a
 * plan added to the database and not priced here fails the TypeScript build
 * instead of reaching the `BadRequestException` in `PlanLimitService`.
 */
export const PLAN_LIMITS: Record<PlanType, PlanLimits> = {
  BASIC: {
    maxUsers: 5,
    maxProducts: 1000,
    maxCustomers: -1,
    maxCashRegisters: 2,
    maxLocations: 2,
    hasForceClose: false,
  },
  PRO: {
    maxUsers: -1,
    maxProducts: -1,
    maxCustomers: -1,
    maxCashRegisters: -1,
    maxLocations: 5,
    hasForceClose: true,
  },
};

export type { PlanType };

/**
 * The one list of quota resource types. Every surface that walks all
 * limits — the status payload, the alert feed, a downgrade's lock order —
 * derives its list from here, so adding a type (as `locations` was) never
 * means hunting down parallel hand-maintained copies. `LimitType` is
 * derived from it, which keeps the type and the runtime list one fact.
 */
export const LIMIT_TYPES = [
  'users',
  'products',
  'customers',
  'cashRegisters',
  'locations',
] as const;

export type LimitType = (typeof LIMIT_TYPES)[number];

/**
 * Transaction options for a write that takes a plan-limit advisory lock
 * (B4). The lock is held until the transaction commits, so a concurrent
 * create queues behind the holder; Prisma's default 5s timeout could
 * abort that waiter mid-queue instead of completing once the holder
 * commits. This is the same budget the plan downgrade uses while it
 * takes the same locks, so neither side times out ahead of the other.
 */
export const PLAN_LIMIT_TRANSACTION_OPTIONS: {
  timeout: number;
  maxWait: number;
} = { timeout: 30_000, maxWait: 5_000 };

export interface PlanLimitResult {
  type: LimitType;
  current: number;
  limit: number;
  exceeded: boolean;
  warningAt: number; // 80%
  /** Locations only (S12): active sites exceed the plan limit, so the org
   * admin must choose which sites to keep (only the default operates). */
  mustChoose?: boolean;
}
