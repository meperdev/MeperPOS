import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DianTaxCode } from '../common/utils/tax.util';
import {
  allocateSaleDiscount,
  type buildSaleQuote,
  toPersistedLineTax,
} from './sale-pricing';

export type PreparedSaleQuote = Readonly<{
  snapshot: Prisma.InputJsonObject & {
    readonly items: ReadonlyArray<{
      readonly productId: string;
      readonly quantity: number;
      readonly resolvedUnitPrice: string;
      readonly discountAmount: string;
      readonly taxRate: number;
      readonly taxCode: DianTaxCode | null;
      readonly costPriceSnapshot: string;
    }>;
    readonly agreedCustomerTotal: string;
    readonly discountAmount: string;
  };
  agreedCustomerTotal: Prisma.Decimal;
}>;

type QuoteItem = ReturnType<typeof buildSaleQuote>['items'][number];

const MAX_STORED_MONEY = 99999999.99;
const MAX_STORED_QUANTITY = 2147483647;

/** The catalog tribute codes a quote row may carry, mirroring the enum. */
const TAX_CODES: readonly string[] = [
  DianTaxCode.IVA,
  DianTaxCode.INC,
  DianTaxCode.ICA,
];

/** Normalize server numbers only at this Decimal(10,2) persistence boundary. */
function normalizeMoney(value: number | Prisma.Decimal): Prisma.Decimal {
  if (typeof value !== 'number' && !Prisma.Decimal.isDecimal(value)) {
    throw new BadRequestException('Quote money must be finite and nonnegative');
  }
  const amount = new Prisma.Decimal(value);
  if (!amount.isFinite() || amount.lt(0)) {
    throw new BadRequestException('Quote money must be finite and nonnegative');
  }
  const normalized = amount.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (normalized.greaterThan(MAX_STORED_MONEY)) {
    throw new BadRequestException('Quote money exceeds Decimal(10,2) storage');
  }
  return normalized;
}

/** Price normalized, frozen lines with the same discount and tax rules as cash. */
export function priceFinancedQuote(
  lines: ReadonlyArray<{
    subtotal: Prisma.Decimal;
    taxRate: number;
    taxCode: DianTaxCode | null;
  }>,
  discountAmount: Prisma.Decimal,
) {
  const subtotal = lines.reduce(
    (sum, line) => sum.plus(line.subtotal),
    new Prisma.Decimal(0),
  );
  if (discountAmount.gt(subtotal)) {
    return null;
  }

  const shares = allocateSaleDiscount(
    lines.map((line) => line.subtotal),
    discountAmount,
  );
  const pricedLines = lines.map((line, index) => {
    const base = line.subtotal.minus(shares[index]);
    const tax = toPersistedLineTax(
      line.taxCode,
      base.toNumber() * (line.taxRate / 100),
    );
    return { tax, total: base.plus(tax.taxAmount ?? 0) };
  });
  const taxAmount = pricedLines.reduce(
    (sum, line) => sum.plus(line.tax.taxAmount ?? 0),
    new Prisma.Decimal(0),
  );
  return {
    lines: pricedLines,
    subtotal,
    taxAmount,
    total: subtotal.plus(taxAmount).minus(discountAmount),
  };
}

/** Freeze the amounts before computing the debt that these exact rows support. */
export function prepareSaleQuoteForStorage(
  quote: ReturnType<typeof buildSaleQuote> & { discountAmount?: number },
): PreparedSaleQuote {
  if (!Array.isArray(quote.items) || quote.items.length === 0) {
    throw new BadRequestException('A stored quote requires at least one item');
  }

  const items = quote.items.map((item: QuoteItem) => {
    if (typeof item.productId !== 'string' || item.productId.trim() === '') {
      throw new BadRequestException(
        'Quote product IDs must be nonblank strings',
      );
    }
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity <= 0 ||
      item.quantity > MAX_STORED_QUANTITY
    ) {
      throw new BadRequestException(
        'Quote quantities must be positive Prisma Ints',
      );
    }
    if (
      typeof item.taxRate !== 'number' ||
      !Number.isFinite(item.taxRate) ||
      item.taxRate < 0 ||
      item.taxRate > 999.99 ||
      new Prisma.Decimal(item.taxRate).decimalPlaces() > 2
    ) {
      throw new BadRequestException('Quote tax rate must fit Decimal(5,2)');
    }
    // A quote row freezes the tribute code the rate was resolved under, and the
    // two have to agree: a code is only meaningful beside a positive rate, and a
    // taxed row with no code could never be completed as a fiscal document.
    // Refusing a disagreeing pair here keeps the completion validator a defence
    // in depth instead of the first place a bad quote is noticed.
    if (item.taxCode === null || item.taxCode === undefined) {
      if (item.taxRate !== 0) {
        throw new BadRequestException(
          'Quote tax rate requires a catalog DIAN tribute code',
        );
      }
    } else if (!TAX_CODES.includes(item.taxCode) || item.taxRate <= 0) {
      throw new BadRequestException(
        'Quote tax code must be a catalog DIAN tribute code with a positive rate',
      );
    }
    return Object.freeze({
      productId: item.productId,
      quantity: item.quantity,
      resolvedUnitPrice: normalizeMoney(item.resolvedUnitPrice).toFixed(2),
      discountAmount: normalizeMoney(item.discountAmount).toFixed(2),
      taxRate: item.taxRate,
      taxCode: item.taxCode,
      costPriceSnapshot: normalizeMoney(Number(item.costPriceSnapshot)).toFixed(
        2,
      ),
    });
  });
  const discountAmount = normalizeMoney(quote.discountAmount ?? 0);
  const lines = items.map((item) => ({
    subtotal: normalizeMoney(
      new Prisma.Decimal(item.resolvedUnitPrice)
        .times(item.quantity)
        .minus(item.discountAmount),
    ),
    taxRate: item.taxRate,
    taxCode: item.taxCode,
  }));
  const priced = priceFinancedQuote(lines, discountAmount);
  if (!priced) {
    throw new BadRequestException('El descuento no puede exceder el subtotal');
  }
  normalizeMoney(priced.subtotal);
  normalizeMoney(priced.taxAmount);
  const agreedCustomerTotal = normalizeMoney(priced.total);
  if (!agreedCustomerTotal.greaterThan(0)) {
    throw new BadRequestException('A stored quote requires a positive total');
  }
  const snapshot = Object.freeze({
    items: Object.freeze(items),
    agreedCustomerTotal: agreedCustomerTotal.toFixed(2),
    discountAmount: discountAmount.toFixed(2),
  });
  // Freeze only owned JSON/container objects; Decimal internals remain mutable.
  return Object.freeze({ snapshot, agreedCustomerTotal });
}
