"use client";

import { useState } from "react";
import { isAxiosError } from "axios";
import { ImportPhotos } from "@/components/imports/ImportPhotos";
import { ImportPreviewReview } from "@/components/imports/ImportPreviewReview";
import { ignoredSheetsMessage } from "@/components/imports/labels";
import { ImportUpload } from "@/components/imports/ImportUpload";
import { TemplateDownloadButton } from "@/components/imports/TemplateDownloadButton";
import {
  ExistingCounts,
  ImportSheetProgress,
} from "@/components/imports/ImportSheetProgress";
import { ImportSheetErrors } from "@/components/imports/ImportSheetErrors";
import { ProductPhotosCard } from "@/components/product-photos/ProductPhotosCard";
import { useFullImport } from "@/contexts/ImportContext";
import { useToast } from "@/contexts/ToastContext";
import { api, getApiErrorMessage } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingState } from "@/components/ui/LoadingState";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { SettingsCard } from "../../_components/SettingsCard";
import {
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  RefreshCcw,
} from "lucide-react";
import type { ImportSheetRowError } from "@/types";

interface ExportTileDefinition {
  type: string;
  title: string;
  description: string;
  hasDates: boolean;
}

const EXPORT_TILES: ExportTileDefinition[] = [
  {
    type: "products",
    title: "Productos",
    description: "Exporta el catálogo de productos y su stock.",
    hasDates: false,
  },
  {
    type: "sales",
    title: "Ventas",
    description: "Exporta las ventas del período seleccionado.",
    hasDates: true,
  },
  {
    type: "customers",
    title: "Clientes",
    description: "Exporta la cartera de clientes registrados.",
    hasDates: false,
  },
  {
    type: "inventory",
    title: "Movimientos",
    description: "Exporta los movimientos de inventario del período.",
    hasDates: true,
  },
  {
    type: "expenses",
    title: "Gastos",
    description: "Exporta los gastos registrados en el negocio.",
    hasDates: false,
  },
  {
    type: "economic",
    title: "Económico",
    description: "Exporta el reporte económico consolidado del período.",
    hasDates: true,
  },
];

const STATUS_LABELS: Record<string, string> = {
  PARSING: "Analizando archivo",
  PROCESSING: "Procesando",
  COMPLETED: "Completada",
  FAILED: "Falló",
};

const EXPORT_FORMATS: Array<{ value: "excel" | "csv"; label: string }> = [
  { value: "excel", label: "Excel" },
  { value: "csv", label: "CSV" },
];

function ExportTile({ type, title, description, hasDates }: ExportTileDefinition) {
  const toast = useToast();
  const [format, setFormat] = useState<"excel" | "csv">("excel");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportData(`/exports/${type}`, {
        format,
        type,
        ...(startDate && { startDate }),
        ...(endDate && { endDate }),
      });
      toast.success("Exportación generada correctamente");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo generar la exportación"));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      data-testid={`export-tile-${type}`}
      className="flex flex-col gap-3 py-4 last:pb-0 @3xl:flex-row @3xl:items-end @3xl:justify-between"
    >
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{description}</p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end @3xl:shrink-0">
        {hasDates && (
          <div className="grid grid-cols-2 gap-2">
            <Input
              type="date"
              label="Desde"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
            <Input
              type="date"
              label="Hasta"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
        )}

        <div className="sm:w-28">
          <Select
            value={format}
            onChange={(value) => setFormat(value as "excel" | "csv")}
            placeholder="Formato de exportación"
            options={EXPORT_FORMATS}
          />
        </div>

        <Button
          variant="secondary"
          type="button"
          onClick={handleExport}
          loading={exporting}
          className="shrink-0"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" /> Exportar
        </Button>
      </div>
    </div>
  );
}

