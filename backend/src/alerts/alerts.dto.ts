import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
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

/** The low set of a very large catalog still fits; more is not a real notice. */
const MEMBERS_MAX = 5000;

/** One notice as the person saw it. */
export class ReadNoticeDto {
  @IsIn(ALERT_IDS)
  id: string;

  @IsString()
  @MaxLength(64)
  revision: string;

  // Absent, not null: a notice that does not stand for a set sends none.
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
  @ValidateNested({ each: true })
  @Type(() => ReadNoticeDto)
  notices: ReadNoticeDto[];
}
