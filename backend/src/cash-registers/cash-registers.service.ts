import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { LocationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertOperationalSiteWithin } from '../locations/authorized-site';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { CreateCashRegisterDto } from './dto/create-cash-register.dto';
import { UpdateCashRegisterDto } from './dto/update-cash-register.dto';

@Injectable()
export class CashRegistersService {
  constructor(
    private prisma: PrismaService,
    private planLimitService: PlanLimitService,
  ) {}

  /**
   * S13/A3: the site a register names must be an operational store of the
   * organization — a warehouse has no till, and a paused (non-operational)
   * site cannot operate registers until it operates again.
   */
  private async assertSiteInOrganization(
    locationId: string,
    organizationId: string,
  ): Promise<void> {
    const site = await this.prisma.location.findFirst({
      where: { id: locationId, organizationId },
      select: { id: true, type: true, active: true, isDefault: true },
    });
    if (!site) {
      throw new BadRequestException(
        'Cash register site must belong to the organization',
      );
    }
    if (site.type !== LocationType.STORE) {
      throw new BadRequestException('Cash register site must be a store');
    }
    await assertOperationalSiteWithin(this.prisma, organizationId, site);
  }

  async create(dto: CreateCashRegisterDto, organizationId: string | undefined) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    await this.assertSiteInOrganization(dto.locationId, organizationId);

    // S13: register names are unique per site, not per organization.
    const existing = await this.prisma.cashRegister.findFirst({
      where: {
        organizationId,
        locationId: dto.locationId,
        name: dto.name,
      },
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
        // S13: one default register per site.
        await tx.cashRegister.updateMany({
          where: {
            organizationId,
            locationId: dto.locationId,
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }

      return tx.cashRegister.create({
        data: {
          name: dto.name,
          locationId: dto.locationId,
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

  async findAll(organizationId: string | undefined, locationId?: string) {
    return this.prisma.cashRegister.findMany({
      where: {
        organizationId: this.requireOrganizationId(organizationId),
        ...(locationId ? { locationId } : {}),
      },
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
    const current = await this.findOne(id, organizationId);

    // S13: an update may move the register to another site of the
    // organization; the name conflict and the default clearing are judged
    // against the target site.
    const targetLocationId = dto.locationId ?? current.locationId;
    if (dto.locationId !== undefined) {
      await this.assertSiteInOrganization(dto.locationId, organizationId);
    }

    if (dto.name) {
      const existing = await this.prisma.cashRegister.findFirst({
        where: {
          organizationId,
          locationId: targetLocationId,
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

    // A1: moving the site's default register carries its default flag with
    // it; when the target site already has a default, moving would break
    // the one-default-per-site index, so refuse it here — like the name
    // conflict above — and leave the register where it is. An explicit
    // `isDefault: true` on the update keeps the clearing behaviour below.
    if (
      dto.isDefault === undefined &&
      current.isDefault &&
      targetLocationId !== current.locationId
    ) {
      const existingDefault = await this.prisma.cashRegister.findFirst({
        where: {
          organizationId,
          locationId: targetLocationId,
          isDefault: true,
          NOT: { id },
        },
      });
      if (existingDefault) {
        throw new ConflictException(
          'A default cash register already exists at this site',
        );
      }
    }

    if (dto.isDefault) {
      await this.prisma.cashRegister.updateMany({
        where: {
          organizationId,
          locationId: targetLocationId,
          isDefault: true,
        },
        data: { isDefault: false },
      });
    }

    const updated = await this.prisma.cashRegister.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.locationId !== undefined ? { locationId: dto.locationId } : {}),
        ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
      },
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
