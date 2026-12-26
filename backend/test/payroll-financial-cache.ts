import {
  CacheService,
  reportCachePrefix,
} from '../src/common/services/cache.service';

/** The same post-commit rule applies to period and group payments and corrections. */
export function testPayrollFinancialCache<T>(
  setup: (expenseEnabled: boolean) => {
    cache: CacheService;
    transaction: jest.Mock<Promise<unknown>, [(tx: T) => Promise<unknown>]>;
    createExpense: jest.Mock;
    responseKeys: string[];
    write: (partial: boolean) => Promise<object>;
  },
) {
  const own = `${reportCachePrefix('financial', 'org')}range`;
  const other = `${reportCachePrefix('financial', 'other-org')}range`;

  function seeded(expenseEnabled: boolean) {
    const context = setup(expenseEnabled);
    context.cache.set(own, 'stale');
    context.cache.set(other, 'kept');
    return context;
  }

  describe('financial overview cache (mock transaction only)', () => {
    it('expires only this organization after the expense commits', async () => {
      const { cache, transaction, write, createExpense, responseKeys } =
        seeded(true);
      const run = transaction.getMockImplementation()!;
      transaction.mockImplementationOnce(async (fn) => {
        const value = await run(fn);
        expect(cache.get(own)).toBe('stale');
        return value;
      });

      const result = await write(false);
      expect(createExpense).toHaveBeenCalledTimes(1);
      expect(cache.get(own)).toBeNull();
      expect(cache.get(other)).toBe('kept');
      expect(Object.keys(result).sort()).toEqual(responseKeys);
    });

    it('keeps the entry and the error when the commit fails', async () => {
      const { cache, transaction, write, createExpense } = seeded(true);
      const run = transaction.getMockImplementation()!;
      const failure = new Error('commit failed');
      transaction.mockImplementationOnce(async (fn) => {
        await run(fn);
        throw failure;
      });

      await expect(write(false)).rejects.toBe(failure);
      expect(createExpense).toHaveBeenCalledTimes(1);
      expect(cache.get(own)).toBe('stale');
      expect(cache.get(other)).toBe('kept');
    });

    it.each([
      { name: 'a partial payment', partial: true, expenseEnabled: true },
      {
        name: 'a completion without expense',
        partial: false,
        expenseEnabled: false,
      },
    ])('keeps the entry after $name', async ({ partial, expenseEnabled }) => {
      const { cache, write, createExpense } = seeded(expenseEnabled);
      await expect(write(partial)).resolves.toMatchObject({
        status: partial ? 'PENDING' : 'COMPLETED',
      });
      expect(createExpense).not.toHaveBeenCalled();
      expect(cache.get(own)).toBe('stale');
      expect(cache.get(other)).toBe('kept');
    });
  });
}
