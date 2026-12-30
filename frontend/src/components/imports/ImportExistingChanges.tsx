import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { cn } from "@/lib/utils";
import { COUNT_FIELDS, MONEY_FIELDS, fieldLabel, formatImportValue } from "./labels";
import { defaultSite, stockAfter } from "./existing";
import type { ImportExisting, ImportProductChoice } from "@/types";

const MAX_ROWS = 20;
const FIRST_ROWS = 8;
// On a phone each product is a block of labelled lines: beside the name there
// is room for one before and after, so a scrolling table would hide the rest.
const PHONE_CELL =
  "max-sm:flex max-sm:flex-wrap max-sm:justify-between max-sm:gap-x-3 max-sm:px-3 max-sm:py-1";

const count = (value: number) => value.toLocaleString("es-CO");

function shown(field: string, value: string): string {
  if (value === "") return "Vacío";
  if (field === "taxRate") return `${count(Number(value))} %`;
  return formatImportValue(field, value);
}

const isNumeric = (field: string) =>
  field === "stock" || MONEY_FIELDS.has(field) || COUNT_FIELDS.has(field);

/** Today's value and the one the file leaves, told apart without colour. */
function ChangeCell({ field, change }: { field: string; change?: [string, string] }) {
  return (
    <TableCell
      numeric={isNumeric(field)}
      className={cn(PHONE_CELL, !change && "max-sm:hidden")}
    >
      <span className="text-muted-foreground sm:hidden">{fieldLabel(field)}</span>
      {change ? (
        <span className={cn(isNumeric(field) && "whitespace-nowrap")}>
          <span data-before className="text-muted-foreground">
            {change[0]}
          </span>{" "}
          <span aria-hidden="true" className="text-muted-foreground">
            →
          </span>
          <span className="sr-only">pasa a</span>{" "}
          <strong className="font-semibold text-foreground">{change[1]}</strong>
        </span>
      ) : (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            —
          </span>
          <span className="sr-only">Sin cambio</span>
        </>
      )}
    </TableCell>
  );
}

interface ImportExistingChangesProps {
  existing: ImportExisting;
  choice: ImportProductChoice;
  /** How many products the choice changes, the ones not listed included. */
  update: { count: number; upTo: boolean };
}

/** The first products the choice would change, as they are and will be. */
export function ImportExistingChanges({ existing, choice, update }: ImportExistingChangesProps) {
  const [expanded, setExpanded] = useState(false);
  const siteId = choice.locationId ?? defaultSite(existing.sites)?.id;
  // The server says which rows change: none of them would fail with the choice.
  const rows = existing.changes
    .filter((change) => change.choices[siteId]?.includes(choice.stock))
    .slice(0, MAX_ROWS)
    .map(({ row, name, sku, fields, stock }) => {
      const cells = new Map<string, [string, string]>(
        fields.map(({ field, before, after }) => [
          field,
          [shown(field, before), shown(field, after)],
        ]),
      );
      if (stock && choice.stock !== "keep") {
        const current = stock.current[siteId] ?? 0;
        const next = stockAfter(choice.stock, current, stock.file);
        if (next !== current) cells.set("stock", [count(current), count(next)]);
      }
      return { row, name, sku, cells };
    });
  const rest = update.count - rows.length;

  if (rows.length === 0) return null;

  // Stock is the last column, whichever row first brings it.
  const fields = [...new Set(rows.flatMap(({ cells }) => [...cells.keys()]))].sort(
    (a, b) => Number(a === "stock") - Number(b === "stock"),
  );

  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto rounded-lg border border-border/60 bg-card">
        <Table className="max-sm:block">
          <caption className="border-b border-border/60 px-4 py-2 text-left text-sm font-semibold text-foreground max-sm:block max-sm:px-3">
            Así van a quedar
          </caption>
          <TableHeader className="max-sm:sr-only">
            <TableRow>
              <TableCell as="th">Producto</TableCell>
              {fields.map((field) => (
                <TableCell
                  key={field}
                  as="th"
                  numeric={isNumeric(field)}
                  className="whitespace-nowrap"
                >
                  {fieldLabel(field)}
                </TableCell>
              ))}
            </TableRow>
          </TableHeader>
          <tbody className="max-sm:block">
            {(expanded ? rows : rows.slice(0, FIRST_ROWS)).map(({ row, name, sku, cells }) => (
              <TableRow key={row} className="max-sm:block max-sm:py-2">
                <TableCell
                  as="th"
                  scope="row"
                  className="min-w-40 text-left text-sm font-medium text-foreground max-sm:block max-sm:px-3 max-sm:py-1"
                >
                  <span className="block break-words">{name}</span>{" "}
                  <span className="id-text block text-[13px] font-normal text-muted-foreground">
                    {sku}
                  </span>
                </TableCell>
                {fields.map((field) => (
                  <ChangeCell key={field} field={field} change={cells.get(field)} />
                ))}
              </TableRow>
            ))}
          </tbody>
        </Table>
      </div>
      {rows.length > FIRST_ROWS && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Ver menos" : `Ver los ${rows.length}`}
        </Button>
      )}
      {rest > 0 && (
        <p className="text-[13px] tabular-nums text-muted-foreground">
          y {update.upTo ? "hasta " : ""}
          {count(rest)} {rest === 1 ? "producto más" : "productos más"} con cambios.
        </p>
      )}
    </div>
  );
}
