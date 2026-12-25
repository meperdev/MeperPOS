import { ForbiddenException } from '@nestjs/common';
import type { PlanType } from '@prisma/client';

/**
 * Spec S10 — the plan → feature mapping, defined once.
 *
 * Electronic invoicing (DIAN) and WhatsApp (daily report and assistant) are
 * PRO-only: on BASIC both features behave as off, even when a stored setting
 * says on, so a downgrade needs no data migration. This table lives beside
 * the settings schema (not in `plan-limits/`, which owns numeric quotas) and
 * every gate — activation and runtime alike — reads it from here.
 */
export const PLAN_FEATURES = {
  BASIC: {
    electronicInvoicing: false,
    whatsapp: false,
  },
  PRO: {
    electronicInvoicing: true,
    whatsapp: true,
  },
} as const satisfies Record<PlanType, Record<PlanFeature, boolean>>;

export type PlanFeature = 'electronicInvoicing' | 'whatsapp';

/**
 * Whether `feature` is available on `plan`. Fail-closed: an unknown or
 * missing plan grants nothing, so a caller that forgets to select the plan
 * column turns the feature off instead of silently leaving it on.
 */
export function isPlanFeatureAvailable(
  plan: unknown,
  feature: PlanFeature,
): boolean {
  if (plan !== 'BASIC' && plan !== 'PRO') {
    return false;
  }
  return PLAN_FEATURES[plan][feature];
}

/**
 * The one rejection shape for a plan-gated feature, mirroring the plan-limit
 * errors (`{ message, exceeded: true, … }`) with `feature`/`plan` naming the
 * gate instead of a numeric quota.
 */
export function planFeatureForbidden(
  plan: unknown,
  feature: PlanFeature,
): ForbiddenException {
  const currentPlan = typeof plan === 'string' ? plan : 'desconocido';
  return new ForbiddenException({
    message: `La función «${feature}» requiere el plan Profesional; el plan actual es ${currentPlan}.`,
    feature,
    plan: typeof plan === 'string' ? plan : null,
    exceeded: true,
  });
}

/** Throws the plan-feature 403 unless `feature` is available on `plan`. */
export function assertPlanFeatureAvailable(
  plan: unknown,
  feature: PlanFeature,
): void {
  if (!isPlanFeatureAvailable(plan, feature)) {
    throw planFeatureForbidden(plan, feature);
  }
}