export default function ImportDataSettingsPage() {
  const toast = useToast();
  const {
    previewImport,
    preview,
    productChoice,
    setProductChoice,
    confirmImport,
    discardPreview,
    jobMissing,
    statusQuery,
    startData,
    retryRow,
    retryImages,
    downloadTemplate,
    reset,
  } = useFullImport();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [showExportSection, setShowExportSection] = useState(false);
  const [backToFile, setBackToFile] = useState(false);

  const status = jobMissing ? undefined : statusQuery.data;
  const hasStarted = !!startData;
  const isProcessing = status?.status === "PARSING" || status?.status === "PROCESSING";
  const isFinished = status?.status === "COMPLETED" || status?.status === "FAILED";
  // Nothing is known about the job: no counters, status or sheets to claim.
  const statusUnavailable = jobMissing || (statusQuery.isError && !status);

  const onFileSelected = (file: File) => {
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      toast.error("Formato no soportado. Usa un archivo .xlsx");
      return;
    }

    setSelectedFile(file);
  };

  // Per-call callbacks do not run once the job is reset for another session.
  const handleReview = () => {
    if (!selectedFile) return;

    previewImport.mutate(selectedFile, {
      onError: (error) =>
        toast.error(getApiErrorMessage(error, "No se pudo revisar el archivo")),
    });
  };

  const handleConfirm = () => {
    if (!preview) return;

    confirmImport.mutate(preview, {
      onSuccess: () => toast.success("Importación iniciada correctamente"),
      onError: (error) => {
        const code = isAxiosError(error) ? error.response?.status : undefined;
        // Already confirmed: the screen moves on to its status.
        if (code === 409) return;
        if (code === 404) {
          setSelectedFile(null);
          setBackToFile(true);
          toast.error("La revisión venció. Elige el archivo de nuevo.");
          return;
        }
        toast.error(getApiErrorMessage(error, "No se pudo iniciar la importación"));
      },
    });
  };

  const handleChooseAnother = () => {
    discardPreview();
    setSelectedFile(null);
    setBackToFile(true);
  };

  const handleDownloadTemplate = async () => {
    try {
      await downloadTemplate.mutateAsync();
      toast.success("Plantilla descargada correctamente");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo descargar la plantilla"));
    }
  };

  const handleRetryRow = async (
    error: ImportSheetRowError,
    correctedData: Record<string, unknown>,
  ) => {
    try {
      await retryRow.mutateAsync({
         rowIndex: error.row ?? error.rowIndex ?? 0,
        sheetId: error.sheetId,
        correctedData,
      });
      toast.success("Fila reintentada correctamente");
    } catch (error) {
      toast.error(getApiErrorMessage(error, "No se pudo reintentar la fila"));
    }
  };

  const handleRetryImages = () => {
    retryImages.mutate(undefined, {
      onError: (error) => {
        toast.error(getApiErrorMessage(error, "No se pudieron reintentar las fotos"));
        void statusQuery.refetch();
      },
    });
  };

  const handleReset = () => {
    reset();
    setSelectedFile(null);
  };

  return (
    // One readable column: the progress and error rows of an import do not gain
    // from the full width of the shell.
    <div className="max-w-4xl space-y-4">
      <PageHeader
        title="Importar y exportar"
        subtitle="Carga masiva en Excel y descarga de respaldos operativos"
      />

      <SettingsCard
        title="Importación multi-hoja"
        description="Importa productos, clientes, proveedores y usuarios desde un archivo (.xlsx)"
        icon={<Database className="w-4 h-4" />}
      >
        <div className="space-y-4">
          {!hasStarted && !preview && !previewImport.isPending && (
            <>
              <ImportUpload
                selectedFile={selectedFile}
                onFileSelected={onFileSelected}
                onClear={() => setSelectedFile(null)}
                focusOnMount={backToFile}
              />

              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={handleReview} disabled={!selectedFile}>
                  Revisar archivo
                </Button>
                <TemplateDownloadButton
                  onDownload={handleDownloadTemplate}
                  loading={downloadTemplate.isPending}
                />
              </div>
            </>
          )}

          <div role="status" className="empty:sr-only">
            {previewImport.isPending && (
              <LoadingState
                icon={<FileSpreadsheet />}
                message="Analizando el archivo…"
                className="min-h-0 py-6"
              />
            )}
            {!hasStarted && preview && (
              <p className="sr-only">
                {preview.willCreate === 0
                  ? "Revisión lista."
                  : preview.willCreate === 1
                    ? "Revisión lista: 1 fila se creará."
                    : `Revisión lista: ${preview.willCreate.toLocaleString("es-CO")} filas se crearán.`}
              </p>
            )}
          </div>

          {!hasStarted && preview && (
            <ImportPreviewReview
              key={preview.jobId}
              preview={preview}
              choice={productChoice}
              onChoiceChange={setProductChoice}
              confirming={confirmImport.isPending}
              onConfirm={handleConfirm}
              onChooseAnother={handleChooseAnother}
            />
          )}

          {statusUnavailable && (
            <ErrorState
              message={
                jobMissing
                  ? "Importación no encontrada"
                  : "No se pudo consultar el estado de la importación."
              }
              retryLabel="Reintentar"
              onRetry={jobMissing ? undefined : () => void statusQuery.refetch()}
            />
          )}

          {hasStarted && !statusUnavailable && (
            <>
              <div className="rounded-lg bg-muted/40 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-muted-foreground">
                      Archivo
                    </p>
                    <p className="text-sm sm:text-sm font-semibold text-foreground truncate mt-0.5">
                      {selectedFile?.name ?? "Importación en curso"}
                    </p>
                  </div>

                  <Badge
                    variant={
                      status?.status === "FAILED"
                        ? "danger"
                        : isProcessing
                          ? "warning"
                          : isFinished
                            ? "success"
                            : "primary"
                    }
                    dot
                  >
                    {STATUS_LABELS[status?.status ?? "PARSING"] ?? status?.status}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                  <Badge variant="secondary" className="justify-center">
                    Procesados: {status?.processedRows ?? 0}
                  </Badge>
                  <Badge
                    variant={status?.importedCount ? "success" : "secondary"}
                    className="justify-center"
                  >
                    Creados: {status?.importedCount ?? 0}
                  </Badge>
                  <ExistingCounts
                    updated={status?.updated ?? 0}
                    unchanged={status?.unchanged ?? 0}
                    skipped={status?.skippedCount ?? 0}
                  />
                  <Badge
                    variant={status?.errorCount ? "danger" : "secondary"}
                    className="justify-center"
                  >
                    Errores: {status?.errorCount ?? 0}
                  </Badge>
                </div>
              </div>

              {!!status?.ignoredSheets.length && (
                <p className="text-[13px] text-muted-foreground">
                  {ignoredSheetsMessage(status.ignoredSheets)}
                </p>
              )}

              <ImportSheetProgress
                sheets={status?.sheets ?? []}
                isLoading={statusQuery.isLoading && hasStarted}
                photos={
                  <ImportPhotos
                    images={status?.images ?? null}
                    retrying={retryImages.isPending}
                    onRetry={handleRetryImages}
                  />
                }
              />

              <ImportSheetErrors
                errors={status?.errors ?? []}
                retryPending={retryRow.isPending}
                onRetry={handleRetryRow}
              />
            </>
          )}

          {hasStarted && (isFinished || jobMissing) && (
            <div className="flex items-center justify-end gap-2">
              <div className="flex-1" />
              {status?.status === "COMPLETED" && (
                <div className="flex items-center gap-1.5 text-[13px] text-success-text">
                  <CheckCircle2 className="w-4 h-4" />
                  Importación finalizada
                </div>
              )}
              <TemplateDownloadButton
                onDownload={handleDownloadTemplate}
                loading={downloadTemplate.isPending}
              />
              <Button variant="primary" onClick={handleReset} disabled={retryRow.isPending}>
                <RefreshCcw className="w-4 h-4" /> Nueva importación
              </Button>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-[13px] text-muted-foreground">
            <FileSpreadsheet className="w-4 h-4 shrink-0 mt-0.5 text-muted-foreground" />
            <span>
              El archivo debe contener las hojas Productos, Clientes, Proveedores y
              Usuarios. Descarga la plantilla para conocer las columnas requeridas.
              Al revisar el archivo no se guarda nada: la importación empieza cuando
              la confirmas.
            </span>
          </div>
        </div>
      </SettingsCard>

      <ProductPhotosCard />

      <SettingsCard
        title="Exportar datos"
        description="Descarga los datos del negocio en formato Excel o CSV"
        icon={<Download className="w-4 h-4" />}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-xl text-sm sm:text-sm text-muted-foreground">
              Exporta productos, ventas, clientes, movimientos, gastos y el reporte
              económico consolidado.
            </p>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => setShowExportSection((current) => !current)}
              className="w-full sm:w-auto shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {showExportSection ? "Ocultar exportación" : "Exportar datos"}
            </Button>
          </div>

          {showExportSection && (
            <div className="@container">
              <div className="divide-y divide-border/60 border-t border-border/60">
                {EXPORT_TILES.map((tile) => (
                  <ExportTile key={tile.type} {...tile} />
                ))}
              </div>
            </div>
          )}
        </div>
      </SettingsCard>
    </div>
  );
}
