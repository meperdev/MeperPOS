import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { CreateCustomerDto, UpdateCustomerDto } from './dto/customer.dto';
import { Prisma } from '@prisma/client';
import { synchronizeLegacyCustomerPlate } from './legacy-customer-plate';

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

    // S-05: the quota is re-checked inside the write transaction, under the
    // per-organization advisory lock, so concurrent creates cannot both
    // take the last slot. The placa sync keeps its Serializable isolation.
    const customer = await this.prisma.$transaction(
      async (tx) => {
        await this.planLimitService.assertCanCreateWithinTx(
          tx,
          'customers',
          organizationId,
        );
        const created = await tx.customer.create({
          data: { ...createCustomerDto, organizationId },
        });
        if (createCustomerDto.placaMoto?.trim()) {
          await synchronizeLegacyCustomerPlate(
            tx,
            organizationId,
            created.id,
            createCustomerDto.placaMoto,
          );
        }
        return created;
      },
      createCustomerDto.placaMoto?.trim()
        ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
        : undefined,
    );

    this.planLimitService.invalidateCache('customers', organizationId);

    return customer;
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
        orderBy: { createdAt: 'desc' },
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
