import { useId } from "react";
import { fieldLabel, formatImportValue } from "./labels";
import { defaultSite } from "./existing";
import type { ImportExisting, ImportProductChoice } from "@/types";

type Change = ImportExisting["changes"][number];

const MAX_ROWS = 20;

const count = (value: number) => value.toLocaleString("es-CO");

function shown(field: string, value: string): string {
  if (value === "") return "Vacío";
  if (field === "taxRate") return `${count(Number(value))} %`;
  return formatImportValue(field, value);
}

/** What the choice does to the stock of the chosen site, if anything. */
function stockLine(
  stock: Change["stock"],
  choice: ImportProductChoice,
  siteId: string,
): string | null {
  if (!stock || choice.stock === "keep") return null;
  const current = stock.current[siteId] ?? 0;
  if (choice.stock === "add") {
    return stock.file === 0
      ? null
      : `${count(current)} + ${count(stock.file)} = ${count(current + stock.file)}`;
  }
  return stock.file === current ? null : `${count(current)} → ${count(stock.file)}`;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

interface ImportExistingChangesProps {
  existing: ImportExisting;
  choice: ImportProductChoice;
  /** How many products the choice changes, the ones not listed included. */
  update: { count: number; upTo: boolean };
}

/** Before and after of the first rows the choice would change. */
export function ImportExistingChanges({ existing, choice, update }: ImportExistingChangesProps) {
  const titleId = useId();
  const siteId = choice.locationId ?? defaultSite(existing.sites)?.id;
  // The server says which rows change: none of them would fail with the choice.
  const rows = existing.changes
    .filter((change) => change.choices[siteId]?.includes(choice.stock))
    .slice(0, MAX_ROWS)
    .map((change) => ({ ...change, stockLine: stockLine(change.stock, choice, siteId) }));
  const rest = update.count - rows.length;

  if (rows.length === 0) return null;

  return (
    <div role="group" aria-labelledby={titleId} className="space-y-1.5">
      <p id={titleId} className="text-[13px] font-semibold text-foreground">
        Antes y después
      </p>
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
        {rows.map((change) => (
          <li key={change.row} className="space-y-1 px-3 py-2 text-[13px]">
            <p className="break-words">
              <span className="tabular-nums text-muted-foreground">Fila {change.row} · </span>
              <span className="text-sm font-medium text-foreground">{change.name}</span>{" "}
              <span className="id-text text-muted-foreground">{change.sku}</span>
            </p>
            <dl>
              {change.fields.map(({ field, before, after }) => (
                <Line
                  key={field}
                  label={fieldLabel(field)}
                  value={`${shown(field, before)} → ${shown(field, after)}`}
                />
              ))}
              {change.stockLine && <Line label="Stock" value={change.stockLine} />}
            </dl>
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <p className="text-[13px] tabular-nums text-muted-foreground">
          y {update.upTo ? "hasta " : ""}
          {count(rest)} {rest === 1 ? "producto más" : "productos más"} con cambios.
        </p>
      )}
    </div>
  );
}
