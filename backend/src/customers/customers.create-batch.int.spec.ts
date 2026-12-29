import { CustomersService } from './customers.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import {
  setupTwoOrgFixture,
  type TwoOrgFixture,
} from '../testing/two-org-fixture';

describe('CustomersService.createBatch — Integration', () => {
  let fixture: TwoOrgFixture;
  let prisma: TwoOrgFixture['prisma'];
  let service: CustomersService;

  beforeAll(async () => {
    fixture = await setupTwoOrgFixture('customers-batch-int');
    prisma = fixture.prisma;
    service = new CustomersService(
      prisma as never,
      new PlanLimitService(prisma as never),
    );
  });

  afterAll(() =>
    fixture.teardown(async () => {
      const where = {
        organizationId: { in: [fixture.orgAId, fixture.orgBId] },
      };
      await prisma.customerVehicle.deleteMany({ where });
      await prisma.customer.deleteMany({ where });
    }),
  );

  const rows = (prefix: string) =>
    [
      { name: 'Con placa', placaMoto: 'ABC12D' },
      { name: 'Sin placa' },
      { name: 'Placa vacía', placaMoto: '  ' },
    ].map((row, index) => ({
      ...row,
      documentType: 'CC',
      documentNumber: `${prefix}-${index}`,
    }));

  async function stored(prefix: string) {
    const customers = await prisma.customer.findMany({
      where: {
        organizationId: fixture.orgAId,
        documentNumber: { startsWith: prefix },
      },
      orderBy: { documentNumber: 'asc' },
    });
    return Promise.all(
      customers.map(
        async ({ id, documentNumber, createdAt, updatedAt, ...customer }) => ({
          customer,
          vehicles: (
            await prisma.customerVehicle.findMany({
              where: { customerId: id },
            })
          ).map((vehicle) => ({
            organizationId: vehicle.organizationId,
            plate: vehicle.plate,
            legacy: vehicle.legacyCustomerId === id,
          })),
        }),
      ),
    );
  }

  it('stores what create stores, the plate and its vehicle included', async () => {
    for (const row of rows('ONE')) {
      await service.create(row as never, fixture.orgAId);
    }
    await service.createBatch(rows('LOT') as never, fixture.orgAId);

    const batched = await stored('LOT');
    expect(batched).toEqual(await stored('ONE'));
    expect(batched.map((row) => row.vehicles.length)).toEqual([1, 0, 0]);
    expect(
      await prisma.customer.count({
        where: { organizationId: fixture.orgBId },
      }),
    ).toBe(0);
  });

  it('writes nothing when one document is already taken', async () => {
    await service.create(rows('TAKEN')[1] as never, fixture.orgAId);

    await expect(
      service.createBatch(rows('TAKEN') as never, fixture.orgAId),
    ).rejects.toThrow();
    expect(await stored('TAKEN')).toHaveLength(1);
  });

  // A batch shares one creation time, which alone does not order its rows.
  it('lists every customer of a batch once across the pages', async () => {
    await service.createBatch(
      Array.from({ length: 200 }, (_, index) => ({
        name: `Paginado ${index}`,
        documentType: 'CC',
        documentNumber: `PAG-${index}`,
      })) as never,
      fixture.orgAId,
    );
    const seen = new Set<string>();
    for (let page = 1; page <= 20; page += 1) {
      const { data } = await service.findAll(
        fixture.orgAId,
        page,
        10,
        'Paginado',
      );
      data.forEach(({ id }) => seen.add(id));
    }

    expect(seen.size).toBe(200);
  });
});
