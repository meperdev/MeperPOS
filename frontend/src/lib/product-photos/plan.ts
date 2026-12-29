import type { ImageMatch } from "@/types";
import type { Photo, RejectedFile } from "./selection";

/** What will be uploaded, and why the rest will not. */

export const MATCH_BATCH = 200;
export const GROUP_FILES = 10;
export const GROUP_BYTES = 4 * 1024 * 1024;
export const MAX_SIDE = 1600;

export interface PlannedPhoto {
  photo: Photo;
  productId: string;
}

export interface PhotoPlan {
  uploads: PlannedPhoto[];
  /** Names of the matched products that already have a photo. */
  withPhoto: string[];
  unmatched: RejectedFile[];
  duplicates: RejectedFile[];
}

const natural = new Intl.Collator("es", { numeric: true });
/** Formats a browser may not read: another photo of the product goes first. */
const HEIC = /\.hei[cf]$/i;

/** `matches[i]` answers for `photos[i]`. */
export function planPhotos(
  photos: Photo[],
  matches: ImageMatch[],
  replace: boolean,
): PhotoPlan {
  const plan: PhotoPlan = { uploads: [], withPhoto: [], unmatched: [], duplicates: [] };
  const used = new Map<string, Photo>();
  const ordered = photos
    .map((photo, index) => ({ photo, match: matches[index] }))
    .sort(
      (a, b) =>
        Number(HEIC.test(a.photo.name)) - Number(HEIC.test(b.photo.name)) ||
        natural.compare(a.photo.name, b.photo.name) ||
        natural.compare(a.photo.path, b.photo.path),
    );

  for (const { photo, match } of ordered) {
    if (!("product" in match)) {
      plan.unmatched.push({ name: photo.name, message: match.message });
      continue;
    }
    const { id, name, hasImage } = match.product;
    const first = used.get(id);
    if (first) {
      plan.duplicates.push({
        // Two folders may hold the same name: say which file is left out.
        name: photo.path,
        message: `«${name}» tiene otra foto: se usa «${first.path}».`,
      });
      continue;
    }
    used.set(id, photo);
    if (hasImage) plan.withPhoto.push(name);
    if (replace || !hasImage) plan.uploads.push({ photo, productId: id });
  }
  return plan;
}

/** At most `MAX_SIDE` on the longest side, never enlarged. */
export function reducedSize(width: number, height: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: scale < 1,
  };
}
