"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isAxiosError, type AxiosResponse } from "axios";
import { useQueryClient } from "@tanstack/react-query";
import { api, getApiErrorDetails, getApiErrorMessage, SESSION_CHANGED_CODE } from "@/lib/api";
import {
  GROUP_BYTES,
  GROUP_FILES,
  MATCH_BATCH,
  planPhotos,
  type PlannedPhoto,
} from "@/lib/product-photos/plan";
import { reducePhoto } from "@/lib/product-photos/reduce";
import { readSelection, type PickedFile, type Selection } from "@/lib/product-photos/selection";
import { PhotoError } from "@/lib/product-photos/zip";
import { invalidateAfterWrite } from "./invalidateAfterWrite";
import type { ImageMatch, ImageUploadResult } from "@/types";

/** 80 requests a minute: the global limit is 100 and the app shares it. */
const REQUEST_GAP_MS = 750;
/** When a 429 does not say how long (Retry-After is not readable across origins). */
const RETRY_AFTER_MS = 15_000;
const REQUESTS_AT_ONCE = 2;
const FAILED_GROUPS_TO_STOP = 3;

const NOT_CONFIGURED = "La carga de fotos no está configurada en el servidor.";
const NO_ANSWER = "No llegó respuesta del servidor. Inténtalo de nuevo.";
const STOPPED_BY_FAILURES =
  "Tres grupos seguidos fallaron, así que la carga se detuvo. Revisa la conexión y reintenta.";

export type PhotosPhase = "choose" | "reading" | "review" | "uploading" | "result";

export interface PhotoOutcome {
  /** `unreadable` would fail again, so it is not retried. */
  status: ImageUploadResult["status"] | "unreadable";
  message?: string;
}

