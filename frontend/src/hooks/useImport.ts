"use client";

import { useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { invalidateAfterWrite } from "./invalidateAfterWrite";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  ImportFullJobStatus,
  ImportJobStatus,
  ImportSheetId,
  ImportStartResponse,
} from "@/types";

export type ImportMode = "products" | "full";

function isMissingJob(error: unknown) {
  return isAxiosError(error) && error.response?.status === 404;
}

export type RetryRowPayload = {
  rowIndex: number;
  correctedData: Record<string, unknown>;
  /** Required for multi-sheet imports; omitted for product-only retries. */
  sheetId?: ImportSheetId;
};

/**
 * Generalizes the product-only importer to the multi-sheet importer.
 * Pass `{ mode: "full" }` to use `POST /imports/full`, the sheet-aware
 * `/imports/:jobId/status` and `/imports/:jobId/retry-row` (sending `sheetId`),
 * and `GET /imports/full-template`. The default `"products"` mode preserves the
 * legacy product-import endpoints and query keys (the product-only UI was
 * folded into the multi-sheet importer, which now lives under `/settings`).
 */
export function useImport<TMode extends ImportMode = "products">(
  options: { mode?: TMode } = {},
) {
  const mode: ImportMode = options.mode ?? "products";
  const isFull = mode === "full";
  const queryClient = useQueryClient();
  const [startData, setStartData] = useState<ImportStartResponse | null>(null);
  const jobId = startData?.jobId ?? null;
  // Resetting a mutation does not stop a late onSuccess from running.
  const generation = useRef(0);

  const startUrl = isFull ? "/imports/full" : "/imports/products";
  const templateUrl = isFull ? "/imports/full-template" : "/imports/products/template";
  const statusQueryKey = ["imports", isFull ? "full" : "products", jobId];

  const startImport = useMutation({
    onMutate: () => generation.current,
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append("file", file);

      return api
        .postWithFormData<ImportStartResponse>(startUrl, formData)
        .then((res) => res.data);
    },
    onSuccess: (data, _file, started) => {
      if (started === generation.current) setStartData(data);
    },
  });

  const statusQuery = useQuery<ImportJobStatus | ImportFullJobStatus>({
    queryKey: statusQueryKey,
    queryFn: () =>
      api
        .get<ImportJobStatus | ImportFullJobStatus>(`/imports/${jobId}/status`)
        .then((res) => res.data),
    enabled: !!jobId,
    refetchInterval: (query) => {
      if (isMissingJob(query.state.error)) return false;
      const status = query.state.data?.status;
      if (status === "PARSING" || status === "PROCESSING") {
        return 1000;
      }

      return false;
    },
  });

  // Both the status poll and retry-row report cumulative creations. Only a
  // terminal job counts: another sheet's success must not refresh products.
  const status = statusQuery.data;
  const importedProducts =
    status?.status === "COMPLETED" || status?.status === "FAILED"
      ? "sheets" in status
        ? status.sheets.find((sheet) => sheet.sheetId === "productos")?.imported ?? 0
        : status.importedCount
      : 0;
  useEffect(() => {
    if (importedProducts > 0) {
      invalidateAfterWrite(queryClient, { queryKey: ["products"] });
    }
  }, [queryClient, jobId, importedProducts]);

  const retryRow = useMutation({
    onMutate: () => generation.current,
    mutationFn: (payload: RetryRowPayload) => {
      if (!jobId) {
        throw new Error("No hay un trabajo de importacion activo");
      }

      return api
        .post<ImportJobStatus | ImportFullJobStatus>(
          `/imports/${jobId}/retry-row`,
          payload,
        )
        .then((res) => res.data);
    },
    onSuccess: (data, _payload, started) => {
      if (!jobId || started !== generation.current) return;
      void queryClient.cancelQueries({ queryKey: statusQueryKey });
      queryClient.setQueryData(statusQueryKey, data);
    },
  });

  const downloadTemplate = useMutation({
    mutationFn: () => api.downloadData(templateUrl),
  });

  const reset = () => {
    if (jobId) {
      queryClient.removeQueries({ queryKey: statusQueryKey });
    }

    generation.current += 1;
    setStartData(null);
    startImport.reset();
    retryRow.reset();
  };

  return {
    jobId,
    startData,
    startImport,
    jobMissing: isMissingJob(statusQuery.error),
    statusQuery: statusQuery as UseQueryResult<
      TMode extends "full" ? ImportFullJobStatus : ImportJobStatus
    >,
    retryRow,
    downloadTemplate,
    reset,
  };
}
