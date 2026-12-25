import { ForbiddenException } from '@nestjs/common';
import {
  PLAN_FEATURES,
  assertPlanFeatureAvailable,
  isPlanFeatureAvailable,
} from './plan-features';
import { isElectronicInvoicingActiveForPlan } from './schema';

/**
 * Spec S10 — electronic invoicing (DIAN) and WhatsApp (daily reports and the
 * assistant) are PRO-only. The mapping lives once, here, so every gate reads
 * the same table instead of re-deciding what BASIC may do.
 */
describe('PLAN_FEATURES (S10)', () => {
  it('gates electronic invoicing and WhatsApp to PRO only', () => {
    expect(PLAN_FEATURES.BASIC).toEqual({
      electronicInvoicing: false,
      whatsapp: false,
    });
    expect(PLAN_FEATURES.PRO).toEqual({
      electronicInvoicing: true,
      whatsapp: true,
    });
    expect(Object.keys(PLAN_FEATURES).sort()).toEqual(['BASIC', 'PRO']);
  });

  it('answers availability from the one mapping, fail-closed for unknown plans', () => {
    expect(isPlanFeatureAvailable('PRO', 'electronicInvoicing')).toBe(true);
    expect(isPlanFeatureAvailable('PRO', 'whatsapp')).toBe(true);
    expect(isPlanFeatureAvailable('BASIC', 'electronicInvoicing')).toBe(false);
    expect(isPlanFeatureAvailable('BASIC', 'whatsapp')).toBe(false);
    expect(isPlanFeatureAvailable(undefined, 'whatsapp')).toBe(false);
    expect(isPlanFeatureAvailable(null, 'whatsapp')).toBe(false);
    expect(isPlanFeatureAvailable('ENTERPRISE', 'whatsapp')).toBe(false);
  });

  it('throws the stable plan-limit-shaped 403 for a BASIC feature', () => {
    let error: unknown;
    try {
      assertPlanFeatureAvailable('BASIC', 'whatsapp');
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      feature: 'whatsapp',
      plan: 'BASIC',
      exceeded: true,
    });
    expect(
      ((error as ForbiddenException).getResponse() as { message: string })
        .message,
    ).toContain('Profesional');
  });

  it('lets a PRO organization through', () => {
    expect(() =>
      assertPlanFeatureAvailable('PRO', 'electronicInvoicing'),
    ).not.toThrow();
    expect(() => assertPlanFeatureAvailable('PRO', 'whatsapp')).not.toThrow();
  });

  it('reads the stored invoicing flag through the plan: on + BASIC is off at runtime', () => {
    const storedOn = { electronicInvoicing: { enabled: true } };
    expect(isElectronicInvoicingActiveForPlan(storedOn, 'PRO')).toBe(true);
    // S10 runtime rule: a stored `on` behaves as off on BASIC, no migration.
    expect(isElectronicInvoicingActiveForPlan(storedOn, 'BASIC')).toBe(false);
    expect(isElectronicInvoicingActiveForPlan({}, 'PRO')).toBe(false);
    expect(isElectronicInvoicingActiveForPlan(storedOn, undefined)).toBe(false);
  });
});
