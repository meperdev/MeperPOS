import { BillingService } from './billing.service';

describe('BillingService', () => {
  let service: BillingService;

  const prismaMock = {
    organization: {
      findUnique: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new BillingService(prismaMock as never);
  });

  it('returns null when no organizationId is provided', async () => {
    expect(await service.getStatus(undefined)).toBeNull();
    expect(prismaMock.organization.findUnique).not.toHaveBeenCalled();
  });

  it('exposes only the downgradeFlags system key (never other settings)', async () => {
    prismaMock.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      paidUntil: null,
      billingStatus: 'PAID',
      settings: {
        printHeader: 'secret header',
        downgradeFlags: { usersOverLimit: true },
        custom: { theme: 'dark' },
      },
    });

    const result = await service.getStatus('org-1');

    expect(result).toEqual({
      id: 'org-1',
      plan: 'PRO',
      status: 'ACTIVE',
      trialEndsAt: null,
      paidUntil: null,
      planPrice: null,
      billingStatus: 'PAID',
      settings: { downgradeFlags: { usersOverLimit: true } },
    });
  });

  it('returns empty settings when no system keys are present', async () => {
    prismaMock.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      plan: 'BASIC',
      status: 'ACTIVE',
      trialEndsAt: null,
      billingStatus: 'PENDING',
      settings: { printHeader: 'h' },
    });

    const result = await service.getStatus('org-1');

    expect(result?.settings).toEqual({});
  });

  it('exposes the plan price (null while pending) and paidUntil', async () => {
    const paidUntil = new Date('2026-02-01');
    prismaMock.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      plan: 'BASIC',
      status: 'ACTIVE',
      trialEndsAt: null,
      paidUntil,
      billingStatus: 'PAID',
      settings: {},
    });

    const result = await service.getStatus('org-1');

    expect(result?.planPrice).toBeNull();
    expect(result?.paidUntil).toEqual(paidUntil);
    expect(prismaMock.organization.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ paidUntil: true }),
      }),
    );
  });
});
