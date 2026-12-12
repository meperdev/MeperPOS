import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomersService } from './customers.service';

describe('CustomersService', () => {
  let service: CustomersService;
  const orgId = 'org-1';
  const prismaMock = {
    $transaction: jest.fn(),
    customerVehicle: { upsert: jest.fn(), updateMany: jest.fn() },
    customer: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
  };

  const planLimitServiceMock = {
    invalidateCache: jest.fn(),
    assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof prismaMock) => unknown) =>
        callback(prismaMock),
    );
    service = new CustomersService(
      prismaMock as never,
      planLimitServiceMock as never,
    );
  });

  describe('findAll', () => {
    it('filters by organizationId', async () => {
      prismaMock.customer.findMany.mockResolvedValue([]);
      prismaMock.customer.count.mockResolvedValue(0);

      const result = await service.findAll(orgId, 1, 10);

      expect(prismaMock.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            active: true,
          }),
        }),
      );
      expect(prismaMock.customer.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            active: true,
          }),
        }),
      );
      expect(result.data).toHaveLength(0);
    });

    it('includes search and segment filters', async () => {
      prismaMock.customer.findMany.mockResolvedValue([
        { id: 'c1', name: 'John', active: true },
      ]);
      prismaMock.customer.count.mockResolvedValue(1);

      const result = await service.findAll(orgId, 1, 10, 'john', 'VIP');

      expect(prismaMock.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: orgId,
            active: true,
            segment: 'VIP',
            OR: expect.any(Array),
          }),
        }),
      );
      expect(result.data).toHaveLength(1);
    });
  });

  describe('findOne', () => {
    it('returns customer when found in organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({
        id: 'c1',
        name: 'John',
        active: true,
        sales: [],
      });

      const result = await service.findOne('c1', orgId);

      expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'c1', organizationId: orgId },
        include: {
          sales: { include: { items: { include: { product: true } } } },
        },
      });
      expect(result.name).toBe('John');
    });

    it('throws NotFoundException when customer not in organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);

      await expect(service.findOne('c-999', orgId)).rejects.toThrow(
        'Customer not found',
      );
    });
  });

  describe('findByDocumentNumber', () => {
    it('returns active customer scoped to organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({
        id: 'c1',
        documentNumber: '123',
      });

      const result = await service.findByDocumentNumber('123', orgId);

      expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({
        where: { documentNumber: '123', organizationId: orgId, active: true },
      });
      expect(result).toEqual(expect.objectContaining({ id: 'c1' }));
    });
  });

  describe('create', () => {
    it('creates customer scoped to organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      prismaMock.customer.create.mockResolvedValue({
        id: 'c1',
        name: 'John',
        documentNumber: '123',
        active: true,
      });

      const dto = { name: 'John', documentType: 'CC', documentNumber: '123' };
      const result = await service.create(dto, orgId);

      expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({
        where: { documentNumber: '123', organizationId: orgId },
      });
      expect(prismaMock.customer.create).toHaveBeenCalledWith({
        data: { ...dto, organizationId: orgId },
      });
      expect(result.name).toBe('John');
    });

    it('survives referencia and placaMoto into the create payload', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      prismaMock.customer.create.mockResolvedValue({
        id: 'c1',
        name: 'John',
        documentType: 'CC',
        documentNumber: '123',
        referencia: 'Entrega en portería',
        placaMoto: 'ABC-123',
        active: true,
      });

      const dto = {
        name: 'John',
        documentType: 'CC',
        documentNumber: '123',
        referencia: 'Entrega en portería',
        placaMoto: 'ABC-123',
      };
      const result = await service.create(dto, orgId);

      expect(prismaMock.customer.create).toHaveBeenCalledWith({
        data: { ...dto, organizationId: orgId },
      });
      expect(result.referencia).toBe('Entrega en portería');
      expect(result.placaMoto).toBe('ABC-123');
    });

    it('runs a plate create quota-checked under the advisory lock, never Serializable, with the lock-wait budget (B2/B4)', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      prismaMock.customer.create.mockResolvedValue({
        id: 'c1',
        name: 'John',
        documentNumber: '123',
        placaMoto: 'ABC-123',
        active: true,
      });
      prismaMock.customerVehicle.upsert.mockResolvedValue({ id: 'v1' });

      const result = await service.create(
        {
          name: 'John',
          documentType: 'CC',
          documentNumber: '123',
          placaMoto: 'ABC-123',
        },
        orgId,
      );

      expect(result.name).toBe('John');
      // B2: a Serializable snapshot taken before the advisory-lock wait
      // predates a competing create that commits during the wait, so the
      // loser aborts at commit (P2034) instead of the deterministic 403.
      // The create must run in the default isolation, where the count
      // re-read after the lock sees the winner.
      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 5_000 },
      );
      const options = prismaMock.$transaction.mock.calls[0][1] as
        | { isolationLevel?: string }
        | undefined;
      expect(options?.isolationLevel).toBeUndefined();
      // The quota lock/check still runs inside the transaction, before
      // the insert and the plate sync.
      expect(planLimitServiceMock.assertCanCreateWithinTx).toHaveBeenCalledWith(
        expect.anything(),
        'customers',
        orgId,
      );
      const quotaOrder =
        planLimitServiceMock.assertCanCreateWithinTx.mock
          .invocationCallOrder[0];
      const createOrder =
        prismaMock.customer.create.mock.invocationCallOrder[0];
      expect(quotaOrder).toBeLessThan(createOrder);
      expect(prismaMock.customerVehicle.upsert).toHaveBeenCalledTimes(1);
    });

    it('rejects a plate create at quota with the plan-limit 403 before any insert or plate sync (B2)', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      planLimitServiceMock.assertCanCreateWithinTx.mockRejectedValueOnce(
        new ForbiddenException('Plan limit exceeded for customers'),
      );

      await expect(
        service.create(
          {
            name: 'John',
            documentType: 'CC',
            documentNumber: '123',
            placaMoto: 'ABC-123',
          },
          orgId,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prismaMock.customer.create).not.toHaveBeenCalled();
      expect(prismaMock.customerVehicle.upsert).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 5_000 },
      );
    });

    it('rejects the create inside the transaction when the quota check fails, writing nothing', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      planLimitServiceMock.assertCanCreateWithinTx.mockRejectedValueOnce(
        new ForbiddenException('Plan limit exceeded for customers'),
      );

      await expect(
        service.create(
          { name: 'John', documentType: 'CC', documentNumber: '123' },
          orgId,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(planLimitServiceMock.assertCanCreateWithinTx).toHaveBeenCalledWith(
        expect.anything(),
        'customers',
        orgId,
      );
      expect(prismaMock.customer.create).not.toHaveBeenCalled();
      // B4: the waiting create gets the same transaction budget as the
      // downgrade, not Prisma's 5s default, so queueing behind the
      // advisory-lock holder cannot abort it first.
      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 5_000 },
      );
    });

    // B9: a concurrent create that passes the pre-check above and loses
    // the race surfaces from the database as P2002 on the
    // `organizationId`+`documentNumber` unique index. Both Prisma target
    // shapes (field list and index name) must become the same 409 the
    // sequential duplicate check returns; any other P2002 propagates.
    const knownP2002 = (target: string | string[]) =>
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target },
      });

    it('maps a create that loses the document race (P2002 field-list target) to the duplicate-document conflict (B9)', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      prismaMock.customer.create.mockRejectedValueOnce(
        knownP2002(['organizationId', 'documentNumber']),
      );

      const result = service.create(
        { name: 'John', documentType: 'CC', documentNumber: '123' },
        orgId,
      );

      await expect(result).rejects.toBeInstanceOf(ConflictException);
      await expect(result).rejects.toThrow(
        'Customer with this document number already exists',
      );
      expect(planLimitServiceMock.invalidateCache).not.toHaveBeenCalled();
    });

    it('maps a create that loses the document race (P2002 index-name target) to the duplicate-document conflict (B9)', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      prismaMock.customer.create.mockRejectedValueOnce(
        knownP2002('Customer_organizationId_documentNumber_key'),
      );

      const result = service.create(
        { name: 'John', documentType: 'CC', documentNumber: '123' },
        orgId,
      );

      await expect(result).rejects.toBeInstanceOf(ConflictException);
      await expect(result).rejects.toThrow(
        'Customer with this document number already exists',
      );
    });

    it('does not remap a create P2002 on another unique target (B9)', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);
      const unrelated = knownP2002('Customer_id_organizationId_key');
      prismaMock.customer.create.mockRejectedValueOnce(unrelated);

      await expect(
        service.create(
          { name: 'John', documentType: 'CC', documentNumber: '123' },
          orgId,
        ),
      ).rejects.toBe(unrelated);
    });

    it('throws ConflictException when document exists in organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({ id: 'existing' });

      await expect(
        service.create(
          { name: 'John', documentType: 'CC', documentNumber: '123' },
          orgId,
        ),
      ).rejects.toThrow('Customer with this document number already exists');
    });
  });

  describe('update', () => {
    it('updates customer within organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({
        id: 'c1',
        name: 'John',
        documentNumber: '123',
        active: true,
      });
      prismaMock.customer.update.mockResolvedValue({
        id: 'c1',
        name: 'John Updated',
        documentNumber: '123',
        active: true,
      });

      const result = await service.update(
        'c1',
        { name: 'John Updated' },
        orgId,
      );

      expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'c1', organizationId: orgId },
      });
      expect(prismaMock.customer.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { name: 'John Updated' },
      });
      expect(result.name).toBe('John Updated');
    });

    it('throws NotFoundException when customer not in organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);

      await expect(
        service.update('c-999', { name: 'X' }, orgId),
      ).rejects.toThrow('Customer not found');
    });

    it('throws ConflictException when new document exists in organization', async () => {
      prismaMock.customer.findFirst
        .mockResolvedValueOnce({
          id: 'c1',
          documentNumber: '123',
          active: true,
        })
        .mockResolvedValueOnce({ id: 'other' });

      await expect(
        service.update('c1', { documentNumber: '456' }, orgId),
      ).rejects.toThrow('Document number already in use');
    });
  });

  describe('remove', () => {
    it('soft-deletes customer within organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({
        id: 'c1',
        name: 'John',
        sales: [],
      });
      prismaMock.customer.update.mockResolvedValue({
        id: 'c1',
        name: 'John',
        active: false,
      });

      const result = await service.remove('c1', orgId);

      expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'c1', organizationId: orgId },
        include: { sales: true },
      });
      expect(prismaMock.customer.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { active: false },
      });
      expect(result.active).toBe(false);
      expect(planLimitServiceMock.invalidateCache).toHaveBeenCalledWith(
        'customers',
        orgId,
      );
    });

    it('throws NotFoundException when customer not in organization', async () => {
      prismaMock.customer.findFirst.mockResolvedValue(null);

      await expect(service.remove('c-999', orgId)).rejects.toThrow(
        'Customer not found',
      );
    });

    it('throws ConflictException when customer has sales', async () => {
      prismaMock.customer.findFirst.mockResolvedValue({
        id: 'c1',
        sales: [{ id: 's1' }],
      });

      await expect(service.remove('c1', orgId)).rejects.toThrow(
        'Cannot delete customer with associated sales',
      );
    });
  });
});
