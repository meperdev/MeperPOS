import { useId } from "react";
import { AlertTriangle } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { ImportExistingChanges } from "./ImportExistingChanges";
import { RowErrors } from "./ImportPreviewSheetCard";
import { plannedUpdate } from "./existing";
import type {
  ImportExisting,
  ImportImageChoice,
  ImportProductChoice,
  ImportStockChoice,
} from "@/types";

const count = (value: number) => value.toLocaleString("es-CO");

interface Option<T> {
  value: T;
  label: string;
  help: string;
}

const EXISTING_OPTIONS: Option<ImportProductChoice["existing"]>[] = [
  { value: "skip", label: "Dejarlos como están", help: "No se cambia nada de ellos." },
  {
    value: "update",
    label: "Actualizarlos",
    help: "Cambia solo lo escrito en el archivo; una celda vacía no borra nada.",
  },
];

const STOCK_OPTIONS: Option<ImportStockChoice>[] = [
  { value: "keep", label: "No tocar el stock", help: "Solo cambian los datos del producto." },
  {
    value: "add",
    label: "Sumar lo del archivo",
    help: "Llegó mercancía: se suma a lo que hay.",
  },
  {
    value: "replace",
    label: "Reemplazar por lo del archivo",
    help: "Conteo físico: queda la cantidad del archivo.",
  },
];

export function ChoiceGroup<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
}) {
  const name = useId();

  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-[13px] font-medium text-muted-foreground">{legend}</legend>
      {options.map((option) => {
        const id = `${name}-${option.value}`;
        return (
          <label
            key={option.value}
            className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 px-3 py-2"
          >
            <input
              type="radio"
              name={name}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              aria-labelledby={`${id}-label`}
              aria-describedby={`${id}-help`}
            />
            <span className="min-w-0">
              <span id={`${id}-label`} className="block text-sm font-medium text-foreground">
                {option.label}
              </span>
              <span id={`${id}-help`} className="block text-[13px] text-muted-foreground">
                {option.help}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

const IMAGE_OPTIONS: Option<ImportImageChoice>[] = [
  { value: "missing", label: "Solo las que faltan", help: "La foto que ya tienen se queda." },
  {
    value: "replace",
    label: "Reemplazar las que ya tienen",
    help: "La foto del archivo sustituye a la anterior.",
  },
];

/** Which of the existing products get the photo of the file. */
function ExistingPhotos({ existing, choice, onChange }: ImportExistingProductsProps) {
  const { total, alreadyHave } = existing.withImage;
  if (total === 0) return null;
  const brings =
    total === 1
      ? "1 producto que ya existe trae foto en el archivo"
      : `${count(total)} productos que ya existen traen foto en el archivo`;
  const have =
    alreadyHave === 0
      ? ""
      : `; ${count(alreadyHave)} ya ${alreadyHave === 1 ? "tiene" : "tienen"} una`;

  return (
    <div className="space-y-1.5">
      <p className="text-sm tabular-nums text-foreground">
        {brings}
        {have}.
      </p>
      {choice.existing === "skip" ? (
        <p className="text-[13px] text-muted-foreground">
          Sus fotos solo se cargan si los actualizas.
        </p>
      ) : (
        alreadyHave > 0 && (
          <ChoiceGroup
            legend="Fotos de los productos que ya existen"
            value={choice.images ?? "missing"}
            options={IMAGE_OPTIONS}
            onChange={(images) => onChange({ ...choice, images })}
          />
        )
      )}
    </div>
  );
}

interface ImportExistingProductsProps {
  existing: ImportExisting;
  choice: ImportProductChoice;
  onChange: (choice: ImportProductChoice) => void;
}

/** What to do with the rows whose product already exists. */
export function ImportExistingProducts({ existing, choice, onChange }: ImportExistingProductsProps) {
  const failingId = useId();
  const update = plannedUpdate(existing, choice);
  const failing = existing.blocked.filter((entry) => entry.choices.includes(choice.stock));
  const failingCount = existing.blockedCount[choice.stock];

  return (
    <div className="space-y-3 rounded-lg bg-muted/30 p-3">
      <h6 className="text-sm font-semibold tabular-nums text-foreground">
        {existing.matched === 1
          ? "1 producto ya existe"
          : `${count(existing.matched)} productos ya existen`}
      </h6>
      <ChoiceGroup
        legend="Qué hacer con los productos que ya existen"
        value={choice.existing}
        options={EXISTING_OPTIONS}
        onChange={(value) => onChange({ ...choice, existing: value })}
      />

      <ExistingPhotos existing={existing} choice={choice} onChange={onChange} />

      {choice.existing === "update" && (
        <>
          {existing.withStock > 0 && (
            <ChoiceGroup
              legend="Qué hacer con el stock"
              value={choice.stock}
              options={STOCK_OPTIONS}
              onChange={(stock) => onChange({ ...choice, stock })}
            />
          )}
          {choice.stock !== "keep" && existing.sites.length > 1 && (
            <Select
              label="Sede del stock"
              value={choice.locationId ?? ""}
              onChange={(locationId) => onChange({ ...choice, locationId })}
              options={existing.sites.map((site) => ({ value: site.id, label: site.name }))}
            />
          )}
          {choice.stock === "add" && (
            <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              Si importas este mismo archivo otra vez, las cantidades se suman otra vez.
            </p>
          )}
          {update.upTo && (
            <p className="text-[13px] text-muted-foreground">
              Los conteos y las filas que fallarían se calcularon con la sede principal; en
              esta sede pueden variar.
            </p>
          )}
          {existing.newCategories.length > 0 && (
            <p className="break-words text-sm text-foreground">
              Categorías que se crean o reactivan al actualizar:{" "}
              {existing.newCategories.join(", ")}.
            </p>
          )}
          {failingCount > 0 && (
            <div role="group" aria-labelledby={failingId} className="space-y-1.5">
              <p id={failingId} className="text-[13px] font-semibold text-foreground">
                Filas que fallarían al actualizar ({count(failingCount)})
              </p>
              <RowErrors errors={failing} total={failingCount} />
            </div>
          )}
          <ImportExistingChanges existing={existing} choice={choice} update={update} />
        </>
      )}
    </div>
  );
}
