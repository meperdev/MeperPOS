// @vitest-environment node
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { MAX_ARCHIVE_BYTES, MAX_PHOTO_BYTES, readSelection } from "./selection";

const loose = (name: string, content: BlobPart = "x", path = name) => ({
  file: new File([content], name),
  path,
});

const zipped = (entries: Parameters<typeof zipSync>[0], name = "fotos.zip") =>
  loose(name, zipSync(entries) as Uint8Array<ArrayBuffer>);

const text = async (blob: Blob) => new TextDecoder().decode(await blob.arrayBuffer());

/** Rewrites one 16 or 32 bit field of every header with this signature. */
function patch(
  zip: Uint8Array,
  signature: number,
  offset: number,
  value: number,
  size: 2 | 4,
) {
  const view = new DataView(zip.buffer);
  for (let at = 0; at + 4 <= zip.length; at += 1) {
    if (view.getUint32(at, true) !== signature) continue;
    if (size === 2) view.setUint16(at + offset, value, true);
    else view.setUint32(at + offset, value, true);
  }
  return zip as Uint8Array<ArrayBuffer>;
}

const CENTRAL = 0x02014b50;

describe("readSelection", () => {
  it("names each photo by its file, whatever its folder, and reads it only when asked", async () => {
    const { photos, rejected } = await readSelection([
      zipped({
        "catálogo/aceites/ACE-001.jpg": strToU8("one"),
        // Decomposed, as macOS writes it.
        ["catálogo/Piñón.PNG".normalize("NFD")]: [strToU8("two"), { level: 0 }],
        "catálogo/": new Uint8Array(),
      }),
    ]);

    expect(photos.map((photo) => photo.name)).toEqual(["ACE-001.jpg", "Piñón.PNG"]);
    expect(await text(await photos[0].read())).toBe("one");
    expect(await text(await photos[1].read())).toBe("two");
    expect((await photos[1].read()).type).toBe("image/png");
    expect(rejected).toEqual([]);
  });

  it("reads a ZIP that separates folders with a backslash", async () => {
    const { photos, rejected } = await readSelection([
      zipped({
        "catálogo\\": new Uint8Array(),
        "catálogo\\aceites\\ACE-001.jpg": strToU8("one"),
        "__MACOSX\\catálogo\\._ACE-001.jpg": strToU8("x"),
        "catálogo\\.oculta\\B.jpg": strToU8("x"),
      }),
    ]);

    expect(photos.map((photo) => [photo.name, photo.path])).toEqual([
      ["ACE-001.jpg", "catálogo/aceites/ACE-001.jpg"],
    ]);
    expect(await text(await photos[0].read())).toBe("one");
    expect(rejected).toEqual([]);
  });

  it("reads a name written without the UTF-8 mark as Windows does", async () => {
    // fflate marks non-ASCII names: write ASCII, then put CP850 bytes in place.
    const zip = zipSync({ "Pi_on.jpg": strToU8("x") });
    for (let at = 0; at + 9 <= zip.length; at += 1) {
      if (new TextDecoder().decode(zip.subarray(at, at + 9)) === "Pi_on.jpg") zip[at + 2] = 0xa4;
    }

    const { photos } = await readSelection([loose("a.zip", zip as Uint8Array<ArrayBuffer>)]);

    expect(photos.map((photo) => photo.name)).toEqual(["Piñon.jpg"]);
  });

  it("leaves out macOS and hidden files silently and names what is not an image", async () => {
    const { photos, rejected } = await readSelection([
      zipped({
        "fotos/A.jpg": strToU8("x"),
        "__MACOSX/fotos/._A.jpg": strToU8("x"),
        "fotos/.DS_Store": strToU8("x"),
        ".oculta/B.jpg": strToU8("x"),
        "fotos/lista.xlsx": strToU8("x"),
      }),
    ]);

    expect(photos.map((photo) => photo.name)).toEqual(["A.jpg"]);
    expect(rejected).toEqual([{ name: "lista.xlsx", message: "No es una imagen." }]);
  });

  it("takes loose photos and the files of a folder by the same rules", async () => {
    const { photos, rejected } = await readSelection([
      loose("A.webp", "x", "catalogo/A.webp"),
      loose("._A.webp", "x", "catalogo/._A.webp"),
      loose("nota.txt", "x", "catalogo/nota.txt"),
      loose(`${"a".repeat(252)}.jpg`),
    ]);

    expect(photos.map((photo) => [photo.name, photo.path])).toEqual([["A.webp", "catalogo/A.webp"]]);
    expect(rejected.map((file) => file.message)).toEqual([
      "No es una imagen.",
      "El nombre es demasiado largo (máximo 255 caracteres).",
    ]);
  });

  it("asks for one ZIP or loose photos, not both", async () => {
    await expect(
      readSelection([zipped({ "A.jpg": strToU8("x") }), loose("B.jpg")]),
    ).rejects.toThrow("Elige un solo ZIP, o fotos sueltas, no las dos cosas.");
  });

  it("stops at more than 5,000 photos and accepts exactly 5,000", async () => {
    const files = Array.from({ length: 5001 }, (_, index) => loose(`P-${index}.jpg`));

    await expect(readSelection(files)).rejects.toThrow(
      "Hay 5.001 fotos y el máximo es 5.000. Súbelas en varias tandas.",
    );
    expect((await readSelection(files.slice(1))).photos).toHaveLength(5000);
  });

  it("refuses a ZIP over 500 MB before reading it", async () => {
    const file = new File(["x"], "enorme.zip");
    Object.defineProperty(file, "size", { value: MAX_ARCHIVE_BYTES + 1 });

    await expect(readSelection([{ file, path: file.name }])).rejects.toThrow(
      "El ZIP pesa más de 500 MB. Divídelo en varios.",
    );
  });

  it("names a photo over 25 MB and goes on with the others", async () => {
    const big = new File(["x"], "grande.jpg");
    Object.defineProperty(big, "size", { value: MAX_PHOTO_BYTES + 1 });
    const claimed = patch(
      zipSync({ "dice-ser-grande.jpg": strToU8("x") }),
      CENTRAL,
      24,
      MAX_PHOTO_BYTES + 1,
      4,
    );

    for (const files of [
      [{ file: big, path: big.name }, loose("B.jpg")],
      [loose("a.zip", claimed)],
    ]) {
      const { rejected } = await readSelection(files);
      expect(rejected[0].message).toBe("Pesa más de 25 MB: redúcela y vuelve a elegirla.");
    }
  });

  it("stops decompressing at 25 MB whatever the header claims", async () => {
    const zip = patch(
      zipSync({ "bomba.jpg": new Uint8Array(MAX_PHOTO_BYTES + 1) }),
      CENTRAL,
      24,
      10,
      4,
    );

    const { photos } = await readSelection([loose("a.zip", zip)]);

    await expect(photos[0].read()).rejects.toThrow(
      "Pesa más de 25 MB: redúcela y vuelve a elegirla.",
    );
  });

  it("says that a ZIP with a password cannot be opened", async () => {
    const zip = patch(zipSync({ "A.jpg": strToU8("x") }), CENTRAL, 8, 1, 2);

    await expect(readSelection([loose("a.zip", zip)])).rejects.toThrow(
      "El ZIP tiene contraseña. Vuelve a comprimirlo sin contraseña.",
    );
  });

  it.each([
    ["is not a ZIP", strToU8("esto no es un zip, aunque lo diga su nombre")],
    ["is cut short", zipSync({ "A.jpg": strToU8("x".repeat(500)) }).slice(0, 60)],
    ["has a broken index", patch(zipSync({ "A.jpg": strToU8("x") }), CENTRAL, 0, 0, 2)],
  ])("says that a file that %s is damaged", async (_, bytes) => {
    await expect(
      readSelection([loose("a.zip", bytes as Uint8Array<ArrayBuffer>)]),
    ).rejects.toThrow("No se pudo abrir el ZIP: está dañado o no es un ZIP.");
  });

  it("fails only the photo whose data is damaged", async () => {
    const zip = zipSync({ "A.jpg": strToU8("x".repeat(500)), "B.jpg": strToU8("ok") });
    // Right after the first local header: its compressed data.
    zip.set([0xff, 0xff, 0xff], 30 + "A.jpg".length);

    const { photos } = await readSelection([loose("a.zip", zip as Uint8Array<ArrayBuffer>)]);

    await expect(photos[0].read()).rejects.toThrow("La foto está dañada dentro del ZIP.");
    expect(await text(await photos[1].read())).toBe("ok");
  });

  it("names a photo compressed in a way that cannot be opened", async () => {
    const zip = patch(zipSync({ "A.jpg": strToU8("x") }), CENTRAL, 10, 12, 2);

    const { photos, rejected } = await readSelection([loose("a.zip", zip)]);

    expect(photos).toEqual([]);
    expect(rejected).toEqual([
      {
        name: "A.jpg",
        message: "Usa una compresión que no se puede abrir: vuelve a comprimir en ZIP normal.",
      },
    ]);
  });
});
