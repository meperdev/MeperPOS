import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { LocationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertOperationalSiteWithin } from '../locations/authorized-site';
import { PlanLimitService } from '../plan-limits/plan-limits.service';
import { PLAN_LIMIT_TRANSACTION_OPTIONS } from '../plan-limits/plan-limits.constants';
import { CreateCashRegisterDto } from './dto/create-cash-register.dto';
import { UpdateCashRegisterDto } from './dto/update-cash-register.dto';

/**
 * S15: a create or update that passes its name pre-check can still lose
 * the race to a concurrent write at the same site (the create path's
 * pre-check runs before the quota lock, and a move takes no lock at
 * all); the database then answers P2002 on the per-site name unique
 * index `CashRegister_organizationId_locationId_name_key`. Only that
 * index maps to the name conflict — a P2002 on any other index (e.g.
 * the one-default-per-site partial index) keeps propagating unchanged.
 * Prisma reports the target either as the index name or as the field
 * list, so both shapes are recognized (as in the loans/payroll
 * services).
 */
function isCashRegisterNameRace(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return false;
  }
  const target = error.meta?.target;
  if (target === 'CashRegister_organizationId_locationId_name_key') {
    return true;
  }
  return (
    Array.isArray(target) &&
    target.length === 3 &&
    ['organizationId', 'locationId', 'name'].every((field) =>
      target.includes(field),
    )
  );
}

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
    client: Prisma.TransactionClient,
  ): Promise<void> {
    const site = await client.location.findFirst({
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
    await assertOperationalSiteWithin(client, organizationId, site);
  }

  async create(dto: CreateCashRegisterDto, organizationId: string | undefined) {
    if (!organizationId) {
      throw new BadRequestException(
        'Organization ID is required for this operation',
      );
    }
    await this.assertSiteInOrganization(
      dto.locationId,
      organizationId,
      this.prisma,
    );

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
    // take the last slot. B4: the transaction carries the shared
    // lock-wait budget, not Prisma's 5s default.
    const transaction = this.prisma.$transaction(async (tx) => {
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
    }, PLAN_LIMIT_TRANSACTION_OPTIONS);
    const cashRegister = await transaction.catch((error: unknown) => {
      // S15: the name pre-check above ran before the quota lock, so a
      // concurrent create at this site can win the name first.
      if (isCashRegisterNameRace(error)) {
        throw new ConflictException(
          'Cash register with this name already exists',
        );
      }
      throw error;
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
    // S14: the whole update is one transaction, so clearing the site's
    // defaults and promoting this register commit or roll back together;
    // all reads and writes go through `tx`. B10: a reactivation takes the
    // quota lock (held until commit), so the transaction carries the
    // shared lock-wait budget, not Prisma's 5s default.
    const transaction = this.prisma.$transaction(async (tx) => {
      // A reactivation reads the register under the quota lock, so a
      // concurrent reactivation of the same register that already took
      // the slot is seen as active instead of failing with a 403.
      if (dto.active === true) {
        await this.planLimitService.lockWithinTx(
          tx,
          'cashRegisters',
          organizationId,
        );
      }
      const current = await tx.cashRegister.findFirst({
        where: { id, organizationId },
      });
      if (!current) {
        throw new NotFoundException('Cash register not found');
      }

      // S13: an update may move the register to another site of the
      // organization; the name conflict and the default clearing are judged
      // against the target site.
      const targetLocationId = dto.locationId ?? current.locationId;
      if (dto.locationId !== undefined) {
        await this.assertSiteInOrganization(dto.locationId, organizationId, tx);
      }

      // S14: whenever the site or the name changes, the effective name
      // (the new one, or the current one when moving without a rename)
      // must not collide at the target site.
      if (dto.locationId !== undefined || dto.name !== undefined) {
        const existing = await tx.cashRegister.findFirst({
          where: {
            organizationId,
            locationId: targetLocationId,
            name: dto.name ?? current.name,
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
        const existingDefault = await tx.cashRegister.findFirst({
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

      // S14: reactivating an inactive register consumes a quota slot, so
      // re-check the plan limit inside this transaction (same lock and
      // 403 as the create path) before flipping `active`.
      if (dto.active === true && !current.active) {
        await this.planLimitService.assertCanCreateWithinTx(
          tx,
          'cashRegisters',
          organizationId,
        );
      }

      if (dto.isDefault) {
        await tx.cashRegister.updateMany({
          where: {
            organizationId,
            locationId: targetLocationId,
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }

      return tx.cashRegister.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.locationId !== undefined
            ? { locationId: dto.locationId }
            : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
        },
      });
    }, PLAN_LIMIT_TRANSACTION_OPTIONS);
    const updated = await transaction.catch((error: unknown) => {
      // S15: the in-transaction name check can pass and a concurrent
      // create (or move) at the target site still take the name first;
      // a move takes no quota lock, so nothing serializes the two.
      if (isCashRegisterNameRace(error)) {
        throw new ConflictException(
          'Cash register with this name already exists',
        );
      }
      throw error;
    });
    if (dto.active !== undefined) {
      // An edit can flip `active`, which is what the cached count counts.
      // Invalidated after the transaction commits, as before.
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
