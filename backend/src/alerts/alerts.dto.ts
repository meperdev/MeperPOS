import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsObject,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LIMIT_TYPES } from '../plan-limits/plan-limits.constants';

/** Every id the feed can answer with. */
export const ALERT_IDS: readonly string[] = [
  'billing:suspended',
  'billing:past-due',
  'billing:trial',
  ...LIMIT_TYPES.flatMap((type) =>
    ['exceeded', 'at-limit', 'near'].map((state) => `limits:${type}:${state}`),
  ),
  'stock:low',
  'loans:overdue',
  'tasks:overdue',
];

/**
 * What fits in a request. The client sends no members for a larger set, and the
 * mark is compared by its revision.
 */
const MEMBERS_MAX = 2000;

/** One notice as the person saw it. */
export class ReadNoticeDto {
  @IsIn(ALERT_IDS)
  id: string;

  @IsString()
  @MaxLength(64)
  revision: string;

  // Absent, not null: a notice without a set, or with one too large, sends none.
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(MEMBERS_MAX)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  members?: string[];
}

export class MarkAlertsReadDto {
  @IsArray()
  @ArrayMaxSize(ALERT_IDS.length)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ReadNoticeDto)
  notices: ReadNoticeDto[];
}
