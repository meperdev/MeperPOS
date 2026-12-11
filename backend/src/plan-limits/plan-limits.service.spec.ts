import { PlanType } from '@prisma/client';
import { ForbiddenException } from '@nestjs/common';
import { PlanLimitService } from './plan-limits.service';
import { PLAN_LIMITS } from './plan-limits.constants';

describe('PlanLimitService', () => {
  let service: PlanLimitService;

  const prismaMock = {
    organization: {
      findUnique: jest.fn(),
    },
    organizationUser: {
      count: jest.fn(),
    },
    product: {
      count: jest.fn(),
    },
    customer: {
      count: jest.fn(),
    },
    cashRegister: {
      count: jest.fn(),
    },
    location: {
      count: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    service = new PlanLimitService(prismaMock as never);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('PLAN_LIMITS constants', () => {
    it('BASIC plan has correct limits', () => {
      expect(PLAN_LIMITS.BASIC.maxUsers).toBe(5);
      expect(PLAN_LIMITS.BASIC.maxProducts).toBe(1000);
      expect(PLAN_LIMITS.BASIC.maxCustomers).toBe(-1);
      expect(PLAN_LIMITS.BASIC.maxCashRegisters).toBe(2);
      expect(PLAN_LIMITS.BASIC.maxLocations).toBe(2);
      expect(PLAN_LIMITS.BASIC.hasForceClose).toBe(false);
    });

    it('PRO plan has unlimited limits except sites', () => {
      expect(PLAN_LIMITS.PRO.maxUsers).toBe(-1);
      expect(PLAN_LIMITS.PRO.maxProducts).toBe(-1);
      expect(PLAN_LIMITS.PRO.maxCustomers).toBe(-1);
      expect(PLAN_LIMITS.PRO.maxCashRegisters).toBe(-1);
      expect(PLAN_LIMITS.PRO.maxLocations).toBe(5);
      expect(PLAN_LIMITS.PRO.hasForceClose).toBe(true);
    });

    // The table is typed `Record<PlanType, PlanLimits>`, so a plan missing here
    // is a compile error; this pins the runtime side of the same promise.
    it('prices every PlanType in the database enum', () => {
      expect(Object.keys(PLAN_LIMITS).sort()).toEqual(
        Object.values(PlanType).sort(),
      );
    });

    it('keeps the same shape for every plan', () => {
      const shape = Object.keys(PLAN_LIMITS.BASIC).sort();
      for (const plan of Object.values(PlanType)) {
        expect(Object.keys(PLAN_LIMITS[plan]).sort()).toEqual(shape);
      }
    });
  });

  describe('getLimitStatus', () => {
    it('returns exceeded=false for PRO plan (unlimited)', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'PRO' });
      prismaMock.organizationUser.count.mockResolvedValue(999);

      const result = await service.getLimitStatus('users', 'org-1');

      expect(result.exceeded).toBe(false);
      expect(result.limit).toBe(-1);
      expect(result.warningAt).toBe(Number.POSITIVE_INFINITY);
    });

    it('returns exceeded=true when count >= BASIC limit', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.product.count.mockResolvedValue(1000);

      const result = await service.getLimitStatus('products', 'org-1');

      expect(result.exceeded).toBe(true);
      expect(result.limit).toBe(1000);
      expect(result.current).toBe(1000);
      expect(result.warningAt).toBe(800);
    });

    it('returns warning state at 80% of limit', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.product.count.mockResolvedValue(850);

      const result = await service.getLimitStatus('products', 'org-1');

      expect(result.exceeded).toBe(false);
      expect(result.current).toBe(850);
      expect(result.limit).toBe(1000);
      expect(result.warningAt).toBe(800);
    });

    it('treats BASIC customers as unlimited', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.customer.count.mockResolvedValue(9999);

      const result = await service.getLimitStatus('customers', 'org-1');

      expect(result.exceeded).toBe(false);
      expect(result.limit).toBe(-1);
      expect(result.current).toBe(9999);
      expect(result.warningAt).toBe(Number.POSITIVE_INFINITY);
    });

    it('counts sites against the locations limit on BASIC and PRO', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.location.count.mockResolvedValue(2);

      await expect(
        service.getLimitStatus('locations', 'org-1'),
      ).resolves.toMatchObject({
        type: 'locations',
        current: 2,
        limit: 2,
        exceeded: true,
        mustChoose: false,
      });

      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'PRO' });
      prismaMock.location.count.mockResolvedValue(5);

      await expect(
        service.getLimitStatus('locations', 'org-2'),
      ).resolves.toMatchObject({
        type: 'locations',
        current: 5,
        limit: 5,
        exceeded: true,
        mustChoose: false,
      });

      // Strictly over the limit forces the admin choice (S12).
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.location.count.mockResolvedValue(3);
      await expect(
        service.getLimitStatus('locations', 'org-3'),
      ).resolves.toMatchObject({ current: 3, limit: 2, mustChoose: true });
    });

    it('returns exceeded for missing organization', async () => {
      prismaMock.organization.findUnique.mockResolvedValue(null);

      const result = await service.getLimitStatus('users', 'org-missing');

      expect(result.exceeded).toBe(true);
      expect(result.limit).toBe(0);
    });
  });

  describe('count with cache', () => {
    it('counts users correctly', async () => {
      prismaMock.organizationUser.count.mockResolvedValue(2);

      const result = await service.count('users', 'org-1');

      expect(result).toBe(2);
      expect(prismaMock.organizationUser.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1' },
      });
    });

    it('counts products with active filter', async () => {
      prismaMock.product.count.mockResolvedValue(50);

      const result = await service.count('products', 'org-1');

      expect(result).toBe(50);
      expect(prismaMock.product.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('counts customers with active filter', async () => {
      prismaMock.customer.count.mockResolvedValue(30);

      const result = await service.count('customers', 'org-1');

      expect(result).toBe(30);
      expect(prismaMock.customer.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('counts cashRegisters with active filter', async () => {
      prismaMock.cashRegister.count.mockResolvedValue(1);

      const result = await service.count('cashRegisters', 'org-1');

      expect(result).toBe(1);
      expect(prismaMock.cashRegister.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('counts active sites of the org (S11)', async () => {
      prismaMock.location.count.mockResolvedValue(2);

      const result = await service.count('locations', 'org-1');

      expect(result).toBe(2);
      expect(prismaMock.location.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('returns cached value within TTL', async () => {
      prismaMock.product.count.mockResolvedValue(10);

      const first = await service.count('products', 'org-1');
      expect(first).toBe(10);
      expect(prismaMock.product.count).toHaveBeenCalledTimes(1);

      const second = await service.count('products', 'org-1');
      expect(second).toBe(10);
      expect(prismaMock.product.count).toHaveBeenCalledTimes(1); // cache hit
    });

    it('refreshes cache after TTL expires', async () => {
      prismaMock.product.count
        .mockResolvedValueOnce(10)
        .mockResolvedValueOnce(20);

      const first = await service.count('products', 'org-1');
      expect(first).toBe(10);

      jest.advanceTimersByTime(61_000); // 60s TTL + 1s buffer

      const second = await service.count('products', 'org-1');
      expect(second).toBe(20);
      expect(prismaMock.product.count).toHaveBeenCalledTimes(2);
    });
  });

  describe('checkLimit', () => {
    it('returns allowed=true when under limit', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.cashRegister.count.mockResolvedValue(1);

      const result = await service.checkLimit('cashRegisters', 'org-1');

      expect(result.allowed).toBe(true);
      expect(result.current).toBe(1);
      expect(result.limit).toBe(2);
    });

    it('returns allowed=false when at limit', async () => {
      prismaMock.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      prismaMock.cashRegister.count.mockResolvedValue(2);

      const result = await service.checkLimit('cashRegisters', 'org-1');

      expect(result.allowed).toBe(false);
      expect(result.current).toBe(2);
      expect(result.limit).toBe(2);
    });
  });

  describe('assertCanCreateWithinTx', () => {
    const makeTx = () => ({
      $queryRaw: jest.fn().mockResolvedValue([{ pg_advisory_xact_lock: null }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      organization: { findUnique: jest.fn() },
      organizationUser: { count: jest.fn() },
      product: { count: jest.fn() },
      customer: { count: jest.fn() },
      cashRegister: { count: jest.fn() },
      location: { count: jest.fn() },
    });

    it('takes the per-organization advisory lock and allows a create under quota (fresh count)', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.product.count.mockResolvedValue(999);

      await expect(
        service.assertCanCreateWithinTx(tx as never, 'products', 'org-1'),
      ).resolves.toBeUndefined();

      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.product.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('rejects at quota inside the transaction even when the cache is stale-low', async () => {
      prismaMock.product.count.mockResolvedValue(999);
      await service.count('products', 'org-1'); // primes cache at 999

      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.product.count.mockResolvedValue(1000);

      const error = await service
        .assertCanCreateWithinTx(tx as never, 'products', 'org-1')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        limit: 1000,
        current: 1000,
        exceeded: true,
        type: 'products',
      });
    });

    it('rejects when the requested batch would exceed the quota', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.product.count.mockResolvedValue(999);

      await expect(
        service.assertCanCreateWithinTx(tx as never, 'products', 'org-1', 2),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows any count on an unlimited PRO plan but still takes the advisory lock first (and does not count)', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'PRO' });
      tx.product.count.mockResolvedValue(999);

      await expect(
        service.assertCanCreateWithinTx(tx as never, 'products', 'org-1'),
      ).resolves.toBeUndefined();
      // The lock is taken first, always, so an in-flight PRO create holds
      // it until commit and a downgrade waits out (then counts) that create
      // instead of letting it escape under BASIC (S5). No count is needed
      // on an unlimited plan.
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.product.count).not.toHaveBeenCalled();
    });

    it('counts memberships for the users quota', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.organizationUser.count.mockResolvedValue(5);

      await expect(
        service.assertCanCreateWithinTx(tx as never, 'users', 'org-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.organizationUser.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1' },
      });
    });

    it('counts every site for the locations quota', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.location.count.mockResolvedValue(2);

      const error = await service
        .assertCanCreateWithinTx(tx as never, 'locations', 'org-1')
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        message: 'Plan limit exceeded for locations',
        limit: 2,
        current: 2,
        exceeded: true,
        type: 'locations',
      });
      expect(tx.location.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', active: true },
      });
    });

    it('allows any customer count on BASIC (unlimited) without counting', async () => {
      const tx = makeTx();
      tx.organization.findUnique.mockResolvedValue({ plan: 'BASIC' });
      tx.customer.count.mockResolvedValue(9999);

      await expect(
        service.assertCanCreateWithinTx(tx as never, 'customers', 'org-1'),
      ).resolves.toBeUndefined();
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.customer.count).not.toHaveBeenCalled();
    });
  });

  describe('lockWithinTx', () => {
    it('takes exactly the per-organization advisory lock used by assertCanCreateWithinTx', async () => {
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
      };

      await expect(
        service.lockWithinTx(tx as never, 'products', 'org-1'),
      ).resolves.toBeUndefined();

      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      const [strings, lockKey] = tx.$executeRaw.mock.calls[0] as unknown as [
        TemplateStringsArray,
        string,
      ];
      expect(strings.join('?')).toBe(
        'SELECT pg_advisory_xact_lock(hashtext(?))',
      );
      expect(lockKey).toBe('plan-limit:products:org-1');
    });
  });

  describe('invalidateCache', () => {
    it('removes cache entry', async () => {
      prismaMock.product.count.mockResolvedValue(10);

      await service.count('products', 'org-1');
      expect(prismaMock.product.count).toHaveBeenCalledTimes(1);

      service.invalidateCache('products', 'org-1');

      await service.count('products', 'org-1');
      expect(prismaMock.product.count).toHaveBeenCalledTimes(2);
    });
  });
});
