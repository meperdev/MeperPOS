import { Stream } from 'node:stream';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { OrgRole, Prisma } from '@prisma/client';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { RequestUser } from '../interfaces/request-user.interface';

/**
 * Every property name that carries a cost, a margin or a profit, in a column or
 * in a serialized answer (S51). `cost-visibility.convention.spec.ts` fails when
 * the schema or the code gains one that is not here.
 */
export const COST_FIELDS: readonly string[] = [
  'costPrice',
  'costPriceSnapshot',
  'unitCost',
  'oldCost',
  'newCost',
  'cogs',
  'grossProfit',
  'netProfit',
  'potentialProfit',
  'marginPercentage',
  'grossMarginPercentage',
  'netMarginPercentage',
  // The inventory valued at cost; the name does not say it.
  'stockValue',
];

const HIDDEN = new Set(COST_FIELDS);

/**
 * A copy of `value` without the cost fields. The original is never touched:
 * services and the idempotent replays go on comparing what was stored.
 */
export function withoutCostFields(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(withoutCostFields);
  // Values that serialize themselves, not bags of fields.
  if (
    value instanceof Date ||
    Prisma.Decimal.isDecimal(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof Stream ||
    value instanceof StreamableFile
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !HIDDEN.has(key))
      .map(([key, child]) => [key, withoutCostFields(child)]),
  );
}

/**
 * Hides costs from cashiers in one place, on the way out (S51). The role is
 * compared as is: `hasEffectiveRole` also answers yes for an administrator.
 *
 * Registered globally, so it wraps the route interceptors: the audit log still
 * sees the whole answer.
 */
@Injectable()
export class CostVisibilityInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { user } = context
      .switchToHttp()
      .getRequest<{ user?: RequestUser }>();

    if (user?.role !== OrgRole.CASHIER) {
      return next.handle();
    }

    return next.handle().pipe(map(withoutCostFields));
  }
}
