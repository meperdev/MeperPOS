"use client";

import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { AlertCircle, FileArchive, FolderOpen, Images } from "lucide-react";
import { buttonClassName } from "@/components/ui/Button";
import {
  filesFromDrop,
  filesFromInput,
  type PickedFile,
} from "@/lib/product-photos/selection";
import { cn } from "@/lib/utils";

const SOURCES = [
  { label: "Elegir ZIP", icon: FileArchive, input: { accept: ".zip" } },
  {
    label: "Elegir fotos",
    icon: Images,
    input: { accept: "image/*,.heic,.heif", multiple: true },
  },
  { label: "Elegir carpeta", icon: FolderOpen, input: { webkitdirectory: "" } },
];

interface PhotoPickerProps {
  onPick: (files: PickedFile[] | Promise<PickedFile[]>) => void;
  error: string | null;
  /** The person came back to choose again: the focus goes there. */
  focusOnMount: boolean;
}

export function PhotoPicker({ onPick, error, focusOnMount }: PhotoPickerProps) {
  const [dragActive, setDragActive] = useState(false);
  const zipRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusOnMount) zipRef.current?.focus();
  }, [focusOnMount]);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = filesFromInput(event.target.files);
    // Choosing the same file again must count.
    event.target.value = "";
    if (files.length > 0) onPick(files);
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragActive(false);
    onPick(filesFromDrop(event.dataTransfer));
  };

  return (
    <div className="space-y-3">
      <div
        data-testid="photos-dropzone"
        onDragOver={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        className={cn(
          "space-y-3 rounded-xl border border-dashed px-4 py-6 text-center transition-colors",
          dragActive ? "border-border bg-muted/40" : "border-border/70 bg-muted/20",
        )}
      >
        <p className="text-sm font-semibold text-foreground">
          Arrastra aquí un ZIP, varias fotos o una carpeta
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {SOURCES.map(({ label, icon: Icon, input }, index) => (
            <label
              key={label}
              className={buttonClassName({
                variant: "secondary",
                className:
                  "min-h-11 cursor-pointer focus-within:ring-2 focus-within:ring-primary/40 sm:min-h-9",
              })}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {label}
              <input
                ref={index === 0 ? zipRef : undefined}
                type="file"
                className="sr-only"
                onChange={handleChange}
                {...input}
              />
            </label>
          ))}
        </div>
        <p className="text-[13px] text-muted-foreground">
          Nombra cada foto con el SKU o el código de barras de su producto, por ejemplo
          ACE-001.jpg. El ZIP se abre en tu navegador: máximo 500 MB y 5.000 fotos.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger-text"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </div>
      )}
    </div>
  );
}
