import type { PlanType } from '@prisma/client';

/**
 * Fixed price per plan (COP), per S3: "Precio fijo por plan + período
 * cubierto". Prices are still pending definition ("Lo defino después"), so
 * every entry is `null` = "por definir" until the operator sets a value here.
 * The `Record<PlanType, ...>` shape is the guard: a plan added to the
 * database without a price entry fails the TypeScript build.
 *
 * A registered payment amount is deliberately NOT validated against this
 * constant yet; it only informs the billing page display. When a price is
 * set, validation can be added where the payment is recorded.
 */
export const PLAN_PRICES: Record<PlanType, number | null> = {
  BASIC: null, // por definir
  PRO: null, // por definir
};
