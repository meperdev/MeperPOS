import { toCheckoutCents } from "@/lib/pos-checkout-money";

export type PaymentType = "CASH" | "CARD" | "TRANSFER";
export type PaymentMethod = { type: PaymentType; amount: number };

const centsOf = (methods: PaymentMethod[]) =>
  methods.reduce((sum, method) => sum + toCheckoutCents(method.amount), 0);

/**
 * The methods that carry money. One left at zero is a row nobody filled in, not
 * a payment; when none has money they all stay, so the caller can say so.
 */
export function realTenders(methods: PaymentMethod[]): PaymentMethod[] {
  const funded = methods.filter((method) => toCheckoutCents(method.amount) > 0);
  return funded.length > 0 ? funded : methods;
}

/** What `type` would have to pay for the methods to match the total, in cents. */
export function restFor(
  type: PaymentType,
  methods: PaymentMethod[],
  totalCents: number,
): number {
  return Math.max(0, totalCents - centsOf(methods.filter((method) => method.type !== type)));
}

/** The method that takes the rest: the first one whose amount nobody wrote. */
export function restTaker(
  methods: PaymentMethod[],
  written: ReadonlySet<PaymentType>,
): PaymentType | undefined {
  return methods.find((method) => !written.has(method.type))?.type;
}

/** Gives the rest to its taker; without one, every amount was written and stays. */
export function balanceTenders(
  methods: PaymentMethod[],
  written: ReadonlySet<PaymentType>,
  totalCents: number,
): PaymentMethod[] {
  const taker = restTaker(methods, written);
  if (!taker) return methods;
  const amount = restFor(taker, methods, totalCents) / 100;
  return methods.map((method) => (method.type === taker ? { ...method, amount } : method));
}
