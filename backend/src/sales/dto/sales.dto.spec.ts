import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateSaleDto, UpdateSaleDto } from './sales.dto';

/**
 * The HTTP contract of the sales DTOs. SEC-013 removed `RETURNED_PARTIAL` from
 * the update contract until a partial return restocks inventory and records its
 * movement, and SEC-014 added the optional idempotency key to the create
 * contract. The global ValidationPipe answers 400 for any constraint violated
 * here, so these assertions are the request-level behaviour.
 */
describe('sales DTO contract', () => {
  const validItems = [{ productId: 'prod-1', quantity: 1 }];
  const validPayments = [{ method: 'CASH', amount: 1000 }];

  describe('UpdateSaleDto (SEC-013)', () => {
    it.each(['COMPLETED', 'CANCELLED'] as const)(
      'accepts the supported status %s',
      async (status) => {
        const dto = plainToInstance(UpdateSaleDto, { status });

        await expect(validate(dto)).resolves.toHaveLength(0);
        expect(dto.status).toBe(status);
      },
    );

    it('rejects RETURNED_PARTIAL until a partial return is a real return', async () => {
      const dto = plainToInstance(UpdateSaleDto, {
        status: 'RETURNED_PARTIAL',
      });

      const errors = await validate(dto);

      const statusErrors = errors.find((error) => error.property === 'status');
      expect(statusErrors).toBeDefined();
      expect(statusErrors!.constraints).toHaveProperty('isEnum');
    });

    it('still accepts a cancel reason without a status', async () => {
      const dto = plainToInstance(UpdateSaleDto, {
        cancelReason: 'Cliente arrepentido',
      });

      await expect(validate(dto)).resolves.toHaveLength(0);
    });
  });

  describe('CreateSaleDto origin site', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const transform = (site: Record<string, unknown>) =>
      pipe.transform(
        { items: validItems, payments: validPayments, ...site },
        { type: 'body', metatype: CreateSaleDto },
      );

    it('accepts an exact string and preserves omission', async () => {
      const omitted = await transform({});
      expect(omitted.locationId).toBeUndefined();
      await expect(transform({ locationId: 'site-a' })).resolves.toMatchObject({
        locationId: 'site-a',
      });
    });

    it.each([
      [123, 'locationId must be a string'],
      [null, 'locationId must be a string'],
      ['', 'locationId should not be empty'],
    ])(
      'rejects explicit invalid locationId %p before the service',
      async (locationId, message) => {
        await expect(transform({ locationId })).rejects.toMatchObject({
          status: 400,
          response: { message: expect.arrayContaining([message]) },
        });
      },
    );
  });

  describe('CreateSaleDto cashRegisterId (S13)', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const transform = (cashRegisterId: unknown) =>
      pipe.transform(
        { items: validItems, payments: validPayments, cashRegisterId },
        { type: 'body', metatype: CreateSaleDto },
      );

    it('accepts an exact register id', async () => {
      await expect(transform('register-a')).resolves.toMatchObject({
        cashRegisterId: 'register-a',
      });
    });

    it('treats a null register as omitted instead of failing or crashing', async () => {
      const dto = await transform(null);
      expect(dto.cashRegisterId).toBeUndefined();
    });

    it('rejects an empty register id with a 400 before the service', async () => {
      await expect(transform('')).rejects.toMatchObject({
        status: 400,
        response: {
          message: expect.arrayContaining([
            'cashRegisterId should not be empty',
          ]),
        },
      });
    });
  });

  describe('confirmed catalog unit price', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const create = (expectedUnitPrice: unknown) =>
      pipe.transform(
        {
          items: [{ ...validItems[0], expectedUnitPrice }],
          payments: validPayments,
        },
        { type: 'body', metatype: CreateSaleDto },
      );

    it.each([undefined, 0, 100.01])('accepts %j', async (expectedUnitPrice) => {
      const dto = await create(expectedUnitPrice);
      expect(dto.items[0].expectedUnitPrice).toBe(expectedUnitPrice);
    });

    it.each([-0.01, 100.001, 1e-7, '100.01', true, null])(
      'rejects invalid price %j before calling the service',
      async (expectedUnitPrice) => {
        await expect(create(expectedUnitPrice)).rejects.toThrow(
          BadRequestException,
        );
      },
    );
  });

  describe('SaleItemDto quantity', () => {
    // The same pipe `configureErrorHandling` installs on the running server, so
    // implicit conversion and whitelisting behave as in production.
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    const create = (quantity: unknown) =>
      pipe.transform(
        {
          items: [{ productId: 'prod-1', quantity }],
          payments: validPayments,
        },
        { type: 'body', metatype: CreateSaleDto },
      );

    it.each([1.5, 2.7, '2.7'])(
      'rejects the fractional quantity %j',
      async (quantity) => {
        await expect(create(quantity)).rejects.toThrow(BadRequestException);
      },
    );

    it.each([0, 2147483648])(
      'rejects the out-of-range quantity %s',
      async (quantity) => {
        await expect(create(quantity)).rejects.toThrow(BadRequestException);
      },
    );

    it.each([
      [1, 1],
      [2, 2],
      ['2', 2],
      [2147483647, 2147483647],
    ])('accepts the integer quantity %j', async (quantity, expected) => {
      const dto = await create(quantity);

      expect(dto.items[0].quantity).toBe(expected);
    });
  });

  describe('CreateSaleDto requestKey (SEC-014)', () => {
    const withKey = (requestKey: unknown) =>
      plainToInstance(CreateSaleDto, {
        items: validItems,
        payments: validPayments,
        requestKey,
      });

    it.each([8, 128])('accepts a %i-character request key', async (length) => {
      const dto = withKey('k'.repeat(length));

      await expect(validate(dto)).resolves.toHaveLength(0);
      expect(dto.requestKey).toBe('k'.repeat(length));
    });

    it.each([7, 129])('rejects a %i-character request key', async (length) => {
      const errors = await validate(withKey('k'.repeat(length)));

      const keyErrors = errors.find((error) => error.property === 'requestKey');
      expect(keyErrors).toBeDefined();
      expect(
        keyErrors!.constraints?.minLength ?? keyErrors!.constraints?.maxLength,
      ).toBeDefined();
    });

    it('rejects a request key that is not a string', async () => {
      const errors = await validate(withKey(12345678));

      const keyErrors = errors.find((error) => error.property === 'requestKey');
      expect(keyErrors).toBeDefined();
      expect(keyErrors!.constraints).toHaveProperty('isString');
    });

    it('keeps the request key optional', async () => {
      const dto = plainToInstance(CreateSaleDto, {
        items: validItems,
        payments: validPayments,
      });

      await expect(validate(dto)).resolves.toHaveLength(0);
      expect(dto.requestKey).toBeUndefined();
    });
  });
});
