"use client";

import { useState } from "react";
import { Images } from "lucide-react";
import { SettingsCard } from "@/app/settings/_components/SettingsCard";
import { LoadingState } from "@/components/ui/LoadingState";
import { useSessionScope } from "@/contexts/ImportContext";
import { useProductPhotos } from "@/hooks/useProductPhotos";
import { PhotoPicker } from "./PhotoPicker";
import { photoCount, PhotoReview } from "./PhotoReview";
import { PhotoProgress, PhotoResult, photoTally } from "./PhotoUpload";

function ProductPhotos({ readScope }: { readScope: () => string | null }) {
  const upload = useProductPhotos(readScope);
  const [cameBack, setCameBack] = useState(false);
  const { phase, plan, items, outcomes } = upload;

  const chooseAnother = () => {
    setCameBack(true);
    upload.reset();
  };

  // Only the phase is announced, never each photo.
  const announcement = {
    choose: "",
    reading: "",
    review: plan
      ? `Revisión lista: ${photoCount(plan.uploads.length)} para subir.`
      : "",
    uploading: `Subiendo ${photoCount(items.length)}.`,
    result: `${upload.stopped ? "Carga detenida" : "Carga terminada"}: ${photoTally(items.length, outcomes)}.`,
  }[phase];

  return (
    <div className="space-y-3">
      <div role="status" className="empty:sr-only">
        {phase === "reading" ? (
          <LoadingState icon={<Images />} message="Revisando las fotos…" className="min-h-0 py-6" />
        ) : (
          announcement && <p className="sr-only">{announcement}</p>
        )}
      </div>

      {phase === "choose" && (
        <PhotoPicker
          onPick={(files) => void upload.choose(files)}
          error={upload.error}
          focusOnMount={cameBack}
        />
      )}
      {phase === "review" && plan && (
        <PhotoReview
          plan={plan}
          rejected={upload.rejected}
          replace={upload.replace}
          onReplaceChange={upload.setReplace}
          onUpload={upload.start}
          onChooseAnother={chooseAnother}
        />
      )}
      {phase === "uploading" && (
        <PhotoProgress
          items={items}
          outcomes={outcomes}
          stopping={upload.stopping}
          onStop={upload.stop}
        />
      )}
      {phase === "result" && (
        <PhotoResult
          items={items}
          outcomes={outcomes}
          stopped={upload.stopped}
          reason={upload.reason}
          retryable={upload.retryable}
          onRetry={upload.retry}
          onChooseAnother={chooseAnother}
        />
      )}
    </div>
  );
}

export function ProductPhotosCard() {
  const { scope, read } = useSessionScope();

  return (
    <SettingsCard
      title="Fotos de productos"
      description="Sube muchas fotos a la vez, nombradas por SKU o código de barras"
      icon={<Images className="h-4 w-4" />}
    >
      {/* Another person or organization starts over, and aborts what was running. */}
      <ProductPhotos key={scope ?? "signed-out"} readScope={read} />
    </SettingsCard>
  );
}
