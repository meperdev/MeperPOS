import {
  Injectable,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  PLAN_LIMITS,
  LimitType,
  PlanLimitResult,
} from './plan-limits.constants';

interface CacheEntry {
  value: number;
  expiresAt: number;
}

@Injectable()
export class PlanLimitService {
  private cache = new Map<string, CacheEntry>();
  private readonly TTL_MS = 60_000; // 60 seconds

  constructor(private prisma: PrismaService) {}

  async getLimitStatus(
    type: LimitType,
    organizationId: string,
  ): Promise<PlanLimitResult> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { plan: true },
    });

    if (!org) {
      return {
        type,
        current: 0,
        limit: 0,
        exceeded: true,
        warningAt: 0,
      };
    }

    const plan = org.plan;
    if (!['BASIC', 'PRO'].includes(plan as string)) {
      throw new BadRequestException(`Invalid plan: ${plan}`);
    }
    const limit = PLAN_LIMITS[plan]?.[`max${this.capitalize(type)}`] ?? -1;

    const current = await this.count(type, organizationId);

    // -1 means unlimited
    if (limit === -1) {
      return {
        type,
        current,
        limit: -1,
        exceeded: false,
        warningAt: Number.POSITIVE_INFINITY,
        ...(type === 'locations' ? { mustChoose: false } : {}),
      };
    }

    const warningAt = Math.floor(limit * 0.8);

    return {
      type,
      current,
      limit,
      exceeded: current >= limit,
      warningAt,
      // S12: strictly over the limit (not merely at it) is what forces the
      // admin choice; at the limit every active site still operates.
      ...(type === 'locations' ? { mustChoose: current > limit } : {}),
    };
  }

  private cleanupExpiredCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAt <= now) {
        this.cache.delete(key);
      }
    }
  }

  async count(type: LimitType, organizationId: string): Promise<number> {
    this.cleanupExpiredCache();
    const cacheKey = `${type}:${organizationId}`;
    const cached = this.cache.get(cacheKey);

    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    let value = 0;

    switch (type) {
      case 'users':
        value = await this.prisma.organizationUser.count({
          where: { organizationId },
        });
        break;
      case 'products':
        value = await this.prisma.product.count({
          where: { organizationId, active: true },
        });
        break;
      case 'customers':
        value = await this.prisma.customer.count({
          where: { organizationId, active: true },
        });
        break;
      case 'cashRegisters':
        value = await this.prisma.cashRegister.count({
          where: { organizationId, active: true },
        });
        break;
      case 'locations':
        // Settled semantics (S11/S12): only active sites count against
        // the sites quota. Paused sites free their slot, and the
        // over-limit admin choice is judged on this same active count.
        value = await this.prisma.location.count({
          where: { organizationId, active: true },
        });
        break;
    }

    this.cache.set(cacheKey, {
      value,
      expiresAt: Date.now() + this.TTL_MS,
    });

    return value;
  }

  async checkLimit(
    type: LimitType,
    organizationId: string,
  ): Promise<{ allowed: boolean; current: number; limit: number }> {
    const status = await this.getLimitStatus(type, organizationId);
    return {
      allowed: !status.exceeded,
      current: status.current,
      limit: status.limit,
    };
  }

  /**
   * Takes the per-organization + resource advisory transaction lock that
   * serializes quota re-checks (S-05). Exposed on its own so callers that
   * only need the lock — e.g. a plan downgrade that must wait out in-flight
   * creates on the still-current plan — can take the same locks the creates
   * take, without running a quota check themselves.
   */
  async lockWithinTx(
    tx: Prisma.TransactionClient,
    type: LimitType,
    organizationId: string,
  ): Promise<void> {
    const lockKey = `plan-limit:${type}:${organizationId}`;
    // $executeRaw, not $queryRaw: pg_advisory_xact_lock returns void,
    // which Prisma cannot deserialize as a query result.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
  }

  /**
   * Re-checks the quota inside the caller's write transaction (S-05).
   *
   * The guard's pre-check cannot stop two concurrent creates from both
   * reading `limit - 1` and both inserting. So the write first takes a
   * per-organization + resource advisory transaction lock — always, even
   * on an unlimited plan, and before reading the plan — then reads the
   * plan: an unlimited plan returns at that point (holding the lock until
   * this transaction commits or rolls back, so a concurrent downgrade
   * waits out this create and then counts it), and a limited plan counts
   * fresh (never the 60s cache) while holding the lock: a concurrent
   * create waits on the lock until this transaction commits or rolls
   * back, then re-counts against the now-visible rows and is rejected at
   * the limit. Throws the same 403 payload as the guard.
   */
  async assertCanCreateWithinTx(
    tx: Prisma.TransactionClient,
    type: LimitType,
    organizationId: string,
    additional = 1,
  ): Promise<void> {
    await this.lockWithinTx(tx, type, organizationId);

    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { plan: true },
    });

    if (!org) {
      throw new ForbiddenException({
        message: `Plan limit exceeded for ${type}`,
        limit: 0,
        current: 0,
        exceeded: true,
        type,
      });
    }

    const plan = org.plan;
    if (!['BASIC', 'PRO'].includes(plan as string)) {
      throw new BadRequestException(`Invalid plan: ${plan}`);
    }
    const limit = PLAN_LIMITS[plan]?.[`max${this.capitalize(type)}`] ?? -1;
    if (limit === -1) {
      return;
    }

    const current = await this.countWithinTx(tx, type, organizationId);
    if (current + additional > limit) {
      throw new ForbiddenException({
        message: `Plan limit exceeded for ${type}`,
        limit,
        current,
        exceeded: true,
        type,
      });
    }
  }

  /** Fresh, uncached count through a transaction client (same rows `count` counts). */
  async countWithinTx(
    tx: Prisma.TransactionClient,
    type: LimitType,
    organizationId: string,
  ): Promise<number> {
    switch (type) {
      case 'users':
        return tx.organizationUser.count({ where: { organizationId } });
      case 'products':
        return tx.product.count({
          where: { organizationId, active: true },
        });
      case 'customers':
        return tx.customer.count({
          where: { organizationId, active: true },
        });
      case 'cashRegisters':
        return tx.cashRegister.count({
          where: { organizationId, active: true },
        });
      case 'locations':
        // Settled semantics (S11/S12), same as `count`: only active
        // sites count against the sites quota.
        return tx.location.count({
          where: { organizationId, active: true },
        });
    }
  }

  invalidateCache(type: LimitType, organizationId: string): void {
    const cacheKey = `${type}:${organizationId}`;
    this.cache.delete(cacheKey);
  }

  private capitalize(str: string): string {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }
}
