"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { IGNORED_CODES } from "./ImportNotices";
import { ImportExistingProducts } from "./ImportExistingProducts";
import { findExisting, plannedUpdate } from "./existing";
import { ImportPreviewSheetCard } from "./ImportPreviewSheetCard";
import { ignoredSheetsMessage, sheetLabel } from "./labels";
import type { ImportPreview, ImportProductChoice } from "@/types";

const count = (value: number) => value.toLocaleString("es-CO");

/** What the button does: create, update, or both. */
function actionLabel(create: number, update: { count: number; upTo: boolean }) {
  const updated = `${update.upTo ? "hasta " : ""}${count(update.count)}`;
  if (update.count === 0) return `Crear ${count(create)} ${create === 1 ? "fila" : "filas"}`;
  if (create > 0) return `Crear ${count(create)} y actualizar ${updated}`;
  return `Actualizar ${updated} ${update.count === 1 ? "producto" : "productos"}`;
}

function existingSummary(
  matched: number,
  updating: boolean,
  update: { count: number; upTo: boolean },
) {
  const one = matched === 1;
  const exist = one ? "1 producto ya existe" : `${count(matched)} productos ya existen`;
  if (!updating) return `${exist} y ${one ? "queda como está" : "quedan como están"}.`;
  if (update.count === 0) return `${exist} y no se actualiza ninguno.`;
  const verb = update.count === 1 ? "actualiza" : "actualizan";
  return `${exist}: se ${verb} ${update.upTo ? "hasta " : ""}${count(update.count)}.`;
}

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
  choice: ImportProductChoice;
  onChoiceChange: (choice: ImportProductChoice) => void;
  confirming: boolean;
  onConfirm: () => void;
  onChooseAnother: () => void;
}

export function ImportPreviewReview({
  preview,
  choice,
  onChoiceChange,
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
  const existing = findExisting(preview);
  const updating = choice.existing === "update";
  const update = plannedUpdate(existing, choice);
  const nothing = preview.willCreate === 0 && update.count === 0;
  const nothingReason = !nothing
    ? null
    : existing
      ? updating
        ? "No hay nada que cambiar: no hay filas para crear y ningún producto cambiaría."
        : "No hay nada que crear. Para cambiar los productos que ya existen, elige «Actualizarlos»."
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
          {preview.existingCount > 0 && (
            <Total
              testId="preview-existing"
              label="Productos que ya existen"
              value={preview.existingCount}
            />
          )}
          <Total
            testId="preview-will-not-create"
            label="Filas que no se crearán"
            value={preview.totalRows - preview.willCreate - preview.existingCount}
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

        {existing && (
          <p aria-live="polite" className="text-sm tabular-nums text-foreground">
            {existingSummary(existing.matched, updating, update)}
          </p>
        )}

        {nothingReason && (
          <p id={reasonId} className="text-sm text-danger-text">
            {nothingReason}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            onClick={onConfirm}
            loading={confirming}
            disabled={nothing}
            aria-describedby={nothingReason ? reasonId : undefined}
          >
            {actionLabel(preview.willCreate, update)}
          </Button>
          <Button variant="secondary" onClick={onChooseAnother} disabled={confirming}>
            Elegir otro archivo
          </Button>
        </div>
      </Card>

      {preview.sheets.map((sheet) => (
        <ImportPreviewSheetCard
          key={sheet.sheetId}
          sheet={
            updating
              ? sheet
              : {
                  ...sheet,
                  notices: sheet.notices.filter(({ code }) => code !== "NOT_UPDATED_FIELDS"),
                }
          }
        >
          {sheet.existing && (
            <ImportExistingProducts
              existing={sheet.existing}
              choice={choice}
              onChange={onChoiceChange}
            />
          )}
        </ImportPreviewSheetCard>
      ))}
    </div>
  );
}
