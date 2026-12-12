import { validate } from 'class-validator';
import { CreatePaymentRecordDto } from './create-payment-record.dto';

const build = (props: Record<string, unknown>) =>
  Object.assign(new CreatePaymentRecordDto(), props) as CreatePaymentRecordDto;

const validProps = {
  organizationId: 'org-1',
  amount: 150000,
  method: 'CASH',
  periodStart: '2026-01-01',
  periodEnd: '2026-02-01',
  idempotencyKey: 'key-1',
};

describe('CreatePaymentRecordDto', () => {
  it('accepts a positive amount with a valid covered period and idempotency key', async () => {
    await expect(validate(build(validProps))).resolves.toEqual([]);
  });

  it.each([0, -100])('rejects amount %s (S-02)', async (amount) => {
    const errors = await validate(build({ ...validProps, amount }));

    expect(errors.map((error) => error.property)).toContain('amount');
  });

  // A1: Decimal(10,2) would store a sub-centavo amount as 0.00, so anything
  // below 0.01 or with more than 2 decimals must stop at the boundary.
  it.each([0.001, 0.009, 10.005, 19.999])(
    'rejects sub-centavo / >2-decimal amount %s (A1)',
    async (amount) => {
      const errors = await validate(build({ ...validProps, amount }));

      expect(errors.map((error) => error.property)).toContain('amount');
    },
  );

  it.each([0.01, 19.99, 150000.5, 99999999.99])(
    'accepts valid 2-decimal amount %s (A1 boundary)',
    async (amount) => {
      await expect(validate(build({ ...validProps, amount }))).resolves.toEqual(
        [],
      );
    },
  );

  // S15: Decimal(10,2) tops out at 99999999.99; anything above must stop
  // at the boundary as a validation error, not overflow as a server error.
  it.each([100000000, 100000000.01])(
    'rejects amount %s above the Decimal(10,2) maximum (S15)',
    async (amount) => {
      const errors = await validate(build({ ...validProps, amount }));

      expect(errors.map((error) => error.property)).toContain('amount');
    },
  );

  it('rejects periodEnd equal to periodStart', async () => {
    const errors = await validate(
      build({ ...validProps, periodEnd: '2026-01-01' }),
    );

    expect(errors.map((error) => error.property)).toContain('periodEnd');
  });

  it('rejects periodEnd before periodStart', async () => {
    const errors = await validate(
      build({
        ...validProps,
        periodStart: '2026-02-01',
        periodEnd: '2026-01-01',
      }),
    );

    expect(errors.map((error) => error.property)).toContain('periodEnd');
  });

  it('requires periodStart, periodEnd and idempotencyKey', async () => {
    const { periodStart, periodEnd, idempotencyKey, ...rest } =
      validProps as Record<string, unknown> & typeof validProps;
    void periodStart;
    void periodEnd;
    void idempotencyKey;

    const errors = await validate(build(rest));
    const properties = errors.map((error) => error.property);

    expect(properties).toContain('periodStart');
    expect(properties).toContain('periodEnd');
    expect(properties).toContain('idempotencyKey');
  });
});
