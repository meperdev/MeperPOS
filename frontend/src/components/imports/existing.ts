import type {
  ImportExisting,
  ImportPreview,
  ImportProductChoice,
  ImportSite,
} from "@/types";

export const KEEP_EXISTING: ImportProductChoice = { existing: "skip", stock: "keep" };

export const findExisting = (preview: ImportPreview) =>
  preview.sheets.find((sheet) => sheet.existing)?.existing ?? null;

export const defaultSite = (sites: ImportSite[]) =>
  sites.find((site) => site.isDefault) ?? sites[0];

/** A new preview starts changing nothing, at the default site. */
export function initialChoice(preview: ImportPreview): ImportProductChoice {
  const sites = findExisting(preview)?.sites ?? [];
  return sites.length > 1
    ? { ...KEEP_EXISTING, locationId: defaultSite(sites).id }
    : KEEP_EXISTING;
}

/** The body of the confirm; none when what exists stays as it is. */
export function confirmBody({ existing, stock, locationId }: ImportProductChoice) {
  if (existing === "skip") return undefined;
  return {
    products: {
      existing,
      stock,
      ...(stock !== "keep" && locationId ? { locationId } : {}),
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
