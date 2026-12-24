import { PlanLimitsController } from './plan-limits.controller';
import { LIMIT_TYPES } from './plan-limits.constants';

describe('PlanLimitsController.getStatus', () => {
  const planLimitServiceMock = {
    getLimitStatus: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    planLimitServiceMock.getLimitStatus.mockImplementation(
      async (type: string) => ({
        type,
        current: 0,
        limit: -1,
        exceeded: false,
        warningAt: Number.POSITIVE_INFINITY,
      }),
    );
  });

  it('returns an empty payload without querying when there is no organization scope', async () => {
    const controller = new PlanLimitsController(planLimitServiceMock as never);

    await expect(
      controller.getStatus({ organizationId: undefined } as never),
    ).resolves.toEqual({ organizationId: null, limits: [] });
    expect(planLimitServiceMock.getLimitStatus).not.toHaveBeenCalled();
  });

  it('includes a locations entry in the plan-limits response (S16)', async () => {
    const controller = new PlanLimitsController(planLimitServiceMock as never);

    const result = await controller.getStatus({
      organizationId: 'org-1',
    } as never);

    expect(result.organizationId).toBe('org-1');
    expect(result.limits).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'locations' })]),
    );
    // Every limit type is reported, in the shared LIMIT_TYPES order.
    expect(result.limits.map((limit) => limit.type)).toEqual([...LIMIT_TYPES]);
    expect(planLimitServiceMock.getLimitStatus).toHaveBeenCalledWith(
      'locations',
      'org-1',
    );
  });
});
