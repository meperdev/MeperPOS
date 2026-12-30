import type {
  ImportExisting,
  ImportPreview,
  ImportProductChoice,
  ImportSite,
  ImportStockChoice,
} from "@/types";

export const KEEP_EXISTING: ImportProductChoice = { existing: "skip", stock: "keep" };

export const findExisting = (preview: ImportPreview) =>
  preview.sheets.find((sheet) => sheet.existing)?.existing ?? null;

export const defaultSite = (sites: ImportSite[]) =>
  sites.find((site) => site.isDefault) ?? sites[0];

/** The stock a row leaves where there are `current` units. */
export const stockAfter = (stock: ImportStockChoice, current: number, file: number) =>
  stock === "add" ? current + file : stock === "replace" ? file : current;

/** A new preview starts changing nothing, at the default site. */
export function initialChoice(preview: ImportPreview): ImportProductChoice {
  const sites = findExisting(preview)?.sites ?? [];
  return sites.length > 1
    ? { ...KEEP_EXISTING, locationId: defaultSite(sites).id }
    : KEEP_EXISTING;
}

/** The body of the confirm; none when what exists stays as it is. */
export function confirmBody({ existing, stock, locationId, images }: ImportProductChoice) {
  if (existing === "skip") return undefined;
  return {
    products: {
      existing,
      stock,
      ...(stock !== "keep" && locationId ? { locationId } : {}),
      ...(images === "replace" ? { images } : {}),
    },
  };
}

/**
 * How many products the choice would change. The preview counts them at the
 * default site: at another one only a ceiling is known.
 */
export function plannedUpdate(
  existing: ImportExisting | null,
  choice: ImportProductChoice,
): { count: number; upTo: boolean } {
  if (!existing || choice.existing === "skip") return { count: 0, upTo: false };
  const upTo =
    choice.stock !== "keep" &&
    existing.sites.length > 1 &&
    choice.locationId !== defaultSite(existing.sites).id;
  const count = upTo
    ? Math.min(
        existing.matched - existing.blockedCount.keep,
        existing.withChanges + existing.withStock,
      )
    : existing.willUpdate[choice.stock];
  return { count, upTo };
}

/** How many existing products the choice would give the photo of the file. */
export function plannedPhotos(
  existing: ImportExisting | null,
  { existing: choice, images }: ImportProductChoice,
): number {
  if (!existing || choice === "skip") return 0;
  const { total, alreadyHave } = existing.withImage;
  return images === "replace" ? total : total - alreadyHave;
}
