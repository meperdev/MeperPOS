import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { buildSaleQuote } from './sale-pricing';
import { prepareSaleQuoteForStorage } from './sale-quote-storage';

type Quote = ReturnType<typeof buildSaleQuote>;
const makeRows = () => [
  {
    productId: 'first',
    quantity: 2,
    unitPrice: 10.005,
    discountAmount: 0.005,
    taxRate: 19,
    taxCode: 'IVA' as const,
    costPriceSnapshot: new Prisma.Decimal(5),
  },
  {
    productId: 'second',
    quantity: 1,
    unitPrice: 0,
    discountAmount: 0,
    taxRate: 0,
    taxCode: null,
    costPriceSnapshot: new Prisma.Decimal(0),
  },
];
const makeQuote = () => buildSaleQuote(makeRows());
const withItem = (patch: Partial<Quote['items'][number]>): Quote => {
  const quote = makeQuote();
  return { ...quote, items: [{ ...quote.items[0], ...patch }] };
};

// Pure quote coverage: no database or fiscal activation.
describe('prepareSaleQuoteForStorage', () => {
  it('owns a canonical JSON snapshot and one authoritative Decimal, from the normalized rows', () => {
    const prepared = prepareSaleQuoteForStorage(makeQuote());
    const json: Prisma.InputJsonObject = prepared.snapshot;
    expect(json).toBe(prepared.snapshot);
    expect(prepared.agreedCustomerTotal).toBeInstanceOf(Prisma.Decimal);
    expect(prepared.agreedCustomerTotal.toFixed(2)).toBe('23.81');
    expect(prepared.snapshot.agreedCustomerTotal).toBe(
      prepared.agreedCustomerTotal.toFixed(2),
    );
    // Future transaction callers reuse this instance, not a separate conversion.
    const loanData = { amount: prepared.agreedCustomerTotal };
    const intentData = { agreedCustomerTotal: prepared.agreedCustomerTotal };
    expect(loanData.amount).toBe(intentData.agreedCustomerTotal);
    expect(prepared.snapshot.items).toEqual([
      {
        productId: 'first',
        quantity: 2,
        resolvedUnitPrice: '10.01',
        discountAmount: '0.01',
        taxRate: 19,
        taxCode: 'IVA',
        costPriceSnapshot: '5.00',
      },
      {
        productId: 'second',
        quantity: 1,
        resolvedUnitPrice: '0.00',
        discountAmount: '0.00',
        taxRate: 0,
        taxCode: null,
        costPriceSnapshot: '0.00',
      },
    ]);
  });

  it.each<[number, string]>([
    [1.005, '1.01'],
    [2.675, '2.68'],
    [0.005, '0.01'],
    [1.004, '1.00'],
  ])('uses explicit HALF_UP for header and row money %s', (value, expected) => {
    const prepared = prepareSaleQuoteForStorage(
      withItem({
        resolvedUnitPrice: value,
        discountAmount: value,
        taxRate: 0,
        taxCode: null,
      }),
    );
    expect(prepared.snapshot.agreedCustomerTotal).toBe(expected);
    expect(prepared.snapshot.items[0].resolvedUnitPrice).toBe(expected);
    expect(prepared.snapshot.items[0].discountAmount).toBe(expected);
  });

  it('accepts a quote at the normalized Decimal(10,2) maximum', () => {
    const quote = withItem({
      resolvedUnitPrice: 99999999.994,
      discountAmount: 0,
      quantity: 1,
      taxRate: 0,
      taxCode: null,
    });
    const prepared = prepareSaleQuoteForStorage(quote);
    expect(prepared.agreedCustomerTotal.toFixed(2)).toBe('99999999.99');
    expect(prepared.snapshot.items[0].resolvedUnitPrice).toBe('99999999.99');
  });

  describe.each(['resolvedUnitPrice', 'discountAmount'] as const)(
    '%s eligibility',
    (field) => {
      it.each([-1, -0.001, NaN, Infinity, -Infinity, 99999999.995, 100000000])(
        'rejects invalid raw or post-rounding money %s as BadRequestException',
        (value) => {
          const quote = withItem({ [field]: value });
          expect(() => prepareSaleQuoteForStorage(quote)).toThrow(
            BadRequestException,
          );
        },
      );
    },
  );

  it.each([0, -0, 0.001, 0.004])(
    'rejects a quote made worthless by rounding unit price %s',
    (resolvedUnitPrice) => {
      expect(() =>
        prepareSaleQuoteForStorage(
          withItem({ resolvedUnitPrice, discountAmount: 0 }),
        ),
      ).toThrow('A stored quote requires a positive total');
    },
  );

  it('permits zero and mathematical negative zero for row money', () => {
    const quote = makeQuote();
    const prepared = prepareSaleQuoteForStorage({
      items: [quote.items[0], { ...quote.items[1], resolvedUnitPrice: -0 }],
    });
    expect(prepared.snapshot.items[1].resolvedUnitPrice).toBe('0.00');
    expect(prepared.snapshot.items[1].discountAmount).toBe('0.00');
  });

  it('rejects an empty quote', () => {
    expect(() => prepareSaleQuoteForStorage({ items: [] })).toThrow(
      BadRequestException,
    );
  });

  it.each([0, -1, 1.5, 2147483648, NaN, Infinity, -Infinity])(
    'rejects quantity %s outside the positive Prisma Int contract',
    (quantity) => {
      expect(() => prepareSaleQuoteForStorage(withItem({ quantity }))).toThrow(
        BadRequestException,
      );
    },
  );

  it('accepts the largest Prisma Int when its money fits', () => {
    const prepared = prepareSaleQuoteForStorage(
      withItem({
        quantity: 2147483647,
        resolvedUnitPrice: 0.01,
        discountAmount: 0,
        taxRate: 0,
        taxCode: null,
      }),
    );
    expect(prepared.snapshot.items[0].quantity).toBe(2147483647);
    expect(prepared.snapshot.agreedCustomerTotal).toBe('21474836.47');
  });

  it('rejects a discount larger than the frozen subtotal even when the old tax would cover it', () => {
    expect(() =>
      prepareSaleQuoteForStorage({
        ...makeQuote(),
        discountAmount: 21,
      }),
    ).toThrow('El descuento no puede exceder el subtotal');
  });

  it('refuses a subtotal outside storage even when the header discount makes the payable fit', () => {
    expect(() =>
      prepareSaleQuoteForStorage({
        ...withItem({
          resolvedUnitPrice: 60000000,
          discountAmount: 0,
          taxRate: 0,
          taxCode: null,
        }),
        discountAmount: 50000000,
      }),
    ).toThrow('Quote money exceeds Decimal(10,2) storage');
  });

  it('refuses a payable that overflows even when the line subtotal fits', () => {
    expect(() =>
      prepareSaleQuoteForStorage(
        withItem({
          resolvedUnitPrice: 99999999.99,
          quantity: 1,
          discountAmount: 0,
        }),
      ),
    ).toThrow('Quote money exceeds Decimal(10,2) storage');
  });

  it.each(['', ' ', '\t\n', null, undefined, 123])(
    'rejects blank or nonstring product ID %s',
    (productId) => {
      const quote = withItem({ productId: productId as unknown as string });
      expect(() => prepareSaleQuoteForStorage(quote)).toThrow(
        BadRequestException,
      );
    },
  );

  it('preserves nonblank ID text, row order and resolved tax/cost metadata', () => {
    const input = makeQuote();
    const quote = {
      ...input,
      taxRate: 19,
      items: input.items.map((item, index) => ({
        ...item,
        productId: ` ${item.productId} `,
        // The code and the rate stay a pair: the second row is untaxed.
        taxRate: index === 0 ? 19 : 0,
        costPriceSnapshot: new Prisma.Decimal(5),
      })),
    };
    const prepared = prepareSaleQuoteForStorage(quote);
    expect(Object.keys(prepared.snapshot).sort()).toEqual([
      'agreedCustomerTotal',
      'discountAmount',
      'items',
    ]);
    expect(prepared.snapshot.items.map((item) => item.productId)).toEqual([
      ' first ',
      ' second ',
    ]);
    for (const item of prepared.snapshot.items) {
      expect(Object.keys(item).sort()).toEqual([
        'costPriceSnapshot',
        'discountAmount',
        'productId',
        'quantity',
        'resolvedUnitPrice',
        'taxCode',
        'taxRate',
      ]);
    }
    expect(prepared.agreedCustomerTotal).not.toBe(
      quote.items[0].costPriceSnapshot,
    );
  });

  it('copies and freezes owned JSON and the prepared root, not input or Decimal internals', () => {
    const rows = makeRows();
    const quote = buildSaleQuote(rows);
    const input = {
      ...quote,
      items: quote.items.map((item) => ({ ...item })),
    };
    const prepared = prepareSaleQuoteForStorage(input);
    expect(prepared.snapshot).not.toBe(input);
    expect(prepared.snapshot.items).not.toBe(input.items);
    expect(prepared.snapshot.items[0]).not.toBe(input.items[0]);
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot)).toBe(true);
    expect(Object.isFrozen(prepared.snapshot.items)).toBe(true);
    expect(prepared.snapshot.items.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(prepared.agreedCustomerTotal)).toBe(false);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.items[0])).toBe(false);
    input.items[0].resolvedUnitPrice = 900;
    input.items[0].productId = 'changed';
    rows[0].unitPrice = 500;
    expect(prepared.snapshot.items[0].resolvedUnitPrice).toBe('10.01');
    expect(prepared.snapshot.items[0].productId).toBe('first');
    expect(prepared.agreedCustomerTotal.toFixed(2)).toBe('23.81');
    expect(quote.items[0].resolvedUnitPrice).toBe(10.005);
    expect(Reflect.set(prepared.snapshot.items[0], 'quantity', 9)).toBe(false);
  });

  it.each([-1, NaN, Infinity, 100000000])(
    'rejects invalid sale-wide discount %s',
    (discountAmount) => {
      expect(() =>
        prepareSaleQuoteForStorage({ ...makeQuote(), discountAmount }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([-1, NaN, Infinity, 1000, 0.001])(
    'rejects invalid resolved tax rate %s',
    (taxRate) => {
      expect(() => prepareSaleQuoteForStorage(withItem({ taxRate }))).toThrow(
        BadRequestException,
      );
    },
  );

  it.each([-1, NaN, Infinity, 100000000])(
    'rejects invalid resolved cost %s',
    (cost) => {
      const quote = withItem({ costPriceSnapshot: new Prisma.Decimal(cost) });
      expect(() => prepareSaleQuoteForStorage(quote)).toThrow(
        BadRequestException,
      );
    },
  );

  it('retains resolved line tax/cost metadata and a provided sale-wide discount', () => {
    const quote = makeQuote();
    const enriched = {
      ...quote,
      discountAmount: 10,
      items: quote.items.map((item, index) => ({
        ...item,
        taxRate: index === 0 ? 19 : 0,
        costPriceSnapshot: new Prisma.Decimal(index === 0 ? 5 : 0),
      })),
    };
    const prepared = prepareSaleQuoteForStorage(enriched);
    expect(Object.keys(prepared.snapshot).sort()).toEqual([
      'agreedCustomerTotal',
      'discountAmount',
      'items',
    ]);
    expect(prepared.snapshot).toMatchObject({ discountAmount: '10.00' });
    expect(prepared.snapshot.items[0]).toEqual(
      expect.objectContaining({
        taxRate: 19,
        taxCode: 'IVA',
        costPriceSnapshot: '5.00',
      }),
    );
    expect(Object.keys(prepared.snapshot.items[0]).sort()).toEqual([
      'costPriceSnapshot',
      'discountAmount',
      'productId',
      'quantity',
      'resolvedUnitPrice',
      'taxCode',
      'taxRate',
    ]);
  });

  // The quote owns the tribute code with the rate, so a later catalog edit
  // cannot change which tax the financed sale was agreed under.
  it('rejects a stored tax code outside the catalog enum', () => {
    const quote = makeQuote();
    const tampered = {
      ...quote,
      items: [{ ...quote.items[0], taxCode: 'IVA ' }],
    };
    expect(() => prepareSaleQuoteForStorage(tampered as never)).toThrow(
      BadRequestException,
    );
  });

  // A code beside a zero rate and a taxed row with no code can never be
  // completed as a fiscal document, so the boundary refuses both instead of
  // storing a quote that fails later, mid-financing.
  it('rejects a stored tax code that carries no rate', () => {
    expect(() =>
      prepareSaleQuoteForStorage(withItem({ taxCode: 'IVA', taxRate: 0 })),
    ).toThrow(BadRequestException);
  });

  it('rejects a stored tax rate that carries no code', () => {
    expect(() =>
      prepareSaleQuoteForStorage(withItem({ taxCode: null, taxRate: 19 })),
    ).toThrow(BadRequestException);
  });
});
