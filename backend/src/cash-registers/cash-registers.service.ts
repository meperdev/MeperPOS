import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { CreateCashRegisterDto } from './dto/create-cash-register.dto';
import { UpdateCashRegisterDto } from './dto/update-cash-register.dto';

@Injectable()
export class CashRegistersService {
  constructor(
    private prisma: PrismaService,
    private planLimitService: PlanLimitService,
  ) {}

  async create(dto: CreateCashRegisterDto, organizationId: string | undefined) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    const existing = await this.prisma.cashRegister.findFirst({
      where: { organizationId, name: dto.name },
    });

    if (existing) {
      throw new ConflictException(
        'Cash register with this name already exists',
      );
    }

    // S-05: re-check the quota inside the write transaction, under the
    // per-organization advisory lock, so concurrent creates cannot both
    // take the last slot.
    const cashRegister = await this.prisma.$transaction(async (tx) => {
      await this.planLimitService.assertCanCreateWithinTx(
        tx,
        'cashRegisters',
        organizationId,
      );

      if (dto.isDefault) {
        await tx.cashRegister.updateMany({
          where: { organizationId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.cashRegister.create({
        data: {
          name: dto.name,
          isDefault: dto.isDefault ?? false,
          organizationId,
        },
      });
    });

    this.planLimitService.invalidateCache('cashRegisters', organizationId);

    return cashRegister;
  }

  private requireOrganizationId(organizationId: string | undefined): string {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    return organizationId;
  }

  async findAll(organizationId: string | undefined) {
    return this.prisma.cashRegister.findMany({
      where: { organizationId: this.requireOrganizationId(organizationId) },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string, organizationId: string | undefined) {
    const register = await this.prisma.cashRegister.findFirst({
      where: {
        id,
        organizationId: this.requireOrganizationId(organizationId),
      },
    });

    if (!register) {
      throw new NotFoundException('Cash register not found');
    }

    return register;
  }

  async update(
    id: string,
    dto: UpdateCashRegisterDto,
    organizationId: string | undefined,
  ) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    await this.findOne(id, organizationId);

    if (dto.name) {
      const existing = await this.prisma.cashRegister.findFirst({
        where: {
          organizationId,
          name: dto.name,
          NOT: { id },
        },
      });

      if (existing) {
        throw new ConflictException(
          'Cash register with this name already exists',
        );
      }
    }

    if (dto.isDefault) {
      await this.prisma.cashRegister.updateMany({
        where: { organizationId, isDefault: true },
        data: { isDefault: false },
      });
    }

    const updated = await this.prisma.cashRegister.update({
      where: { id },
      data: dto,
    });
    if (dto.active !== undefined) {
      // An edit can flip `active`, which is what the cached count counts.
      this.planLimitService.invalidateCache('cashRegisters', organizationId);
    }
    return updated;
  }

  async remove(id: string, organizationId: string | undefined) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    await this.findOne(id, organizationId);

    const removed = await this.prisma.cashRegister.delete({
      where: { id },
    });
    // S-06: removing frees a quota slot now, not after the 60s cache.
    this.planLimitService.invalidateCache('cashRegisters', organizationId);
    return removed;
  }

  async countByOrg(organizationId: string | undefined): Promise<number> {
    return this.prisma.cashRegister.count({
      where: { ...(organizationId ? { organizationId } : {}), active: true },
    });
  }
}
