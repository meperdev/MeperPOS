import { BadRequestException } from '@nestjs/common';
import { classifyPublicError } from '../common/errors/public-error.model';
import { SalesService } from './sales.service';

// T3b: the site ledger is proven against real PostgreSQL in
// `inventory/site-stock.postgres.spec.ts` and
// `sales-site-stock.postgres.spec.ts`. These unit specs assert the delta
// `SalesService` requests, not the ledger's SQL.
jest.mock('../inventory/site-stock', () => ({
  applySiteStockDelta: jest.fn(() =>
    Promise.resolve({ applied: true, created: false }),
  ),
  resolveDefaultSiteWithin: jest.fn(() => Promise.resolve('site-default')),
}));

/**
 * S3 / D1: a mixed payment must never let the POS sell above the final price.
 * A sale may only overpay when the overpayment can come back as change, so
 * `SalesService.create` requires cash and, on a positive total, every tender to be needed:
 * one that could be removed while the rest still covers the total is an
 * overpayment the customer never made. The persisted `change` is the overpaid
 * amount itself, not `cashPaid - total` (a transfer on top of exact cash used to
 * hide the surplus).
 */
describe('SalesService payment rule (S3)', () => {
  const issuedAt = new Date('2026-11-19T15:00:00.000Z');

  const productFor = (total: number) => ({
    id: 'prod-1',
    name: 'Payment fixture',
    type: 'PRODUCT' as const,
    tracksStock: true,
    active: true,
    costPrice: 0,
    salePrice: total,
    taxable: false,
    taxRate: 0,
    taxCode: null,
    stock: 10,
    category: { taxable: false, defaultTaxRate: null, defaultTaxCode: null },
  });

  const buildTx = () => ({
    sale: { create: jest.fn() },
    organization: {
      findFirst: jest.fn().mockResolvedValue({
        taxId: '900123456',
        plan: 'PRO',
        settings: { electronicInvoicing: { enabled: true } },
      }),
    },
    fiscalDocument: { create: jest.fn().mockResolvedValue({ id: 'fiscal-1' }) },
    saleItem: { create: jest.fn() },
    product: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ stock: 10, reservedStock: 0, version: 0 }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    inventoryMovement: { create: jest.fn() },
    payment: { create: jest.fn() },
    auditLog: { create: jest.fn() },
  });

  type Tx = ReturnType<typeof buildTx>;

  let service: SalesService;
  let tx: Tx;
  const prismaMock = {
    $transaction: jest.fn(),
    sale: { findFirst: jest.fn() },
    product: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
  };
  const cacheMock = { clear: jest.fn() };
  const settingsServiceMock = { find: jest.fn() };
  const sequenceServiceMock = { nextNumber: jest.fn() };
  const receiptsServiceMock = { generateSaleReceiptPdf: jest.fn() };

  /** Primes a sale with a catalog price and an optional sale-wide discount. */
  const prime = (
    basePrice: number,
    payments: Array<{ method: string; amount: number }>,
    discountAmount = 0,
  ) => {
    tx = buildTx();
    prismaMock.$transaction.mockImplementation(
      async (callback: (client: unknown) => unknown) => callback(tx),
    );
    sequenceServiceMock.nextNumber.mockResolvedValue({
      number: 88,
      formatted: '88',
    });
    prismaMock.product.findFirst.mockResolvedValue(productFor(basePrice));
    tx.sale.create.mockResolvedValue({
      id: 'sale-new',
      saleNumber: 88,
      createdAt: issuedAt,
    });
    prismaMock.sale.findFirst.mockResolvedValue({
      id: 'sale-new',
      saleNumber: 88,
      userId: 'user-1',
      user: { id: 'user-1', name: 'User', email: 'user@example.com' },
      customer: null,
      items: [],
      payments: [],
    });

    const create = (
      price: { expectedUnitPrice?: number; unitPrice?: number } = {},
    ) =>
      service.create(
        {
          items: [
            { productId: 'prod-1', quantity: 1, discountAmount: 0, ...price },
          ],
          discountAmount,
          payments: payments as never,
        },
        'user-1',
        'org-1',
      );

    return { create };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SalesService(
      prismaMock as never,
      cacheMock as never,
      settingsServiceMock as never,
      sequenceServiceMock as never,
      receiptsServiceMock as never,
    );
  });

  describe('zero-price sales', () => {
    it('rejects a sale that starts at zero before numbering or changing stock', async () => {
      const { create } = prime(0, [{ method: 'CASH', amount: 1000 }]);

      await expect(create()).rejects.toMatchObject({
        response: {
          statusCode: 400,
          message:
            'La venta debe incluir al menos una línea con precio base mayor que $0',
        },
      });
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(sequenceServiceMock.nextNumber).not.toHaveBeenCalled();
      expect(cacheMock.clear).not.toHaveBeenCalled();
    });

    it('continues to accept a 100% catalog promotion on a positive price', async () => {
      const { create } = prime(1000, [{ method: 'CASH', amount: 1000 }]);
      prismaMock.product.findFirst.mockResolvedValue({
        ...productFor(1000),
        promotionType: 'PERCENTAGE',
        promotionValue: 100,
      });

      await expect(create()).resolves.toMatchObject({ id: 'sale-new' });
      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            total: 0,
            amountPaid: 1000,
            change: 1000,
          }),
        }),
      );
      expect(tx.inventoryMovement.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('confirmation of the catalog price', () => {
    it('rejects a changed confirmed unit price before allocating a sale number', async () => {
      const { create } = prime(1000, [{ method: 'CASH', amount: 1000 }]);

      await expect(
        create({ expectedUnitPrice: 999.99 }).catch(classifyPublicError),
      ).resolves.toMatchObject({
        status: 409,
        code: 'SALE_PRICE_CHANGED',
        message:
          'El precio de un producto cambió. Revisa el carrito antes de cobrar.',
      });
      expect(sequenceServiceMock.nextNumber).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(cacheMock.clear).not.toHaveBeenCalled();
    });

    it('does not accept a catalog assertion and a requested override together', async () => {
      const { create } = prime(1000, [{ method: 'CASH', amount: 1000 }]);

      await expect(
        create({ expectedUnitPrice: 1000, unitPrice: 1000 }),
      ).rejects.toMatchObject({
        status: 400,
        message:
          'No se puede confirmar y modificar el precio de la misma línea',
      });
      expect(sequenceServiceMock.nextNumber).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('accepts an unchanged catalog assertion without auditing an override', async () => {
      const { create } = prime(1000, [{ method: 'CASH', amount: 1000 }]);

      await expect(create({ expectedUnitPrice: 1000 })).resolves.toMatchObject({
        id: 'sale-new',
      });
      expect(tx.auditLog.create).not.toHaveBeenCalled();
    });
  });

  describe('valid overpayments', () => {
    it('stores the surplus of a single cash tender as change', async () => {
      const { create } = prime(12931, [{ method: 'CASH', amount: 50000 }]);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid: 50000, change: 37069 }),
        }),
      );
      // The fiscal snapshot describes the sale it belongs to.
      expect(
        tx.fiscalDocument.create.mock.calls[0][0].data.snapshot,
      ).toMatchObject({
        amountPaid: '50000.00',
        change: '37069.00',
      });
    });

    it('stores the overpaid amount when a cash tender tops up a transfer', async () => {
      const { create } = prime(112931, [
        { method: 'TRANSFER', amount: 100000 },
        { method: 'CASH', amount: 20000 },
      ]);

      prismaMock.sale.findFirst.mockImplementation(async () => {
        const { amountPaid, change } = tx.sale.create.mock.calls[0][0].data;
        return { id: 'sale-new', amountPaid, change, items: [], payments: [] };
      });

      await expect(create()).resolves.toMatchObject({
        id: 'sale-new',
        amountPaid: 120000,
        change: 7069,
      });

      // paid 120.000 - total 112.931 = 7.069 in change; both tenders are needed
      // (100.000 alone and 20.000 alone each leave the total uncovered).
      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid: 120000, change: 7069 }),
        }),
      );
      expect(tx.payment.create).toHaveBeenCalledTimes(2);
      expect(
        tx.fiscalDocument.create.mock.calls[0][0].data.snapshot,
      ).toMatchObject({
        amountPaid: '120000.00',
        change: '7069.00',
      });
    });

    it('hands a cash tender back as change on a sale with nothing to collect', async () => {
      // A fully discounted sale (SEC-015) has total 0: no tender can be
      // "needed", so the needed-tender rule cannot apply. Cash still goes back.
      const { create } = prime(1000, [{ method: 'CASH', amount: 1000 }], 1000);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid: 1000, change: 1000 }),
        }),
      );
    });

    it('stores no change when an exact split covers the total', async () => {
      const { create } = prime(112931, [
        { method: 'TRANSFER', amount: 100000 },
        { method: 'CASH', amount: 12931 },
      ]);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid: 112931, change: null }),
        }),
      );
    });

    it('stores no change when a single cash tender matches the total', async () => {
      const { create } = prime(112931, [{ method: 'CASH', amount: 112931 }]);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ change: null }),
        }),
      );
    });

    it('accepts a zero-amount tender on an exactly paid sale, as the DTO allows it', async () => {
      const { create } = prime(112931, [
        { method: 'CASH', amount: 112931 },
        { method: 'CARD', amount: 0 },
      ]);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid: 112931, change: null }),
        }),
      );
    });
  });

  // S49: cash that covers the total by itself is accepted next to a card or a
  // transfer. Each payment keeps what was handed over; the change is the
  // surplus. The first row used to be refused as "not needed" (S3/D1).
  describe('change in a mixed payment (S49)', () => {
    it.each([
      {
        name: 'the reported S3/D1 split: exact cash plus a transfer',
        total: 112931,
        payments: [
          { method: 'CASH', amount: 112931 },
          { method: 'TRANSFER', amount: 100000 },
        ],
        amountPaid: 212931,
        change: 100000,
      },
      {
        name: 'a card and a bill that covers the total',
        total: 83300,
        payments: [
          { method: 'CARD', amount: 20000 },
          { method: 'CASH', amount: 100000 },
        ],
        amountPaid: 120000,
        change: 36700,
      },
      {
        name: 'card plus transfer one cent below the total',
        total: 83300,
        payments: [
          { method: 'CARD', amount: 40000 },
          { method: 'TRANSFER', amount: 43299.99 },
          { method: 'CASH', amount: 83300 },
        ],
        amountPaid: 166599.99,
        change: 83299.99,
      },
      {
        name: 'three methods where the cash alone does not cover the total',
        total: 83300,
        payments: [
          { method: 'CARD', amount: 30000 },
          { method: 'TRANSFER', amount: 10000 },
          { method: 'CASH', amount: 60000 },
        ],
        amountPaid: 100000,
        change: 16700,
      },
    ])('accepts $name', async ({ total, payments, amountPaid, change }) => {
      const { create } = prime(total, payments);

      await create();

      expect(tx.sale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amountPaid, change }),
        }),
      );
      expect(tx.payment.create.mock.calls).toEqual(
        payments.map((payment) => [{ data: expect.objectContaining(payment) }]),
      );
    });
  });

  describe('rejected overpayments', () => {
    it('rejects a non-cash tender on an overpaid zero-total sale', async () => {
      const { create } = prime(
        1000,
        [
          { method: 'CASH', amount: 1000 },
          { method: 'CARD', amount: 1000 },
        ],
        1000,
      );

      await expect(create()).rejects.toThrow(
        'Payment CARD (1000) is not needed: the other payments already cover the total (0)',
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    // S49: card and transfer that already cover the total leave the cash over.
    it.each([
      {
        name: 'card plus transfer equal the total with cash on top',
        payments: [
          { method: 'CARD', amount: 40000 },
          { method: 'TRANSFER', amount: 43300 },
          { method: 'CASH', amount: 1000 },
        ],
        surplus: 'CASH (1000)',
      },
      {
        name: 'the card alone exceeds the total',
        payments: [
          { method: 'CARD', amount: 90000 },
          { method: 'CASH', amount: 10000 },
        ],
        surplus: 'CASH (10000)',
      },
    ])('rejects cash when $name (S49)', async ({ payments, surplus }) => {
      const { create } = prime(83300, payments);

      await expect(create()).rejects.toThrow(
        new BadRequestException(
          `Payment ${surplus} is not needed: the other payments already cover the total (83300)`,
        ),
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('rejects an overpayment with no cash tender, since no change can be given', async () => {
      const { create } = prime(112931, [{ method: 'CARD', amount: 120000 }]);

      await expect(create()).rejects.toThrow(
        new BadRequestException(
          'Change (7069) can only be handed back in cash: card and transfer payments never return change',
        ),
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('rejects an overpayment split between a transfer and a card', async () => {
      const { create } = prime(112931, [
        { method: 'TRANSFER', amount: 50000 },
        { method: 'CARD', amount: 70000 },
      ]);

      await expect(create()).rejects.toThrow(
        new BadRequestException(
          'Change (7069) can only be handed back in cash: card and transfer payments never return change',
        ),
      );
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('rejects a zero-amount tender that adds nothing to an overpaid sale', async () => {
      const { create } = prime(112931, [
        { method: 'CASH', amount: 120000 },
        { method: 'CARD', amount: 0 },
      ]);

      await expect(create()).rejects.toThrow(
        new BadRequestException(
          'Payment CARD (0) is not needed: the other payments already cover the total (112931)',
        ),
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('underpayment (unchanged)', () => {
    it('keeps rejecting a payment below the total with the original message', async () => {
      const { create } = prime(112931, [{ method: 'CASH', amount: 100000 }]);

      await expect(create()).rejects.toThrow(
        new BadRequestException(
          'Total paid (100000) is less than total (112931)',
        ),
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });
});
