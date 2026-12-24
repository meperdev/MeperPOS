import {
  IsString,
  IsNumber,
  Min,
  Max,
  IsDateString,
  IsEnum,
  IsOptional,
  IsNotEmpty,
  MaxLength,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationArguments,
} from 'class-validator';
import { PaymentMethod, PaymentRecordStatus } from '@prisma/client';

/**
 * Covered-period rule (S3): `periodEnd` must be after `periodStart`. When
 * either value is not a parseable date string, `@IsDateString` already
 * reports it, so this constraint only compares readable dates.
 */
@ValidatorConstraint({ name: 'periodEndAfterPeriodStart', async: false })
class PeriodEndAfterPeriodStartConstraint implements ValidatorConstraintInterface {
  validate(periodEnd: unknown, args: ValidationArguments): boolean {
    const { periodStart } = args.object as { periodStart?: unknown };
    const start = new Date(periodStart as string).getTime();
    const end = new Date(periodEnd as string).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) {
      return true;
    }
    return end > start;
  }

  defaultMessage(): string {
    return 'periodEnd must be after periodStart';
  }
}

/**
 * A1: the column is `Decimal(10,2)`, so an amount below one centavo or
 * with more than 2 decimals would be stored rounded (0.001 becomes 0.00)
 * and a PAID row could reactivate an organization with a stored zero.
 * The shortest string form of a JSON number names its exact decimals.
 */
@ValidatorConstraint({ name: 'amountAtMostTwoDecimals', async: false })
class AmountAtMostTwoDecimalsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return false;
    }
    return /^-?\d+(?:\.\d{1,2})?$/.test(String(value));
  }

  defaultMessage(): string {
    return 'amount must have at most 2 decimal places';
  }
}

export class CreatePaymentRecordDto {
  @IsString()
  @MaxLength(64)
  organizationId: string;

  // S-02/A1/S15: a payment amount is at least 0.01 (one centavo) with at
  // most 2 decimals and at most 99999999.99, the Decimal(10,2) maximum;
  // zero, negative, sub-centavo or overflowing amounts never reach the
  // service and can never reactivate an organization.
  @IsNumber()
  @Min(0.01)
  @Max(99999999.99)
  @Validate(AmountAtMostTwoDecimalsConstraint)
  amount: number;

  @IsEnum(PaymentMethod)
  method: PaymentMethod;

  @IsDateString()
  @IsOptional()
  date?: string;

  @IsEnum(PaymentRecordStatus)
  @IsOptional()
  status?: PaymentRecordStatus;

  @IsDateString()
  periodStart: string;

  @IsDateString()
  @Validate(PeriodEndAfterPeriodStartConstraint)
  periodEnd: string;

  // One key per submission attempt: a retry with the same key returns the
  // first record instead of creating a second payment row (S-04).
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey: string;
}
