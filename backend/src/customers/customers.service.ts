import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { PLAN_LIMIT_TRANSACTION_OPTIONS } from '../plan-limits/plan-limits.constants';
import { CreateCustomerDto, UpdateCustomerDto } from './dto/customer.dto';
import { Prisma } from '@prisma/client';
import { synchronizeLegacyCustomerPlate } from './legacy-customer-plate';

/**
 * B9: a create that passes its document pre-check can still lose the
 * race to a concurrent create with the same document in the same
 * organization; the database then answers P2002 on the unique index
 * `Customer_organizationId_documentNumber_key`. Only that index maps
 * to the duplicate-document conflict — a P2002 on any other index
 * keeps propagating unchanged. Prisma reports the target either as
 * the index name or as the field list, so both shapes are recognized
 * (as in `isCashRegisterNameRace`).
 */
function isCustomerDocumentRace(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return false;
  }
  const target = error.meta?.target;
  if (target === 'Customer_organizationId_documentNumber_key') {
    return true;
  }
  return (
    Array.isArray(target) &&
    target.length === 2 &&
    ['organizationId', 'documentNumber'].every((field) =>
      target.includes(field),
    )
  );
}

@Injectable()
export class CustomersService {
  constructor(
    private prisma: PrismaService,
    private planLimitService: PlanLimitService,
  ) {}

  async create(
    createCustomerDto: CreateCustomerDto,
    organizationId: string | undefined,
  ) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    const { documentNumber } = createCustomerDto;

    const existingCustomer = await this.prisma.customer.findFirst({
      where: { documentNumber, organizationId },
    });

    if (existingCustomer) {
      throw new ConflictException(
        'Customer with this document number already exists',
      );
    }

    // S-05/B2: the quota is re-checked inside the write transaction,
    // under the per-organization advisory lock, so concurrent creates
    // cannot both take the last slot. This runs in the default
    // (ReadCommitted) isolation, NOT Serializable: the lock is taken
    // before the plan/count reads, and ReadCommitted re-snapshots per
    // statement, so a competing create that commits while this one
    // waits for the lock is seen by the count and rejected here with
    // the deterministic plan-limit 403. A Serializable snapshot taken
    // before the wait would predate that competitor and abort at
    // commit instead (P2034), after the wasted insert/plate work. The
    // plate sync needs no Serializable on this path: the vehicle row is
    // created for this brand-new customer (unique `legacyCustomerId`),
    // so no existing row is contested — `update` keeps Serializable,
    // where an existing customer/vehicle pair really can race.
    // B4: the shared options give the lock wait the downgrade's budget
    // instead of Prisma's 5s default.
    const transaction = this.prisma.$transaction(async (tx) => {
      await this.planLimitService.assertCanCreateWithinTx(
        tx,
        'customers',
        organizationId,
      );
      const created = await tx.customer.create({
        data: { ...createCustomerDto, organizationId },
      });
      await this.openPlate(
        tx,
        organizationId,
        created.id,
        createCustomerDto.placaMoto,
      );
      return created;
    }, PLAN_LIMIT_TRANSACTION_OPTIONS);
    const customer = await transaction.catch((error: unknown) => {
      // B9: the document pre-check above ran before the quota lock, so
      // a concurrent create with the same document can win it first.
      if (isCustomerDocumentRace(error)) {
        throw new ConflictException(
          'Customer with this document number already exists',
        );
      }
      throw error;
    });

    this.planLimitService.invalidateCache('customers', organizationId);

