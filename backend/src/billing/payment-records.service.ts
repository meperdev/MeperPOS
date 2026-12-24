import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePaymentRecordDto } from './dto/create-payment-record.dto';
import {
  PaymentRecordStatus,
  OrgStatus,
  BillingStatus,
  Prisma,
} from '@prisma/client';

@Injectable()
export class PaymentRecordsService {
  constructor(private prisma: PrismaService) {}

  async findAllByOrg(organizationId: string | undefined) {
    return this.prisma.paymentRecord.findMany({
      where: { ...(organizationId ? { organizationId } : {}) },
      orderBy: { date: 'desc' },
    });
  }

  async findOne(id: string, organizationId: string) {
    return this.prisma.paymentRecord.findFirst({
      where: { id, organizationId },
    });
  }

  async create(dto: CreatePaymentRecordDto) {
    // S-02/S3/A1 validation runs before any read or write, so rejected input
    // leaves payment records and the organization exactly as they were. The
    // DTO enforces the same rules at the boundary; the service repeats them
    // because it is also reachable without the HTTP layer. The column is
    // Decimal(10,2): below 0.01 or beyond 2 decimals it would store a
    // rounded (possibly zero) amount for a PAID record, and above
    // 99999999.99 it would overflow as a server error (S15).
    const cents = dto.amount * 100;
    if (
      !Number.isFinite(dto.amount) ||
      dto.amount < 0.01 ||
      dto.amount > 99999999.99 ||
      Math.abs(cents - Math.round(cents)) > 1e-4
    ) {
      throw new BadRequestException(
        'amount must be between 0.01 and 99999999.99 with at most 2 decimal places',
      );
    }
    const periodStart = new Date(dto.periodStart);
    const periodEnd = new Date(dto.periodEnd);
    if (
      Number.isNaN(periodStart.getTime()) ||
      Number.isNaN(periodEnd.getTime()) ||
      periodEnd.getTime() <= periodStart.getTime()
    ) {
      throw new BadRequestException('periodEnd must be after periodStart');
    }
    if (!dto.idempotencyKey?.trim()) {
      throw new BadRequestException('idempotencyKey is required');
    }

    const status = dto.status ?? PaymentRecordStatus.PAID;

    // S-04 idempotent replay: a retry with the same key returns the first
    // record and creates no second row.
    const existing = await this.prisma.paymentRecord.findFirst({
      where: {
        organizationId: dto.organizationId,
        idempotencyKey: dto.idempotencyKey,
      },
    });
    if (existing) {
      return existing;
    }

    try {
      // S-04 atomicity: the payment row and the organization update commit
      // together or not at all.
      return await this.prisma.$transaction(async (tx) => {
        if (status === PaymentRecordStatus.PAID) {
          // A2: serialize payment creators on the organization row before
          // paidUntil is read below. Without the lock, two concurrent PAID
          // payments with different keys both read the same paidUntil and
          // the later commit overwrites the greater periodEnd with a stale
          // one; holding the row makes each read see every committed max.
          await tx.$queryRaw`
            SELECT "id" FROM "Organization" WHERE "id" = ${dto.organizationId} FOR UPDATE`;
        }
        const record = await tx.paymentRecord.create({
          data: {
            organizationId: dto.organizationId,
            amount: dto.amount,
            method: dto.method,
            date: dto.date ? new Date(dto.date) : new Date(),
            status,
            periodStart,
            periodEnd,
            idempotencyKey: dto.idempotencyKey,
          },
        });

        if (record.status === PaymentRecordStatus.PAID) {
          const organization = await tx.organization.findUnique({
            where: { id: dto.organizationId },
            select: { paidUntil: true },
          });
          const currentPaidUntil = organization?.paidUntil ?? null;
          const paidUntil =
            currentPaidUntil && currentPaidUntil > periodEnd
              ? currentPaidUntil
              : periodEnd;
          await tx.organization.update({
            where: { id: dto.organizationId },
            data: {
              status: OrgStatus.ACTIVE,
              billingStatus: BillingStatus.PAID,
              pastDueAt: null,
              paidUntil,
            },
          });
        }

        return record;
      });
    } catch (error) {
      // Lost the unique race against a concurrent insert with the same key:
      // the winner's row is the response, never a second row.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await this.prisma.paymentRecord.findFirst({
          where: {
            organizationId: dto.organizationId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  }
}
