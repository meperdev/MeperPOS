import type { PlanType } from '@prisma/client';

/**
 * Fixed monthly price per plan (COP), per S3: "Precio fijo por plan +
 * período cubierto". Values set by the operator: "80k el pro 60k el basic".
 * `null` would mean "por definir" on the billing page.
 * The `Record<PlanType, ...>` shape is the guard: a plan added to the
 * database without a price entry fails the TypeScript build.
 *
 * A registered payment amount is deliberately NOT validated against this
 * constant yet; it only informs the billing page display. When a price is
 * set, validation can be added where the payment is recorded.
 */
export const PLAN_PRICES: Record<PlanType, number | null> = {
  BASIC: 60000,
  PRO: 80000,
};
