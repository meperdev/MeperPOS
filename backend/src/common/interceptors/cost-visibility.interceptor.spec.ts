import { Readable } from 'node:stream';
import { ExecutionContext, StreamableFile } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { firstValueFrom, of } from 'rxjs';
import {
  COST_FIELDS,
  CostVisibilityInterceptor,
} from './cost-visibility.interceptor';

async function answerFor(role: string | undefined, body: unknown) {
  const context = {
    switchToHttp: () => ({
      getRequest: () => (role === undefined ? {} : { user: { role } }),
    }),
  } as unknown as ExecutionContext;
  return firstValueFrom(
    new CostVisibilityInterceptor().intercept(context, {
      handle: () => of(body),
    }),
  );
}

const paged = () => ({
  data: [
    {
      id: 's1',
      items: [
        {
          costPriceSnapshot: '10',
          unitPrice: '20',
          product: { costPrice: '10', salePrice: '20' },
        },
      ],
    },
  ],
  meta: { total: 1 },
});

describe('CostVisibilityInterceptor (S51)', () => {
  it('removes every listed field, at any depth, from a cashier answer', async () => {
    const everyField = Object.fromEntries(
      COST_FIELDS.map((field) => [field, '1']),
    );

    expect(COST_FIELDS).toEqual(
      expect.arrayContaining([
        'costPrice',
        'costPriceSnapshot',
        'unitCost',
        'grossProfit',
        'netProfit',
        'stockValue',
      ]),
    );
    await expect(
      answerFor('CASHIER', [{ nested: { ...everyField, name: 'x' } }]),
    ).resolves.toStrictEqual([{ nested: { name: 'x' } }]);
    await expect(answerFor('CASHIER', paged())).resolves.toStrictEqual({
      data: [
        {
          id: 's1',
          items: [{ unitPrice: '20', product: { salePrice: '20' } }],
        },
      ],
      meta: { total: 1 },
    });
  });

  it('copies: what the service returned keeps its costs', async () => {
    const body = paged();

    await answerFor('CASHIER', body);

    expect(body).toStrictEqual(paged());
  });

  it('hands Decimal, Date, Buffer, streams, files, null and primitives over untouched', async () => {
    const values = {
      decimal: new Prisma.Decimal('10.50'),
      date: new Date('2026-01-02T03:04:05Z'),
      buffer: Buffer.from('abc'),
      stream: Readable.from(['a']),
      file: new StreamableFile(Buffer.from('a')),
      nothing: null,
      missing: undefined,
      text: 'costPrice',
      amount: 0,
      flag: false,
    };

    const answer = (await answerFor('CASHIER', values)) as typeof values;

    for (const key of Object.keys(values) as (keyof typeof values)[]) {
      expect(answer[key]).toBe(values[key]);
    }
    await expect(answerFor('CASHIER', values.decimal)).resolves.toBe(
      values.decimal,
    );
    await expect(answerFor('CASHIER', values.file)).resolves.toBe(values.file);
    await expect(answerFor('CASHIER', null)).resolves.toBeNull();
    await expect(answerFor('CASHIER', undefined)).resolves.toBeUndefined();
  });

  it.each(['ADMIN', 'OWNER', 'INVENTORY_USER', 'SUPER_ADMIN', undefined])(
    'leaves the answer of %s as it is',
    async (role) => {
      const body = paged();

      await expect(answerFor(role, body)).resolves.toBe(body);
    },
  );
});
