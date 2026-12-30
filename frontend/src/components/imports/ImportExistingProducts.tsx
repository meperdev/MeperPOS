import { useId } from "react";
import { AlertTriangle } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { cn } from "@/lib/utils";
import { ImportExistingChanges } from "./ImportExistingChanges";
import { RowErrors } from "./ImportPreviewSheetCard";
import { defaultSite, plannedUpdate, stockAfter } from "./existing";
import { fieldLabel } from "./labels";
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
  /** The option applied to a real row of the file. */
  example?: string;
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
  { value: "add", label: "Sumarlas", help: "Llegó mercancía: se suma a lo que hay." },
  { value: "replace", label: "Reemplazar", help: "Conteo físico: queda la cantidad del archivo." },
];

const STOCK_SENTENCES: Record<ImportStockChoice, string> = {
  keep: "El stock no se toca.",
  add: "Las cantidades del archivo se suman al stock.",
  replace: "El stock queda en las cantidades del archivo.",
};

const CHANGE_PHRASES: Record<string, string> = {
  name: "el nombre",
  description: "la descripción",
  barcode: "el código de barras",
  category: "la categoría",
  salePrice: "el precio de venta",
  costPrice: "el precio de costo",
  minStock: "el stock mínimo",
  taxRate: "el impuesto",
  taxCode: "el código de impuesto",
};

/** What updating changes, counted by column, the most frequent first. */
/** Empty while a backend from before this screen answers. */
function changesSentence(changesByField: Record<string, number> | undefined): string {
  if (!changesByField) return "";
  const parts = Object.entries(changesByField)
    .sort(([, a], [, b]) => b - a)
    .map(
      ([field, rows]) =>
        `${CHANGE_PHRASES[field] ?? fieldLabel(field).toLowerCase()} de ${count(rows)}`,
    );
  if (parts.length === 0) return "No cambia ningún dato de ellos.";
  const last = parts.pop();
  return `Cambia ${parts.length ? `${parts.join(", ")} y ${last}` : last}.`;
}

/** Each stock choice, said with one row of the file at the chosen site. */
function stockOptions(existing: ImportExisting, siteId: string): Option<ImportStockChoice>[] {
  const rows = existing.changes.filter((change) => change.stock);
  // A row where the three choices end differently, when there is one.
  const row =
    rows.find(
      ({ stock, choices }) =>
        choices[siteId]?.includes("replace") &&
        stock!.file > 0 &&
        stock!.file !== (stock!.current[siteId] ?? 0),
    ) ?? rows[0];
  if (!row?.stock) return STOCK_OPTIONS;

  const { file } = row.stock;
  const current = row.stock.current[siteId] ?? 0;
  return STOCK_OPTIONS.map((option) => {
    const next = stockAfter(option.value, current, file);
    return {
      ...option,
      example: `${row.name}: hay ${count(current)}, el archivo trae ${count(file)} → ${next === 1 ? "queda" : "quedan"} ${count(next)}`,
    };
  });
}

export function ChoiceGroup<T extends string>({
  legend,
  value,
  options,
  onChange,
  cards = false,
}: {
  legend: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  /** The options side by side where they fit, the chosen one marked. */
  cards?: boolean;
}) {
  const name = useId();

  return (
    <fieldset>
      <legend
        className={cn(
          "mb-1.5 text-[13px] font-medium text-muted-foreground",
          cards && "text-sm font-semibold text-foreground",
        )}
      >
        {legend}
      </legend>
      <div className={cn("grid gap-1.5", cards && "sm:auto-cols-fr sm:grid-flow-col sm:gap-2")}>
        {options.map((option) => {
          const id = `${name}-${option.value}`;
          return (
            <label
              key={option.value}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 px-3 py-2",
                cards && "bg-card has-[:checked]:border-primary has-[:checked]:bg-primary/5",
              )}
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
                  {option.example && (
                    <>
                      {" "}
                      <span className="mt-1 block break-words tabular-nums text-foreground">
                        {option.example}
                      </span>
                    </>
                  )}
                </span>
              </span>
            </label>
          );
        })}
      </div>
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
            cards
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

/** The rows whose product already exists, read top to bottom as a decision. */
export function ImportExistingProducts({ existing, choice, onChange }: ImportExistingProductsProps) {
  const failingId = useId();
  const update = plannedUpdate(existing, choice);
  const updating = choice.existing === "update";
  const failing = existing.blocked.filter((entry) => entry.choices.includes(choice.stock));
  const failingCount = existing.blockedCount[choice.stock];
  // Elsewhere than at the default site only a ceiling of the changes is known.
  const unchanged = update.upTo ? 0 : existing.matched - update.count - failingCount;
  const siteId = choice.locationId ?? defaultSite(existing.sites)?.id;

  return (
    <div className="space-y-4 rounded-lg bg-muted/30 p-3">
      <div className="space-y-1">
        <h6 className="text-sm font-semibold tabular-nums text-foreground">
          {existing.matched === 1
            ? "Tu archivo trae 1 producto que ya tienes."
            : `Tu archivo trae ${count(existing.matched)} productos que ya tienes.`}
        </h6>
        {updating && (
          <p className="text-sm tabular-nums text-foreground">
            {`${changesSentence(existing.changesByField?.[choice.stock])} ${STOCK_SENTENCES[choice.stock]}`}
          </p>
        )}
      </div>
      <ChoiceGroup
        cards
        legend="¿Qué hacemos con ellos?"
        value={choice.existing}
        options={EXISTING_OPTIONS}
        onChange={(value) => onChange({ ...choice, existing: value })}
      />

      <ExistingPhotos existing={existing} choice={choice} onChange={onChange} />

      {updating && (
        <>
          {existing.withStock > 0 && (
            <ChoiceGroup
              cards
              legend="¿Y con las cantidades del archivo?"
              value={choice.stock}
              options={stockOptions(existing, siteId)}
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
          <ImportExistingChanges existing={existing} choice={choice} update={update} />
          {failingCount > 0 && (
            <div role="group" aria-labelledby={failingId} className="space-y-1.5">
              <p id={failingId} className="text-[13px] font-semibold text-foreground">
                Filas que no se actualizarán ({count(failingCount)})
              </p>
              <RowErrors errors={failing} total={failingCount} />
            </div>
          )}
          {unchanged > 0 && (
            <p className="text-[13px] tabular-nums text-muted-foreground">
              {unchanged === 1
                ? "1 producto no tiene cambios."
                : `${count(unchanged)} productos no tienen cambios.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
