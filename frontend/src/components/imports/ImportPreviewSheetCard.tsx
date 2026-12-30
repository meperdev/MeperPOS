"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/Table";
import { cn } from "@/lib/utils";
import { ImportNotices } from "./ImportNotices";
import { ImportRowEvidence } from "./ImportRowEvidence";
import {
  COUNT_FIELDS,
  MONEY_FIELDS,
  fieldLabel,
  formatImportValue,
  sheetLabel,
} from "./labels";
import type { ImportPreviewSheet } from "@/types";

const VISIBLE_ERRORS = 5;
const IDENTIFIER_FIELDS = new Set([
  "sku",
  "barcode",
  "documentNumber",
  "accountNumber",
  "phone",
]);

const count = (value: number) => value.toLocaleString("es-CO");

function resultLine(sheet: ImportPreviewSheet): string {
  if (sheet.rejected) {
    return sheet.totalRows === 1
      ? "No se creará su única fila"
      : `No se creará ninguna de sus ${count(sheet.totalRows)} filas`;
  }
  const { willCreate, errorCount, existing } = sheet;
  const matched = existing?.matched ?? 0;
  const parts = [
    willCreate > 0 && `${count(willCreate)} ${willCreate === 1 ? "se creará" : "se crearán"}`,
    matched > 0 && `${count(matched)} ${matched === 1 ? "ya existe" : "ya existen"}`,
    errorCount > 0 && `${count(errorCount)} con error`,
  ].filter(Boolean);
  return parts.join(", ") || "Ninguna fila para crear";
}

function ErrorList({ errors }: { errors: ImportPreviewSheet["errors"] }) {
  return (
    <ul className="divide-y divide-danger/10">
      {errors.map((error) => (
        <li key={`${error.row}-${error.code}`} className="px-3 py-2">
          <ImportRowEvidence {...error} />
        </li>
      ))}
    </ul>
  );
}

/** `total` counts the failing rows, those the server did not send included. */
export function RowErrors({
  errors,
  total,
}: {
  errors: ImportPreviewSheet["errors"];
  total: number;
}) {
  const rest = errors.slice(VISIBLE_ERRORS);
  const unsent = total - errors.length;

  return (
    <div className="overflow-hidden rounded-lg border border-danger/30 bg-danger/5">
      <ErrorList errors={errors.slice(0, VISIBLE_ERRORS)} />
      {rest.length > 0 && (
        <details className="border-t border-danger/10">
          <summary className="cursor-pointer px-3 py-2 text-[13px] font-medium text-foreground">
            Ver {count(rest.length)} {rest.length === 1 ? "error más" : "errores más"}
          </summary>
          <ErrorList errors={rest} />
        </details>
      )}
      {unsent > 0 && (
        <p className="border-t border-danger/10 px-3 py-2 text-[13px] text-muted-foreground">
          Se muestran {count(errors.length)} de {count(total)} errores;
          faltan {count(unsent)} en esta lista.
        </p>
      )}
    </div>
  );
}

function ScrollableTable({ children }: { children: React.ReactNode }) {
  return (
    <div
      tabIndex={0}
      className="overflow-x-auto rounded-lg border border-border/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {children}
    </div>
  );
}

function SampleTable({ sheet }: { sheet: ImportPreviewSheet }) {
  const fields = [...new Set(sheet.sample.flatMap(({ values }) => Object.keys(values)))];
  const numeric = (field: string) => MONEY_FIELDS.has(field) || COUNT_FIELDS.has(field);

  return (
    <ScrollableTable>
      <Table>
        <caption className="sr-only">Datos de ejemplo de {sheetLabel(sheet.sheetId)}</caption>
        <TableHeader>
          <TableRow>
            <TableCell as="th" numeric>Fila</TableCell>
            {fields.map((field) => (
              <TableCell key={field} as="th" numeric={numeric(field)} className="whitespace-nowrap">
                {fieldLabel(field)}
              </TableCell>
            ))}
          </TableRow>
        </TableHeader>
        <tbody>
          {sheet.sample.map(({ row, values }) => (
            <TableRow key={row}>
              <TableCell numeric>{row}</TableCell>
              {fields.map((field) => {
                const value = values[field] ? formatImportValue(field, values[field]) : "—";
                return (
                  <TableCell key={field} numeric={numeric(field)} className="whitespace-nowrap">
                    <span
                      title={value}
                      className={cn(
                        "inline-block max-w-56 truncate align-bottom",
                        IDENTIFIER_FIELDS.has(field) && "id-text",
                      )}
                    >
                      {value}
                    </span>
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </tbody>
      </Table>
    </ScrollableTable>
  );
}

function ColumnTable({ sheet }: { sheet: ImportPreviewSheet }) {
  return (
    <ScrollableTable>
      <Table>
        <caption className="sr-only">Columnas de {sheetLabel(sheet.sheetId)}</caption>
        <TableHeader>
          <TableRow>
            <TableCell as="th">Columna del archivo</TableCell>
            <TableCell as="th">Se guarda como</TableCell>
          </TableRow>
        </TableHeader>
        <tbody>
          {sheet.columns.map(({ header, field }, index) => (
            <TableRow key={index}>
              <TableCell className="break-words">{header}</TableCell>
              <TableCell className={cn(!field && "text-muted-foreground")}>
                {field ? fieldLabel(field) : "Se ignora"}
              </TableCell>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </ScrollableTable>
  );
}

export function ImportPreviewSheetCard({
  sheet,
  children,
}: {
  sheet: ImportPreviewSheet;
  children?: React.ReactNode;
}) {
  const titleId = useId();
  const [open, setOpen] = useState({ sample: false, columns: false });

  const toggle = (panel: keyof typeof open, label: string) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={open[panel]}
      onClick={() => setOpen((current) => ({ ...current, [panel]: !current[panel] }))}
    >
      {label}
      <ChevronDown
        className={cn("h-3.5 w-3.5", open[panel] && "rotate-180")}
        aria-hidden="true"
      />
    </Button>
  );
  const hasBody =
    sheet.rejected || sheet.notices.length > 0 || sheet.errors.length > 0 || !!children;

  return (
    <section aria-labelledby={titleId}>
      <Card className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h5 id={titleId} className="text-sm font-semibold text-foreground">
            {sheetLabel(sheet.sheetId)}
          </h5>
          {sheet.rejected && <Badge variant="danger">Rechazada</Badge>}
          <p className="text-[13px] tabular-nums text-muted-foreground">{resultLine(sheet)}</p>
        </div>

        {hasBody && (
          <div className="min-w-0 basis-full space-y-2">
            {sheet.rejected && (
              <p className="text-sm text-danger-text">{sheet.rejectionMessage}</p>
            )}
            <ImportNotices notices={sheet.notices} />
            {/* In a file that updates products, the decision goes first. */}
            {sheet.existing && children}
            {sheet.errors.length > 0 && (
              <RowErrors errors={sheet.errors} total={sheet.errorCount} />
            )}
            {!sheet.existing && children}
          </div>
        )}

        <div className="ml-auto flex flex-wrap justify-end gap-1">
          {sheet.sample.length > 0 && toggle("sample", "Ver datos de ejemplo")}
          {sheet.columns.length > 0 && toggle("columns", "Ver columnas del archivo")}
        </div>

        {open.sample && (
          <div className="min-w-0 basis-full">
            <SampleTable sheet={sheet} />
          </div>
        )}
        {open.columns && (
          <div className="min-w-0 basis-full">
            <ColumnTable sheet={sheet} />
          </div>
        )}
      </Card>
    </section>
  );
}
