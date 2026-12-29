"use client";

import { useEffect, useId, useRef } from "react";
import { ChoiceGroup } from "@/components/imports/ImportExistingProducts";
import { Button } from "@/components/ui/Button";
import type { PhotoPlan } from "@/lib/product-photos/plan";
import type { RejectedFile } from "@/lib/product-photos/selection";
import { PhotoList } from "./PhotoList";

const count = (value: number) => value.toLocaleString("es-CO");

export const photoCount = (value: number) => `${count(value)} ${value === 1 ? "foto" : "fotos"}`;

const REPLACE_OPTIONS = [
  { value: "missing", label: "Solo las que faltan", help: "La foto que ya tienen se queda." },
  {
    value: "replace",
    label: "Reemplazar las que ya tienen",
    help: "La foto nueva sustituye a la anterior.",
  },
];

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

interface PhotoReviewProps {
  plan: PhotoPlan;
  rejected: RejectedFile[];
  replace: boolean;
  onReplaceChange: (replace: boolean) => void;
  onUpload: () => void;
  onChooseAnother: () => void;
}

export function PhotoReview({
  plan,
  rejected,
  replace,
  onReplaceChange,
  onUpload,
  onChooseAnother,
}: PhotoReviewProps) {
  const reasonId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const { uploads, withPhoto, unmatched, duplicates } = plan;
  const nothing = uploads.length === 0;

  return (
    <div className="space-y-3">
      <h4
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        Revisión de las fotos
      </h4>

      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Total testId="photos-to-upload" label="Fotos que se subirán" value={uploads.length} />
        <Total testId="photos-with-photo" label="Productos con foto" value={withPhoto.length} />
        <Total
          testId="photos-left-out"
          label="Archivos que no se suben"
          value={unmatched.length + duplicates.length + rejected.length}
        />
      </dl>

      {withPhoto.length > 0 && (
        <ChoiceGroup
          legend="Productos que ya tienen foto"
          value={replace ? "replace" : "missing"}
          options={REPLACE_OPTIONS}
          onChange={(value) => onReplaceChange(value === "replace")}
        />
      )}

      <div className="space-y-2">
        <PhotoList title="Sin producto" entries={unmatched} />
        <PhotoList title="Repetidas" entries={duplicates} />
        <PhotoList title="No se pueden subir" entries={rejected} />
        <PhotoList title="Ya tienen foto" entries={withPhoto.map((name) => ({ name }))} />
      </div>

      {nothing && (
        <p id={reasonId} className="text-sm text-danger-text">
          {withPhoto.length > 0
            ? "No hay fotos para subir: para cambiar las que ya hay, elige «Reemplazar las que ya tienen»."
            : "No hay fotos para subir: ningún archivo corresponde a un producto."}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          onClick={onUpload}
          disabled={nothing}
          aria-describedby={nothing ? reasonId : undefined}
        >
          Subir {photoCount(uploads.length)}
        </Button>
        <Button variant="secondary" onClick={onChooseAnother}>
          Elegir otras fotos
        </Button>
      </div>
    </div>
  );
}
