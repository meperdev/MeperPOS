import { GROUP_BYTES, reducedSize } from "./plan";
import { PhotoError } from "./zip";

const QUALITY = 0.85;
const ACCEPTED = /^image\/(jpeg|png|webp|gif)$/;
/** Formats that may be transparent: a JPEG would paint it black. */
const TRANSPARENT = /\.(png|webp|gif|avif)$/i;

function unreadable(name: string) {
  return new PhotoError(
    /\.(heic|heif)$/i.test(name)
      ? "Este navegador no puede leer fotos HEIC: conviértela a JPG (o súbela desde Safari)."
      : "No se pudo leer: está dañada o el navegador no abre su formato. Guárdala como JPG.",
  );
}

/** The bytes to send for a photo: at most 1600 px, upright. */
export async function reducePhoto(
  original: Blob,
  name: string,
): Promise<{ blob: Blob; name: string }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  } catch {
    throw unreadable(name);
  }
  const canvas = document.createElement("canvas");
  try {
    const { width, height, resized } = reducedSize(bitmap.width, bitmap.height);
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, width, height);
    const reduced = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, TRANSPARENT.test(name) ? "image/webp" : "image/jpeg", QUALITY),
    );
    const asItIs = !resized && ACCEPTED.test(original.type) && original.size <= GROUP_BYTES;
    if (asItIs && (!reduced || reduced.size >= original.size)) {
      return { blob: original, name };
    }
    if (!reduced) throw unreadable(name);
    if (reduced.size > GROUP_BYTES) {
      throw new PhotoError(
        "Incluso reducida pesa más de 4 MB: guárdala como JPG y súbela de nuevo.",
      );
    }
    const extension = reduced.type === "image/jpeg" ? "jpg" : reduced.type.slice("image/".length);
    return { blob: reduced, name: name.replace(/\.[^.]*$/, `.${extension}`) };
  } finally {
    // Both hold pixels until told otherwise.
    bitmap.close();
    canvas.width = 0;
  }
}