/** One reading or one upload; replaced or dropped, it sends nothing else. */
interface Run {
  scope: string | null;
  /** Cancels the requests in flight: the session or the screen is gone. */
  abort: AbortController;
  /** Starts nothing new: the person stopped, or going on makes no sense. */
  halt: AbortController;
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

function retryAfter(headers: Record<string, unknown> | undefined) {
  const seconds = Number(headers?.["retry-after"]);
  return seconds > 0 ? seconds * 1000 : RETRY_AFTER_MS;
}

export function useProductPhotos(readScope: () => string | null) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<PhotosPhase>("choose");
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [matches, setMatches] = useState<ImageMatch[]>([]);
  const [replace, setReplace] = useState(false);
  /** What this upload sends; `outcomes` speaks of it by position. */
  const [items, setItems] = useState<PlannedPhoto[]>([]);
  const [outcomes, setOutcomes] = useState<Record<number, PhotoOutcome>>({});
  const [stopping, setStopping] = useState(false);
  /** Why the upload ended early, when something other than the person did it. */
  const [reason, setReason] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);

  const plan = useMemo(
    () => (selection ? planPhotos(selection.photos, matches, replace) : null),
    [selection, matches, replace],
  );

  const current = useRef<Run | null>(null);
  const pace = useRef({ next: 0, blockedUntil: 0 });
  const scopeReader = useRef(readScope);
  useEffect(() => {
    scopeReader.current = readScope;
  }, [readScope]);

  const cancel = () => {
    current.current?.abort.abort();
    current.current?.halt.abort();
    current.current = null;
  };
  useEffect(() => cancel, []);

  useEffect(() => {
    if (phase !== "uploading") return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase]);

  const newRun = () => {
    cancel();
    const run: Run = {
      scope: scopeReader.current(),
      abort: new AbortController(),
      halt: new AbortController(),
    };
    current.current = run;
    return run;
  };

  /** Asked right before every request: nothing leaves for another session. */
  const halted = (run: Run) => {
    if (current.current !== run) return true;
    if (scopeReader.current() !== run.scope) cancel();
    return run.halt.signal.aborted;
  };

  /**
   * Sends one request in its turn and again after each 429. `undefined` means
   * it was not sent.
   */
  async function paced<T>(
    run: Run,
    request: (signal: AbortSignal) => Promise<AxiosResponse<T>>,
  ): Promise<T | undefined> {
    for (;;) {
      for (;;) {
        if (halted(run)) return undefined;
        const now = Date.now();
        const at = Math.max(pace.current.next, pace.current.blockedUntil);
        if (at <= now) break;
        await sleep(at - now, run.halt.signal);
      }
      pace.current.next = Date.now() + REQUEST_GAP_MS;
      try {
        return (await request(run.abort.signal)).data;
      } catch (failure) {
        if (!isAxiosError(failure) || failure.response?.status !== 429) throw failure;
        pace.current.blockedUntil = Date.now() + retryAfter(failure.response.headers);
      }
    }
  }

  const choose = async (picked: PickedFile[] | Promise<PickedFile[]>) => {
    const run = newRun();
    setPhase("reading");
    setError(null);
    try {
      const read = await readSelection(await picked);
      const found: ImageMatch[] = [];
      for (let at = 0; at < read.photos.length; at += MATCH_BATCH) {
        const names = read.photos.slice(at, at + MATCH_BATCH).map((photo) => photo.name);
        const data = await paced(run, (signal) =>
          api.post<{ results: ImageMatch[] }>("/products/images/match", { names }, { signal }),
        );
        if (!data) return;
        found.push(...data.results);
      }
      if (halted(run)) return;
      setSelection(read);
      setMatches(found);
      setReplace(false);
      setPhase("review");
    } catch (failure) {
      if (halted(run)) return;
      setError(
        failure instanceof PhotoError
          ? failure.message
          : getApiErrorMessage(failure, "No se pudieron revisar las fotos. Inténtalo de nuevo."),
      );
      setPhase("choose");
    }
  };

  const upload = async (
    planned: PlannedPhoto[],
    indices: number[],
    replacing: boolean,
  ) => {
    const run = newRun();
    setPhase("uploading");
    setStopping(false);
    setStopped(false);
    setReason(null);

    let failedInARow = 0;
    let ending: string | null = null;
    let mayHaveSaved = false;
    const end = (message: string) => {
      ending = message;
      run.halt.abort();
    };
    const record = (entries: Array<[number, PhotoOutcome]>) => {
      if (current.current !== run) return;
      setOutcomes((before) => ({ ...before, ...Object.fromEntries(entries) }));
    };

    type Ready = { index: number; blob: Blob; name: string };
    const send = async (batch: Ready[]) => {
      const form = new FormData();
      for (const { blob, name } of batch) form.append("files", blob, name);
      form.append(
        "productIds",
        JSON.stringify(batch.map(({ index }) => planned[index].productId)),
      );
      form.append("replace", String(replacing));
      try {
        const data = await paced(run, (signal) =>
          api.post<{ results: ImageUploadResult[] }>("/products/images", form, {
            signal,
            headers: { "Content-Type": "multipart/form-data" },
          }),
        );
        if (!data) return;
        failedInARow = 0;
        mayHaveSaved ||= data.results.some((result) => result.status === "saved");
        record(
          batch.map(({ index }, position) => {
            const { status, message } = data.results[position];
            return [index, { status, message }];
          }),
        );
      } catch (failure) {
        const status = isAxiosError(failure) ? failure.response?.status : undefined;
        // Without an answer, or with a broken one, it may have been saved.
        if (!status || status >= 500) mayHaveSaved = true;
        if (run.abort.signal.aborted) return;
        const { code } = getApiErrorDetails(failure, "");
        if (status === 503 || code === SESSION_CHANGED_CODE) {
          end(getApiErrorMessage(failure, NOT_CONFIGURED));
          return;
        }
        const message =
          !status || status >= 500 ? NO_ANSWER : getApiErrorMessage(failure, NO_ANSWER);
        record(batch.map(({ index }) => [index, { status: "failed", message }]));
        failedInARow += 1;
        if (failedInARow === FAILED_GROUPS_TO_STOP) end(STOPPED_BY_FAILURES);
      }
    };

    const inFlight = new Set<Promise<void>>();
    let group: Ready[] = [];
    let bytes = 0;
    const flush = async () => {
      const batch = group;
      group = [];
      bytes = 0;
      while (inFlight.size >= REQUESTS_AT_ONCE) await Promise.race(inFlight);
      if (batch.length === 0 || halted(run)) return;
      const sending: Promise<void> = send(batch).finally(() => inFlight.delete(sending));
      inFlight.add(sending);
    };

    // One photo at a time is read and reduced.
    for (const index of indices) {
      if (halted(run)) break;
      const { photo } = planned[index];
      let ready: Ready;
      try {
        ready = { index, ...(await reducePhoto(await photo.read(), photo.name)) };
      } catch (failure) {
        const message =
          failure instanceof PhotoError ? failure.message : "No se pudo leer el archivo.";
        record([[index, { status: "unreadable", message }]]);
        continue;
      }
      if (group.length === GROUP_FILES || bytes + ready.blob.size > GROUP_BYTES) await flush();
      group.push(ready);
      bytes += ready.blob.size;
    }
    await flush();
    await Promise.all(inFlight);

    if (mayHaveSaved) invalidateAfterWrite(queryClient, { queryKey: ["products"] });
    if (current.current !== run) return;
    setReason(ending);
    setStopped(run.halt.signal.aborted);
    setPhase("result");
  };

  const start = () => {
    if (!plan?.uploads.length) return;
    setItems(plan.uploads);
    setOutcomes({});
    void upload(plan.uploads, plan.uploads.map((_, index) => index), replace);
  };

  /** Failed and not sent; each of them once. */
  const retryable = items.flatMap((_, index) => {
    const status = outcomes[index]?.status;
    return !status || status === "failed" ? [index] : [];
  });

  const retry = () => {
    setOutcomes((before) =>
      Object.fromEntries(
        Object.entries(before).filter(([, outcome]) => outcome.status !== "failed"),
      ),
    );
    void upload(items, retryable, replace);
  };

  const stop = () => {
    current.current?.halt.abort();
    setStopping(true);
  };

  const reset = () => {
    cancel();
    setPhase("choose");
    setError(null);
    setSelection(null);
    setMatches([]);
    setItems([]);
    setOutcomes({});
  };

  return {
    phase,
    error,
    plan,
    rejected: selection?.rejected ?? [],
    replace,
    setReplace,
    items,
    outcomes,
    stopping,
    stopped,
    reason,
    retryable: retryable.length,
    choose,
    start,
    stop,
    retry,
    reset,
  };
}
