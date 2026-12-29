import { afterEach, describe, expect, it, vi } from "vitest";
import { reducePhoto } from "./reduce";

const close = vi.fn();

/** A browser that decodes to `width`×`height` and encodes `bytes` bytes. */
function browser(width: number, height: number, bytes: number, webp = true) {
  const decode = vi.fn().mockResolvedValue({ width, height, close });
  vi.stubGlobal("createImageBitmap", decode);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  const toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation(function (done, type) {
      // A browser that cannot encode WebP answers PNG.
      const made = type === "image/webp" && !webp ? "image/png" : type!;
      done(new Blob([new Uint8Array(bytes)], { type: made }));
    });
  return { decode, drawImage, toBlob };
}

const original = (type: string, bytes = 1000) => new Blob([new Uint8Array(bytes)], { type });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  close.mockClear();
});

describe("reducePhoto", () => {
  it("reduces a big photo to 1600 px keeping its orientation, and frees the bitmap", async () => {
    const { decode, drawImage, toBlob } = browser(4000, 3000, 200);
    const source = original("image/jpeg");

    const made = await reducePhoto(source, "IMG.JPG");

    expect(decode).toHaveBeenCalledWith(source, { imageOrientation: "from-image" });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.85);
    expect([made.name, made.blob.type, made.blob.size]).toEqual(["IMG.jpg", "image/jpeg", 200]);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each([
    ["logo.png", true, "logo.webp"],
    ["logo.webp", true, "logo.webp"],
    ["logo.png", false, "logo.png"],
  ])("keeps the transparency of %s (WebP: %s)", async (name, webp, sent) => {
    browser(4000, 4000, 200, webp);

    expect((await reducePhoto(original("image/png"), name)).name).toBe(sent);
  });

  it("sends a small original that reducing would not make smaller", async () => {
    browser(800, 600, 1000);
    const source = original("image/jpeg", 900);

    expect(await reducePhoto(source, "A.jpg")).toEqual({ blob: source, name: "A.jpg" });
  });

  it.each([
    ["is over 1600 px", 2000, "image/jpeg"],
    ["is a type the server refuses", 800, "image/bmp"],
  ])("never sends an original that %s", async (_, width, type) => {
    browser(width, 600, 1000);

    expect((await reducePhoto(original(type, 900), "A.bmp")).blob.size).toBe(1000);
  });

  it("refuses a photo that stays over 4 MB", async () => {
    browser(4000, 4000, 4 * 1024 * 1024 + 1, false);

    await expect(reducePhoto(original("image/png", 9e6), "A.png")).rejects.toThrow(
      "Incluso reducida pesa más de 4 MB: guárdala como JPG y súbela de nuevo.",
    );
  });

  it.each([
    [
      "IMG_1.HEIC",
      "Este navegador no puede leer fotos HEIC: conviértela a JPG (o súbela desde Safari).",
    ],
    [
      "rota.jpg",
      "No se pudo leer: está dañada o el navegador no abre su formato. Guárdala como JPG.",
    ],
  ])("says what to do with %s when the browser cannot read it", async (name, message) => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("no")));

    await expect(reducePhoto(original("image/heic"), name)).rejects.toThrow(message);
  });
});
