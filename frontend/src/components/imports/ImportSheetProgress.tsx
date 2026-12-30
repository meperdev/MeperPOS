"use client";

import { Badge } from "@/components/ui/Badge";
import { LoadingState } from "@/components/ui/LoadingState";
import { FileSpreadsheet } from "lucide-react";
import { ImportNotices } from "./ImportNotices";
import { missingColumnsMessage, sheetLabel } from "./labels";
import type {
  ImportSheetStatus,
  ImportSheetSubStatus,
} from "@/types";

const statusLabels: Record<ImportSheetSubStatus, string> = {
  PENDING: "Pendiente",
  PROCESSING: "Procesando",
  COMPLETED: "Completada",
  REJECTED: "Rechazada",
  FAILED: "Falló",
};

const statusVariant: Record<
  ImportSheetSubStatus,
  "secondary" | "warning" | "success" | "danger"
> = {
  PENDING: "secondary",
  PROCESSING: "warning",
  COMPLETED: "success",
  REJECTED: "danger",
  FAILED: "danger",
};

/** The status carries no rejection message: it is built from what it does say. */
function rejectionReason(sheet: ImportSheetStatus): string | undefined {
  if (sheet.roleRejected) return sheet.roleRejectedMessage;
  if (sheet.planLimitRejected) return sheet.planLimitMessage;
  if (sheet.rejectionMessage) return sheet.rejectionMessage;
  return sheet.missingRequiredFields?.length
    ? missingColumnsMessage(sheet.missingRequiredFields)
    : undefined;
}

/** What happened to products that existed; a zero says nothing, so it is left out. */
export function ExistingCounts({
  updated,
  unchanged,
  skipped,
}: {
  updated: number;
  unchanged: number;
  skipped: number;
}) {
  return (
    <>
      {!!updated && (
        <Badge variant="success" className="justify-center">
          Actualizados: {updated}
        </Badge>
      )}
      {!!unchanged && (
        <Badge variant="secondary" className="justify-center">
          Sin cambios: {unchanged}
        </Badge>
      )}
      {!!skipped && (
        <Badge variant="warning" className="justify-center">
          Como estaban: {skipped}
        </Badge>
      )}
    </>
  );
}

interface ImportSheetProgressProps {
  sheets: ImportSheetStatus[];
  isLoading?: boolean;
  /** The photos of the productos sheet, which have their own progress. */
  photos?: React.ReactNode;
}

export function ImportSheetProgress({
  sheets,
  isLoading = false,
  photos,
}: ImportSheetProgressProps) {
  if (isLoading && sheets.length === 0) {
    return (
      <LoadingState
        icon={<FileSpreadsheet className="w-4 h-4" />}
        message="Cargando estado de la importación…"
        className="min-h-0 py-2"
      />
    );
  }

  if (sheets.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        Ninguna hoja reconocida en el archivo.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {sheets.map((sheet) => {
        const percent =
          sheet.totalRows > 0
            ? Math.round((sheet.processedRows / sheet.totalRows) * 100)
            : 0;

        const reason = rejectionReason(sheet);

        return (
          <div
            key={sheet.sheetId}
            className="rounded-xl border border-border/60 bg-muted/20 p-3.5 space-y-2"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm sm:text-sm font-semibold text-foreground">
                {sheetLabel(sheet.sheetId)}
              </span>
              <Badge variant={statusVariant[sheet.status]} dot>
                {statusLabels[sheet.status]}
              </Badge>
            </div>

            {reason && <p className="text-sm text-danger-text">{reason}</p>}

            {/* A rejected sheet did nothing: its reason says it all. */}
            {sheet.status !== "REJECTED" && (
              <>
            <div>
              <div className="flex justify-between text-[13px] text-muted-foreground tabular-nums mb-1">
                <span>
                  {sheet.processedRows} / {sheet.totalRows} filas
                </span>
                <span className="font-semibold text-foreground">{percent}%</span>
              </div>
              <div className="w-full h-2 rounded-sm bg-muted/60 overflow-hidden">
                <div
                  className="h-full rounded-sm bg-foreground/80 transition-[width] duration-150"
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
              <Badge variant="secondary" className="justify-center">
                Creados: {sheet.imported}
              </Badge>
              <ExistingCounts
                updated={sheet.updated}
                unchanged={sheet.unchanged}
                skipped={sheet.skipped}
              />
              <Badge
                variant={sheet.errors ? "danger" : "secondary"}
                className="justify-center"
              >
                Errores: {sheet.errors}
              </Badge>
              <Badge
                variant={sheet.warnings ? "primary" : "secondary"}
                className="justify-center"
              >
                Avisos: {sheet.warnings}
              </Badge>
            </div>
              </>
            )}

            <ImportNotices notices={sheet.notices} />

            {sheet.sheetId === "productos" && photos}
          </div>
        );
      })}
    </div>
  );
}
