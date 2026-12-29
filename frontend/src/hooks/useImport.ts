"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { invalidateAfterWrite } from "./invalidateAfterWrite";
import { confirmBody, initialChoice, KEEP_EXISTING } from "@/components/imports/existing";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  ImportConfirmResponse,
  ImportFullJobStatus,
  ImportJobStatus,
  ImportPreview,
  ImportProductChoice,
  ImportSheetId,
  ImportStartResponse,
} from "@/types";

export type ImportMode = "products" | "full";

function isMissingJob(error: unknown) {
  return isAxiosError(error) && error.response?.status === 404;
}

function fileForm(file: File) {
  const formData = new FormData();
  formData.append("file", file);
  return formData;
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
 * and `GET /imports/full-template`. The multi-sheet screen starts through
 * `previewImport` (`/imports/full/preview`, writes nothing) and `confirmImport`
 * (`/imports/:jobId/confirm`). The default `"products"` mode preserves the
 * legacy product-import endpoints and query keys (the product-only UI was
 * folded into the multi-sheet importer, which now lives under `/settings`).
 */
export function useImport<TMode extends ImportMode = "products">(
  options: { mode?: TMode; readScope?: () => string | null } = {},
) {
  const mode: ImportMode = options.mode ?? "products";
  const isFull = mode === "full";
  const queryClient = useQueryClient();
  const [job, setJob] = useState<{
    data: Pick<ImportStartResponse, "jobId" | "totalRows">;
    scope: string | null | undefined;
  } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // Lives with the preview: each new one starts changing nothing.
  const [productChoice, setProductChoice] = useState<ImportProductChoice>(KEEP_EXISTING);
  const startData = job?.data ?? null;
  const jobId = startData?.jobId ?? null;
  // Resetting a mutation does not stop a late onSuccess from running.
  const generation = useRef(0);

  const startUrl = isFull ? "/imports/full" : "/imports/products";
  const templateUrl = isFull ? "/imports/full-template" : "/imports/products/template";
  const statusQueryKey = useMemo(() => ["imports", mode, jobId], [mode, jobId]);

  const startImport = useMutation({
    mutationKey: ["imports", mode, "start"],
    onMutate: () => ({ generation: generation.current, scope: options.readScope?.() }),
    mutationFn: (file: File) =>
      api
        .postWithFormData<ImportStartResponse>(startUrl, fileForm(file))
        .then((res) => res.data),
    onSuccess: (data, _file, started) => {
      if (started?.generation === generation.current) {
        setJob({ data, scope: started.scope });
      }
    },
  });

  const previewImport = useMutation({
    mutationKey: ["imports", mode, "preview"],
    onMutate: () => generation.current,
    mutationFn: (file: File) =>
      api
        .postWithFormData<ImportPreview>("/imports/full/preview", fileForm(file))
        .then((res) => res.data),
    onSuccess: (data, _file, started) => {
      if (started !== generation.current) return;
      setPreview(data);
      setProductChoice(initialChoice(data));
    },
  });

  const confirmImport = useMutation({
    mutationKey: ["imports", mode, "confirm"],
    onMutate: () => ({ generation: generation.current, scope: options.readScope?.() }),
    mutationFn: ({ jobId }: ImportPreview) => {
      const url = `/imports/${jobId}/confirm`;
      const body = confirmBody(productChoice);
      return (
        body
          ? api.post<ImportConfirmResponse>(url, body)
          : api.post<ImportConfirmResponse>(url)
      ).then((res) => res.data);
    },
    onSuccess: (data, _preview, started) => {
      if (started?.generation !== generation.current) return;
      setJob({ data, scope: started.scope });
      setPreview(null);
    },
    onError: (error, confirmed, started) => {
      if (started?.generation !== generation.current || !isAxiosError(error)) return;
      const code = error.response?.status;
      // Already confirmed: that job is running or done, so follow it.
      if (code === 409) setJob({ data: confirmed, scope: started.scope });
      if (code === 404 || code === 409) setPreview(null);
    },
  });

  const statusQuery = useQuery<ImportJobStatus | ImportFullJobStatus>({
    queryKey: statusQueryKey,
    queryFn: () =>
      api
        .get<ImportJobStatus | ImportFullJobStatus>(`/imports/${jobId}/status`)
        .then((res) => res.data),
    // The SuperAdmin switch resets active queries before React sees the new
    // scope. Check the job's original scope at refetch time, not just on render.
    enabled: () => !!jobId && job?.scope === options.readScope?.(),
    refetchInterval: (query) => {
      if (isMissingJob(query.state.error)) return false;
      const status = query.state.data?.status;
      if (status === "PARSING" || status === "PROCESSING") {
        return 2000;
      }
      // The photos run after the rows.
      const data = query.state.data;
      if (data && "sheets" in data && data.images?.status === "RUNNING") return 2000;

      return false;
    },
  });

  // Both the status poll and retry-row report cumulative writes. Only a
  // terminal job counts: another sheet's success must not refresh products.
  const status = statusQuery.data;
  const products =
    status && "sheets" in status
      ? status.sheets.find((sheet) => sheet.sheetId === "productos")
      : undefined;
  const writtenProducts =
    status?.status === "COMPLETED" || status?.status === "FAILED"
      ? "sheets" in status
        ? (products?.imported ?? 0) + (products?.updated ?? 0)
        : status.importedCount
      : 0;
  const images = status && "sheets" in status ? status.images : null;
  const savedPhotos = images?.status === "COMPLETED" ? images.saved : 0;
  useEffect(() => {
    if (writtenProducts > 0 || savedPhotos > 0) {
      invalidateAfterWrite(queryClient, { queryKey: ["products"] });
    }
  }, [queryClient, jobId, writtenProducts, savedPhotos]);

  // Retries answer with the status of the job.
  const showStatus = (
    data: ImportJobStatus | ImportFullJobStatus,
    started: number | undefined,
  ) => {
    if (!jobId || started !== generation.current) return;
    void queryClient.cancelQueries({ queryKey: statusQueryKey });
    queryClient.setQueryData(statusQueryKey, data);
  };

  const retryRow = useMutation({
    mutationKey: ["imports", mode, "retry-row"],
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
    onSuccess: (data, _payload, started) => showStatus(data, started),
  });

  const retryImages = useMutation({
    mutationKey: ["imports", mode, "retry-images"],
    onMutate: () => generation.current,
    mutationFn: () =>
      api
        .post<ImportFullJobStatus>(`/imports/${jobId}/retry-images`)
        .then((res) => res.data),
    onSuccess: (data, _variables, started) => showStatus(data, started),
  });

  const downloadTemplate = useMutation({
    mutationFn: () => api.downloadData(templateUrl),
  });

  // Removing the query in reset() would let the still-mounted observer
  // recreate the old entry before switching to the idle key.
  useEffect(() => {
    if (!jobId) return;
    return () => {
      queryClient.removeQueries({ queryKey: statusQueryKey, exact: true });
    };
  }, [jobId, queryClient, statusQueryKey]);

  const reset = () => {
    generation.current += 1;
    setJob(null);
    setPreview(null);
    startImport.reset();
    previewImport.reset();
    confirmImport.reset();
    retryRow.reset();
    retryImages.reset();

    // reset() detaches the observers but retains files and row data in memory.
    const mutations = queryClient.getMutationCache();
    for (const mutation of mutations.findAll({ mutationKey: ["imports", mode] })) {
      mutations.remove(mutation);
    }
  };

  return {
    jobId,
    startData,
    startImport,
    previewImport,
    preview,
    productChoice,
    setProductChoice,
    confirmImport,
    discardPreview: () => setPreview(null),
    jobMissing: isMissingJob(statusQuery.error),
    statusQuery: statusQuery as UseQueryResult<
      TMode extends "full" ? ImportFullJobStatus : ImportJobStatus
    >,
    retryRow,
    retryImages,
    downloadTemplate,
    reset,
  };
}
