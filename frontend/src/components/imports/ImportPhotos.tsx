"use client";

import { useEffect, useRef } from "react";
import { PhotoList } from "@/components/product-photos/PhotoList";
import { ProgressBar, tallyText } from "@/components/product-photos/PhotoUpload";
import { Button } from "@/components/ui/Button";
import type { ImportImages } from "@/types";

const count = (value: number) => value.toLocaleString("es-CO");

interface ImportPhotosProps {
  images: ImportImages | null;
  retrying: boolean;
  onRetry: () => void;
}

/** The photos of the address column: their own progress and failures. */
export function ImportPhotos({ images, retrying, onRetry }: ImportPhotosProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const running = images?.status === "RUNNING";
  const wasRunning = useRef(running);

  // The result takes the focus only when it was nowhere: never from a field.
  useEffect(() => {
    if (wasRunning.current && !running && document.activeElement === document.body) {
      headingRef.current?.focus();
    }
    wasRunning.current = running;
  }, [running]);

  const retry = () => {
    // The button goes away with the retry: keep the focus on the photos.
    headingRef.current?.focus();
    onRetry();
  };

  const done = images ? images.saved + images.skipped + images.failed : 0;
  const pending = images ? images.total - done : 0;
  const tally = images ? tallyText(images) : "";

  return (
    <>
      {/* Mounted before the photos, so that its changes are announced. */}
      <p role="status" data-testid="photos-announcement" className="sr-only">
        {!images
          ? ""
          : running
            ? "La importación terminó. Las fotos se están cargando."
            : `Carga de fotos terminada: ${tally}.`}
      </p>
      {images && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <h4
            ref={headingRef}
            tabIndex={-1}
            className="text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Fotos
          </h4>
          {running && (
            <p className="text-sm tabular-nums text-foreground">
              La importación terminó.{" "}
              {pending === 1 ? "Falta 1 foto." : `Faltan ${count(pending)} fotos.`}
            </p>
          )}
          <ProgressBar label="Fotos cargadas" value={done} max={images.total} />
          {tally && <p className="text-[13px] tabular-nums text-muted-foreground">{tally}</p>}
          <PhotoList
            title="Fotos con error"
            total={images.failed}
            entries={images.errors.map(({ row, message }) => ({ name: `Fila ${row}`, message }))}
            open
          />
          {!running && images.failed > 0 && (
            <Button variant="secondary" size="sm" onClick={retry} loading={retrying}>
              Reintentar fotos
            </Button>
          )}
        </div>
      )}
    </>
  );
}
