import { canOpen, listZipEntries, PhotoError, readZipEntry, TOO_BIG } from "./zip";

/** What the person picked, and which of it can be uploaded as a photo. */

export const MAX_PHOTOS = 5000;
export const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
const MAX_NAME = 255;

const IMAGE = /\.(jpe?g|jfif|png|gif|webp|avif|heic|heif|bmp|tiff?)$/i;

export interface PickedFile {
  file: File;
  /** With its folders when it came in one. */
  path: string;
}

export interface Photo {
  /** The file name, which names the product. */
  name: string;
  path: string;
  /** Reads the bytes, only when they are needed. */
  read: () => Promise<Blob>;
}

export interface RejectedFile {
  name: string;
  message: string;
}

export interface Selection {
  photos: Photo[];
  rejected: RejectedFile[];
}

interface Candidate extends Photo {
  size: number;
  openable: boolean;
}

const hidden = (path: string) =>
  path.split("/").some((part) => part.startsWith(".") || part === "__MACOSX");

// macOS writes accents decomposed; the catalogue has them composed.
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1).normalize("NFC");

function mimeType(name: string): string {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return `image/${/^(jpg|jfif)$/.test(extension) ? "jpeg" : extension}`;
}

async function zipCandidates(archive: File): Promise<Candidate[]> {
  if (archive.size > MAX_ARCHIVE_BYTES) {
    throw new PhotoError("El ZIP pesa más de 500 MB. Divídelo en varios.");
  }
  const entries = await listZipEntries(archive);
  return entries
    .filter((entry) => !hidden(entry.path))
    .map((entry) => {
      const name = fileName(entry.path);
      return {
        name,
        path: entry.path,
        size: entry.size,
        openable: canOpen(entry.method),
        read: async () =>
          new Blob(await readZipEntry(archive, entry, MAX_PHOTO_BYTES), {
            type: mimeType(name),
          }),
      };
    });
}

export async function readSelection(picked: PickedFile[]): Promise<Selection> {
  const visible = picked.filter(({ path }) => !hidden(path));
  const archive = visible.find(({ file }) => /\.zip$/i.test(file.name));
  if (archive && visible.length > 1) {
    throw new PhotoError("Elige un solo ZIP, o fotos sueltas, no las dos cosas.");
  }
  const candidates = archive
    ? await zipCandidates(archive.file)
    : visible.map(({ file, path }) => ({
        name: fileName(path),
        path,
        size: file.size,
        openable: true,
        read: async () => file as Blob,
      }));

  const images = candidates.filter((candidate) => IMAGE.test(candidate.name)).length;
  if (images > MAX_PHOTOS) {
    const count = (value: number) => value.toLocaleString("es-CO");
    throw new PhotoError(
      `Hay ${count(images)} fotos y el máximo es ${count(MAX_PHOTOS)}. Súbelas en varias tandas.`,
    );
  }

  const selection: Selection = { photos: [], rejected: [] };
  for (const { name, path, size, openable, read } of candidates) {
    const message = !IMAGE.test(name)
      ? "No es una imagen."
      : name.length > MAX_NAME
        ? "El nombre es demasiado largo (máximo 255 caracteres)."
        : size > MAX_PHOTO_BYTES
          ? TOO_BIG
          : !openable
            ? "Usa una compresión que no se puede abrir: vuelve a comprimir en ZIP normal."
            : null;
    if (message) selection.rejected.push({ name, message });
    else selection.photos.push({ name, path, read });
  }
  if (candidates.length === 0) {
    throw new PhotoError("No hay fotos en lo que elegiste.");
  }
  return selection;
}

export const filesFromInput = (files: FileList | null): PickedFile[] =>
  Array.from(files ?? [], (file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));

async function walk(entry: FileSystemEntry, prefix: string): Promise<PickedFile[]> {
  const path = `${prefix}${entry.name}`;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    return [{ file, path }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const found: PickedFile[] = [];
  // A folder is listed in batches until an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return found;
    for (const child of batch) found.push(...(await walk(child, `${path}/`)));
  }
}

/** Call inside the drop event: its items are gone after it. */
export function filesFromDrop(data: DataTransfer): Promise<PickedFile[]> {
  const entries = Array.from(data.items ?? [], (item) => item.webkitGetAsEntry?.()).filter(
    (entry): entry is FileSystemEntry => !!entry,
  );
  if (entries.length === 0) return Promise.resolve(filesFromInput(data.files));
  return Promise.all(entries.map((entry) => walk(entry, ""))).then((found) => found.flat());
}
