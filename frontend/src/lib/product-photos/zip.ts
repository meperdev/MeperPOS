import { Inflate } from "fflate";

/**
 * Reads a ZIP by its index, straight from the file: the archive is never held
 * in memory and only the entry asked for is decompressed.
 */

/** A message for the person, complete and in Spanish. */
export class PhotoError extends Error {}

export interface ZipEntry {
  /** With its folders, `/` separated. */
  path: string;
  method: number;
  compressedSize: number;
  /** What the index claims; never trusted while decompressing. */
  size: number;
  offset: number;
}

const DAMAGED_ZIP =
  "No se pudo abrir el ZIP: está dañado o no es un ZIP. Comprime las fotos de nuevo.";
const DAMAGED_ENTRY = "La foto está dañada dentro del ZIP.";
export const TOO_BIG = "Pesa más de 25 MB: redúcela y vuelve a elegirla.";
/** Stored and deflate: what every system's "compress to ZIP" writes. */
export const canOpen = (method: number) => method === 0 || method === 8;

// Deflate expands at most ~1032 times: small steps bound what one step yields.
const STEP = 16 * 1024;

/** Names without the UTF-8 flag that are not UTF-8: Windows in Spanish. */
const CP850 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0";

function decodeName(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return Array.from(bytes, (byte) =>
      byte < 128 ? String.fromCharCode(byte) : CP850[byte - 128],
    ).join("");
  }
}

async function read(file: Blob, start: number, end: number) {
  const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  const view = new DataView(bytes.buffer);
  return {
    bytes,
    u16: (at: number) => view.getUint16(at, true),
    u32: (at: number) => view.getUint32(at, true),
  };
}

export async function listZipEntries(file: Blob): Promise<ZipEntry[]> {
  // The end record is 22 bytes plus a comment of at most 65,535.
  const tail = await read(file, Math.max(0, file.size - 65557), file.size);
  let end = tail.bytes.length - 22;
  while (end >= 0 && tail.u32(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new PhotoError(DAMAGED_ZIP);
  const total = tail.u16(end + 10);
  const length = tail.u32(end + 12);
  const start = tail.u32(end + 16);
  if (start + length > file.size) throw new PhotoError(DAMAGED_ZIP);

  const index = await read(file, start, start + length);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let number = 0; number < total; number += 1) {
    if (at + 46 > index.bytes.length || index.u32(at) !== 0x02014b50) {
      throw new PhotoError(DAMAGED_ZIP);
    }
    if (index.u16(at + 8) & 1) {
      throw new PhotoError(
        "El ZIP tiene contraseña. Vuelve a comprimirlo sin contraseña.",
      );
    }
    const nameLength = index.u16(at + 28);
    // Some Windows tools separate folders with a backslash.
    const path = decodeName(index.bytes.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, "/");
    if (!path.endsWith("/")) {
      entries.push({
        path,
        method: index.u16(at + 10),
        compressedSize: index.u32(at + 20),
        size: index.u32(at + 24),
        offset: index.u32(at + 42),
      });
    }
    at += 46 + nameLength + index.u16(at + 30) + index.u16(at + 32);
  }
  return entries;
}

export async function readZipEntry(
  file: Blob,
  entry: ZipEntry,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>[]> {
  // Compressing never grows a photo this much.
  if (entry.compressedSize > maxBytes + 1024 * 1024) throw new PhotoError(TOO_BIG);
  const header = await read(file, entry.offset, entry.offset + 30);
  if (header.bytes.length < 30 || header.u32(0) !== 0x04034b50) {
    throw new PhotoError(DAMAGED_ENTRY);
  }
  const start = entry.offset + 30 + header.u16(26) + header.u16(28);
  const { bytes } = await read(file, start, start + entry.compressedSize);
  if (bytes.length !== entry.compressedSize) throw new PhotoError(DAMAGED_ENTRY);
  if (entry.method === 0) {
    if (bytes.length > maxBytes) throw new PhotoError(TOO_BIG);
    return [bytes];
  }

  const parts: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  const inflate = new Inflate((part) => {
    total += part.length;
    parts.push(part as Uint8Array<ArrayBuffer>);
  });
  let at = 0;
  do {
    try {
      inflate.push(bytes.subarray(at, at + STEP), at + STEP >= bytes.length);
    } catch {
      throw new PhotoError(DAMAGED_ENTRY);
    }
    if (total > maxBytes) throw new PhotoError(TOO_BIG);
    at += STEP;
  } while (at < bytes.length);
  return parts;
}
