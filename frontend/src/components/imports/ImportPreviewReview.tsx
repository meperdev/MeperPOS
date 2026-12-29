"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { IGNORED_CODES } from "./ImportNotices";
import { ImportPreviewSheetCard } from "./ImportPreviewSheetCard";
import { ignoredSheetsMessage, sheetLabel } from "./labels";
import type { ImportPreview } from "@/types";

const count = (value: number) => value.toLocaleString("es-CO");

function Total({ testId, label, value }: { testId: string; label: string; value: number }) {
  return (
    <div data-testid={testId}>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="stat-number text-xl font-semibold text-foreground sm:text-[28px]">
        {count(value)}
      </dd>
    </div>
  );
}

interface ImportPreviewReviewProps {
  preview: ImportPreview;
  confirming: boolean;
  onConfirm: () => void;
  onChooseAnother: () => void;
}

export function ImportPreviewReview({
  preview,
  confirming,
  onConfirm,
  onChooseAnother,
}: ImportPreviewReviewProps) {
  const totalsId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const assumedIn = preview.sheets
    .filter((sheet) => sheet.notices.some((notice) => !IGNORED_CODES.has(notice.code)))
    .map((sheet) => sheetLabel(sheet.sheetId));
  const rejected = preview.sheets
    .filter((sheet) => sheet.rejected)
    .map((sheet) => sheetLabel(sheet.sheetId));
  const nothingReason =
    preview.willCreate > 0
      ? null
      : rejected.length === preview.sheets.length
        ? "No hay nada que importar: todas las hojas fueron rechazadas."
        : "No hay nada que importar: ninguna fila se puede crear. Corrige el archivo y revísalo de nuevo.";
  const reasonId = `${totalsId}-reason`;

  return (
    <div className="space-y-3">
      <Card className="space-y-3 p-4">
        <div className="min-w-0">
          <h4
            ref={headingRef}
            tabIndex={-1}
            aria-describedby={totalsId}
            className="text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Revisión del archivo
          </h4>
          <p className="truncate text-[13px] text-muted-foreground">{preview.fileName}</p>
        </div>

        <dl id={totalsId} className="flex flex-wrap gap-x-8 gap-y-2">
          <Total testId="preview-will-create" label="Filas que se crearán" value={preview.willCreate} />
          <Total
            testId="preview-will-not-create"
            label="Filas que no se crearán"
            value={preview.totalRows - preview.willCreate}
          />
        </dl>

        <div className="space-y-1 text-[13px] text-muted-foreground">
          {rejected.length > 0 && <p>Hojas rechazadas: {rejected.join(", ")}.</p>}
          {assumedIn.length > 0 && (
            <p className="font-medium text-foreground">
              El importador asume datos en: {assumedIn.join(", ")}. Revísalos antes de importar.
            </p>
          )}
          {preview.ignoredSheets.length > 0 && (
            <p>{ignoredSheetsMessage(preview.ignoredSheets)}</p>
          )}
          {preview.errorCount > 0 && (
            <p>
              Las filas con error no frenan las demás: puedes corregirlas en el archivo y
              revisarlo de nuevo, o una por una después de importar.
            </p>
          )}
        </div>

        {nothingReason && (
          <p id={reasonId} className="text-sm text-danger-text">
            {nothingReason}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={onConfirm}
            loading={confirming}
            disabled={preview.willCreate === 0}
            aria-describedby={nothingReason ? reasonId : undefined}
          >
            Importar {count(preview.willCreate)} {preview.willCreate === 1 ? "fila" : "filas"}
          </Button>
          <Button variant="secondary" onClick={onChooseAnother} disabled={confirming}>
            Elegir otro archivo
          </Button>
        </div>
      </Card>

      {preview.sheets.map((sheet) => (
        <ImportPreviewSheetCard key={sheet.sheetId} sheet={sheet} />
      ))}
    </div>
  );
}