    return customer;
  }

  /**
   * {@link create} for many customers in one transaction: all of them are
   * stored or none. A taken document is refused by its unique constraint, not
   * read beforehand.
   */
  async createBatch(
    dtos: CreateCustomerDto[],
    organizationId: string | undefined,
  ): Promise<void> {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.planLimitService.assertCanCreateWithinTx(
        tx,
        'customers',
        organizationId,
        dtos.length,
      );
      const created = await tx.customer.createManyAndReturn({
        data: dtos.map((dto) => ({ ...dto, organizationId })),
        select: { id: true, placaMoto: true },
      });
      // One vehicle per plate: only these rows cost a query of their own.
      for (const { id, placaMoto } of created) {
        await this.openPlate(tx, organizationId, id, placaMoto);
      }
    }, PLAN_LIMIT_TRANSACTION_OPTIONS);

    this.planLimitService.invalidateCache('customers', organizationId);
  }

  /** The vehicle of the plate a customer is created with. */
  private async openPlate(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
    plate: string | null | undefined,
  ) {
    if (plate?.trim()) {
      await synchronizeLegacyCustomerPlate(
        tx,
        organizationId,
        customerId,
        plate,
      );
    }
  }

  async findAll(
    organizationId: string | undefined,
    page = 1,
    limit = 10,
    search?: string,
    segment?: string,
  ) {
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {
      ...(organizationId ? { organizationId } : {}),
      active: true,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' as const } },
        { documentNumber: { contains: search, mode: 'insensitive' as const } },
        { email: { contains: search, mode: 'insensitive' as const } },
        { phone: { contains: search, mode: 'insensitive' as const } },
      ];
    }

    if (segment) {
      where.segment = segment as never;
    }

    const [customers, total] = await Promise.all([
      this.prisma.customer.findMany({
        where: where as never,
        skip,
        take: limit,
        // The id settles ties: an import batch shares one creation time.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.customer.count({ where: where as never }),
    ]);

    return {
      data: customers,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, organizationId: string | undefined) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, ...(organizationId ? { organizationId } : {}) },
      include: {
        sales: { include: { items: { include: { product: true } } } },
      },
    });

    if (!customer || !customer.active) {
      throw new NotFoundException('Customer not found');
    }

    return customer;
  }

  async findByDocumentNumber(
    documentNumber: string,
    organizationId: string | undefined,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: {
        documentNumber,
        ...(organizationId ? { organizationId } : {}),
        active: true,
      },
    });

    return customer;
  }

  async update(
    id: string,
    updateCustomerDto: UpdateCustomerDto,
    organizationId: string | undefined,
  ) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    const existingCustomer = await this.prisma.customer.findFirst({
      where: { id, organizationId },
    });

    if (!existingCustomer || !existingCustomer.active) {
      throw new NotFoundException('Customer not found');
    }

    if (
      updateCustomerDto.documentNumber &&
      updateCustomerDto.documentNumber !== existingCustomer.documentNumber
    ) {
      const existingDocument = await this.prisma.customer.findFirst({
        where: {
          documentNumber: updateCustomerDto.documentNumber,
          organizationId,
        },
      });
      if (existingDocument) {
        throw new ConflictException('Document number already in use');
      }
    }

    const updated =
      updateCustomerDto.placaMoto !== undefined
        ? await this.prisma.$transaction(
            async (tx) => {
              const updatedCustomer = await tx.customer.update({
                where: { id, organizationId },
                data: updateCustomerDto,
              });
              await synchronizeLegacyCustomerPlate(
                tx,
                organizationId,
                id,
                updateCustomerDto.placaMoto,
              );
              return updatedCustomer;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          )
        : await this.prisma.customer.update({
            where: { id },
            data: updateCustomerDto,
          });

    // An edit can flip `active`, which is what the cached count counts.
    this.planLimitService.invalidateCache('customers', organizationId);
    return updated;
  }

  async remove(id: string, organizationId: string | undefined) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    const customer = await this.prisma.customer.findFirst({
      where: { id, organizationId },
      include: { sales: true },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    if (customer.sales.length > 0) {
      throw new ConflictException(
        'Cannot delete customer with associated sales',
      );
    }

    const removed = await this.prisma.customer.update({
      where: { id },
      data: { active: false },
    });
    // S-06: deactivating frees a quota slot now, not after the 60s cache.
    this.planLimitService.invalidateCache('customers', organizationId);
    return removed;
  }
}
