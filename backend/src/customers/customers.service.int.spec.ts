import { ConflictException, NotFoundException } from '@nestjs/common';
import { CustomersService } from './customers.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

// Minimal mock for the dependency not under test
const planLimitServiceMock = {
  assertCanCreateWithinTx: jest.fn().mockResolvedValue(undefined),
  invalidateCache: jest.fn(),
};

describe('CustomersService — Integration (Query Isolation)', () => {
  let prisma: TwoOrgFixture['prisma'];
  let fixture: TwoOrgFixture;
  let service: CustomersService;
  const documentNumber = 'INT-DOC-' + Date.now();
  let customerAOrgId: string;
  let customerBOrgId: string;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('customers-int');
    prisma = fixture.prisma;
    service = new CustomersService(
      prisma as never,
      planLimitServiceMock as never,
    );

    // Create customer with the same document number in both orgs
    const customerA = await prisma.customer.create({
      data: {
        name: 'Customer Org1',
        documentType: 'CC',
        documentNumber,
        organizationId: fixture.orgAId,
      },
    });
    customerAOrgId = customerA.id;

    const customerB = await prisma.customer.create({
      data: {
        name: 'Customer Org2',
        documentType: 'CC',
        documentNumber,
        organizationId: fixture.orgBId,
      },
    });
    customerBOrgId = customerB.id;
  });

  afterAll(() =>
    fixture.teardown(async () => {
      await prisma.customer.deleteMany({
        where: { organizationId: { in: [fixture.orgAId, fixture.orgBId] } },
      });
    }),
  );

  it('cross-org detail read returns 404 and leaks no foreign data', async () => {
    await expect(
      service.findOne(customerBOrgId, fixture.orgAId),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.findOne(customerBOrgId, fixture.orgAId),
    ).rejects.toThrow('Customer not found');
  });

  it('list returns zero foreign-org rows under search, segment and pagination', async () => {
    const list = await service.findAll(fixture.orgAId, 1, 10);
    expect(list.data.map((customer) => customer.id)).toEqual([customerAOrgId]);

    const searched = await service.findAll(
      fixture.orgAId,
      1,
      10,
      'Customer Org2',
    );
    expect(searched.data).toHaveLength(0);
    expect(searched.meta.total).toBe(0);

    const byForeignDocument = await service.findAll(
      fixture.orgAId,
      1,
      10,
      documentNumber,
    );
    expect(byForeignDocument.data.map((c) => c.id)).toEqual([customerAOrgId]);

    const paged = await service.findAll(fixture.orgAId, 2, 10);
    expect(paged.data).toHaveLength(0);
  });

  // B9: two concurrent creates with the same document in one org both
  // pass the pre-check; the loser must get the duplicate-document 409,
  // never a P2002 500, and exactly one row survives.
  it('concurrent same-document creates: one wins, loser gets the duplicate-document 409, one row (B9)', async () => {
    for (let round = 0; round < 3; round++) {
      const raceDocument = `INT-DOC-RACE-${Date.now()}-${round}`;
      const dto = {
        name: 'Race Customer',
        documentType: 'CC',
        documentNumber: raceDocument,
      };

      const results = await Promise.allSettled([
        service.create(dto, fixture.orgAId),
        service.create(dto, fixture.orgAId),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const reason: unknown = rejected[0]?.reason;
      expect(reason).toBeInstanceOf(ConflictException);
      if (reason instanceof ConflictException) {
        expect(reason.message).toContain(
          'Customer with this document number already exists',
        );
      }

      const rows = await prisma.customer.count({
        where: { organizationId: fixture.orgAId, documentNumber: raceDocument },
      });
      expect(rows).toBe(1);
    }
  });

  it('cross-org update is denied and the foreign row stays unchanged', async () => {
    await expect(
      service.update(customerBOrgId, { name: 'Hijacked' }, fixture.orgAId),
    ).rejects.toThrow(NotFoundException);

    const unchanged = await prisma.customer.findUniqueOrThrow({
      where: { id: customerBOrgId },
    });
    expect(unchanged.name).toBe('Customer Org2');
  });

  it('cross-org delete is denied and the foreign row stays intact', async () => {
    await expect(
      service.remove(customerBOrgId, fixture.orgAId),
    ).rejects.toThrow(NotFoundException);

    const intact = await prisma.customer.findUniqueOrThrow({
      where: { id: customerBOrgId },
    });
    expect(intact.active).toBe(true);
    expect(intact.name).toBe('Customer Org2');
  });
});
