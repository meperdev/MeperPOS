"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";
import type { PhotoOutcome } from "@/hooks/useProductPhotos";
import type { PlannedPhoto } from "@/lib/product-photos/plan";
import { PhotoList } from "./PhotoList";
import { photoCount } from "./PhotoReview";

const count = (value: number) => value.toLocaleString("es-CO");

/** "10 guardadas, 2 con error": zeros are left out. */
export function tallyText({
  saved,
  skipped,
  failed,
  unsent = 0,
}: {
  saved: number;
  skipped: number;
  failed: number;
  unsent?: number;
}) {
  const parts = [
    [saved, saved === 1 ? "guardada" : "guardadas"],
    [skipped, skipped === 1 ? "ya tenía foto" : "ya tenían foto"],
    [failed, "con error"],
    [unsent, "sin enviar"],
  ] as const;
  return parts
    .filter(([value]) => value > 0)
    .map(([value, label]) => `${count(value)} ${label}`)
    .join(", ");
}

export function photoTally(total: number, outcomes: Record<number, PhotoOutcome>) {
  const all = Object.values(outcomes);
  const of = (...statuses: PhotoOutcome["status"][]) =>
    all.filter((outcome) => statuses.includes(outcome.status)).length;
  return tallyText({
    saved: of("saved"),
    skipped: of("skipped"),
    failed: of("failed", "unreadable"),
    unsent: total - all.length,
  });
}

export function ProgressBar({ label, value, max }: { label: string; value: number; max: number }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className="h-2 w-full overflow-hidden rounded-sm bg-muted/60"
    >
      <div
        className="h-full rounded-sm bg-foreground/80 transition-[width] duration-150 motion-reduce:transition-none"
        style={{ width: `${max > 0 ? Math.round((value / max) * 100) : 0}%` }}
      />
    </div>
  );
}

interface PhotoProgressProps {
  items: PlannedPhoto[];
  outcomes: Record<number, PhotoOutcome>;
  stopping: boolean;
  onStop: () => void;
}

export function PhotoProgress({ items, outcomes, stopping, onStop }: PhotoProgressProps) {
  const done = Object.keys(outcomes).length;
  const percent = Math.round((done / items.length) * 100);
  // Nothing is sent yet, so "sin enviar" would only repeat the bar.
  const tally = photoTally(done, outcomes);

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 flex justify-between gap-3 text-[13px] tabular-nums text-muted-foreground">
          <span>
            {count(done)} / {photoCount(items.length)}
          </span>
          <span className="font-semibold text-foreground">{percent}%</span>
        </div>
        <ProgressBar label="Fotos subidas" value={done} max={items.length} />
      </div>
      {tally && <p className="text-[13px] tabular-nums text-muted-foreground">{tally}</p>}
      <p className="text-[13px] text-muted-foreground">
        No salgas de esta pantalla mientras sube: la carga se detiene. Con muchas fotos
        puede tardar varios minutos.
      </p>
      <Button variant="secondary" onClick={onStop} disabled={stopping}>
        {stopping ? "Deteniendo…" : "Detener"}
      </Button>
    </div>
  );
}

interface PhotoResultProps {
  items: PlannedPhoto[];
  outcomes: Record<number, PhotoOutcome>;
  stopped: boolean;
  reason: string | null;
  retryable: number;
  onRetry: () => void;
  onChooseAnother: () => void;
}

export function PhotoResult({
  items,
  outcomes,
  stopped,
  reason,
  retryable,
  onRetry,
  onChooseAnother,
}: PhotoResultProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const failed = items.flatMap(({ photo }, index) => {
    const outcome = outcomes[index];
    return outcome?.status === "failed" || outcome?.status === "unreadable"
      ? [{ name: photo.name, message: outcome.message }]
      : [];
  });

  return (
    <div className="space-y-3">
      <h4
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {stopped ? "Carga detenida" : "Carga terminada"}
      </h4>
      <p className="text-sm tabular-nums text-foreground">
        {photoTally(items.length, outcomes)}
      </p>
      {reason && (
        <p role="alert" className="text-sm text-danger-text">
          {reason}
        </p>
      )}
      <PhotoList title="Con error" entries={failed} open />
      <div className="flex flex-wrap gap-2">
        {retryable > 0 && <Button onClick={onRetry}>Reintentar {photoCount(retryable)}</Button>}
        <Button variant="secondary" onClick={onChooseAnother}>
          Elegir otras fotos
        </Button>
      </div>
    </div>
  );
}
