"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ImportRowEvidence } from "./ImportRowEvidence";
import { fieldLabel, sheetLabel } from "./labels";
import type { ImportSheetId, ImportSheetRowError } from "@/types";

function groupBySheet(errors: ImportSheetRowError[]): ImportSheetId[] {
  return [...new Set(errors.map((error) => error.sheetId))];
}

const rowNumber = (error: ImportSheetRowError) => error.row ?? error.rowIndex;
const rowId = (error: ImportSheetRowError) => `${error.sheetId}-${rowNumber(error)}`;

/** The other cells of the row, so the person knows what is being corrected. */
function RestOfRow({ error }: { error: ImportSheetRowError }) {
  const rest = Object.entries(error.rowData ?? {}).filter(([field]) => field !== error.field);
  if (rest.length === 0) return null;

  return (
    <p className="break-words text-[13px] text-muted-foreground">
      Resto de la fila:{" "}
      {rest.map(([field, value], index) => (
        <span key={field}>
          {index > 0 && " · "}
          {fieldLabel(field)} <span className="text-foreground">{value}</span>
        </span>
      ))}
    </p>
  );
}

interface ImportSheetErrorsProps {
  errors: ImportSheetRowError[];
  retryPending?: boolean;
  onRetry: (
    error: ImportSheetRowError,
    correctedData: Record<string, unknown>,
  ) => void;
}

export function ImportSheetErrors({
  errors,
  retryPending = false,
  onRetry,
}: ImportSheetErrorsProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement | null>(null);

  // The person asked for the field: it takes the focus, its value selected.
  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  if (errors.length === 0) {
    return null;
  }

  const startEditing = (error: ImportSheetRowError, button: HTMLButtonElement) => {
    const { field = "" } = error;
    editButton.current = button;
    setEditing(rowId(error));
    setDraft(field === "password" ? "" : (error.rowData?.[field] ?? error.value ?? ""));
  };

  const cancel = () => {
    setEditing(null);
    editButton.current?.focus();
  };

  return (
    <div className="rounded-xl border border-danger/30 bg-danger/5 overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-danger/20 bg-danger/10">
        <p className="text-[13px] font-semibold text-danger-text">
          Errores por hoja
        </p>
      </div>

      <div className="divide-y divide-danger/10">
        {groupBySheet(errors).map((sheetId) => (
          <div key={sheetId} className="p-3.5 space-y-2">
            <p className="text-[13px] font-semibold text-muted-foreground">
              {sheetLabel(sheetId)}
            </p>
            {errors
              .filter((error) => error.sheetId === sheetId)
              .map((error) => {
                const { field } = error;
                const editable = !!field && !error.retriedSuccess;

                return (
                  <div
                    key={rowId(error)}
                    data-testid={`import-error-row-${rowNumber(error)}`}
                    className="rounded-lg border border-danger/20 bg-card/80 p-3 space-y-2"
                  >
                    <ImportRowEvidence
                      row={rowNumber(error)}
                      code={error.code ?? error.errorCode ?? "UNKNOWN_ERROR"}
                      subject={error.subject}
                      field={field}
                      value={error.value}
                      message={error.message}
                      resolved={error.retriedSuccess}
                      action={
                        editable && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={(event) => startEditing(error, event.currentTarget)}
                          >
                            <Pencil className="w-3.5 h-3.5" /> Editar
                          </Button>
                        )
                      }
                    />

                    {editable && editing === rowId(error) && (
                      <form
                        className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-3"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (!retryPending) onRetry(error, { [field]: draft });
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== "Escape") return;
                          event.preventDefault();
                          cancel();
                        }}
                      >
                        <RestOfRow error={error} />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <Input
                            ref={inputRef}
                            label={fieldLabel(field)}
                            type={field === "password" ? "password" : "text"}
                            autoComplete={field === "password" ? "new-password" : "off"}
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                          />
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="submit"
                            size="sm"
                            loading={retryPending}
                            disabled={retryPending}
                          >
                            <RefreshCcw className="w-3.5 h-3.5" /> Reintentar fila
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={cancel}>
                            Cancelar
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
          </div>
        ))}
      </div>
    </div>
  );
}
