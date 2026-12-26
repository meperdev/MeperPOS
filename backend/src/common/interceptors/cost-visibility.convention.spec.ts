import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Prisma } from '@prisma/client';
import { COST_FIELDS } from './cost-visibility.interceptor';

/**
 * S51: a cashier never receives a cost. The interceptor covers every endpoint,
 * current or new, as long as it answers through Nest and names the value with a
 * listed field. These checks fail when either stops being true.
 */
const SRC = join(__dirname, '..', '..');
const COST_NAME = /cost|profit|margin|cogs/i;

/** Named like a cost, carrying none: flags, local variables and PDF layout. */
const NOT_A_VALUE = new Set([
  'costChanged',
  'costInferred',
  'itemCogs',
  'productGrossProfit',
  'rawCostPrice',
  'margin',
]);

/** Write their own response, so the interceptor never sees it. */
const OWN_RESPONSE = [
  'exports/exports.controller.ts',
  'imports/imports.controller.ts',
  'purchase-orders/purchase-orders.controller.ts',
  'sales/sales.controller.ts',
];

function sources(dir: string): [string, string][] {
  return readdirSync(dir).flatMap((entry): [string, string][] => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      return ['testing', 'seeding'].includes(entry) ? [] : sources(full);
    }
    return /(?<!\.spec|\.test|\.d)\.ts$/.test(entry)
      ? [[relative(SRC, full), readFileSync(full, 'utf8')]]
      : [];
  });
}

const unlisted = (names: string[]) =>
  [...new Set(names)].filter(
    (name) =>
      COST_NAME.test(name) &&
      !COST_FIELDS.includes(name) &&
      !NOT_A_VALUE.has(name),
  );

describe('cost fields are all listed (S51)', () => {
  it('lists every cost, margin and profit column of the schema', () => {
    const columns = Prisma.dmmf.datamodel.models.flatMap((model) =>
      model.fields.map((field) => field.name),
    );

    expect(unlisted(columns)).toEqual([]);
  });

  it('lists every cost, margin and profit property the code writes', () => {
    const properties = sources(SRC).flatMap(([, code]) =>
      [...code.matchAll(/^\s*(?:readonly )?(\w+)\??:/gm)].map(
        (match) => match[1],
      ),
    );

    expect(unlisted(properties)).toEqual([]);
  });

  it('knows every controller that writes its own response', () => {
    const own = sources(SRC)
      .filter(
        ([path, code]) =>
          path.endsWith('.controller.ts') && /@Res\(\)/.test(code),
      )
      .map(([path]) => path)
      .sort();

    expect(own).toEqual(OWN_RESPONSE);
  });
});
