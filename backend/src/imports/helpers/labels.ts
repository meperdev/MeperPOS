import { normalizeLookupKey } from './row-validator';

/** Lookup key of each way of writing a value -> the code that is saved. */
export type ValueLabels<T extends string> = ReadonlyMap<string, T>;

/** Each code under its own name plus the labels the UI shows for it. */
export function valueLabels<T extends string>(
  labels: Record<T, string[]>,
): ValueLabels<T> {
  return new Map(
    (Object.entries(labels) as Array<[T, string[]]>).flatMap(
      ([code, written]) =>
        [code, ...written].map(
          (label) => [normalizeLookupKey(label), code] as const,
        ),
    ),
  );
}

/** The code a cell means, ignoring case and accents. */
export function lookupLabel<T extends string>(
  labels: ValueLabels<T>,
  written: string,
): T | undefined {
  return labels.get(normalizeLookupKey(written));
}
