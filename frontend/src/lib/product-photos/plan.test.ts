import { describe, expect, it } from "vitest";
import { planPhotos, reducedSize } from "./plan";
import type { ImageMatch } from "@/types";

const photo = (name: string, path = name) => ({
  name,
  path,
  read: async () => new Blob(),
});

const found = (name: string, id: string, hasImage = false): ImageMatch => ({
  name,
  product: { id, name: `Producto ${id}`, sku: id, hasImage },
});

describe("planPhotos", () => {
  const photos = [
    photo("A-10.jpg"),
    photo("A-2.jpg"),
    photo("B.jpg"),
    photo("nada.jpg"),
    photo("A-2.jpg", "otra/A-2.jpg"),
  ];
  const matches: ImageMatch[] = [
    found("A-10.jpg", "p1"),
    found("A-2.jpg", "p1"),
    found("B.jpg", "p2", true),
    { name: "nada.jpg", reason: "NOT_FOUND", message: "No hay un producto con «nada»." },
    found("A-2.jpg", "p1"),
  ];

  it("keeps one photo per product, the first by name in natural order", () => {
    const plan = planPhotos(photos, matches, false);

    expect(plan.uploads.map((item) => [item.photo.path, item.productId])).toEqual([
      ["A-2.jpg", "p1"],
    ]);
    expect(plan.duplicates).toEqual([
      { name: "otra/A-2.jpg", message: "«Producto p1» tiene otra foto: se usa «A-2.jpg»." },
      { name: "A-10.jpg", message: "«Producto p1» tiene otra foto: se usa «A-2.jpg»." },
    ]);
    expect(plan.unmatched).toEqual([
      { name: "nada.jpg", message: "No hay un producto con «nada»." },
    ]);
    expect(plan.withPhoto).toEqual(["Producto p2"]);
  });

  it("uses the other photo of a product before a HEIC or HEIF one", () => {
    const names = ["A.heic", "A.jpg", "B.HEIF", "B_.png", "C.heic"];
    const ids = ["p1", "p1", "p2", "p2", "p3"];

    const plan = planPhotos(
      names.map((name) => photo(name)),
      names.map((name, index) => found(name, ids[index])),
      false,
    );

    expect(plan.uploads.map((item) => [item.photo.name, item.productId])).toEqual([
      ["A.jpg", "p1"],
      ["B_.png", "p2"],
      // Alone, it is still sent: the browser may be able to read it.
      ["C.heic", "p3"],
    ]);
    expect(plan.duplicates).toEqual([
      { name: "A.heic", message: "«Producto p1» tiene otra foto: se usa «A.jpg»." },
      { name: "B.HEIF", message: "«Producto p2» tiene otra foto: se usa «B_.png»." },
    ]);
  });

  it("takes the products that have a photo only when replacing", () => {
    const plan = planPhotos(photos, matches, true);

    expect(plan.uploads.map((item) => item.productId)).toEqual(["p1", "p2"]);
    expect(plan.withPhoto).toEqual(["Producto p2"]);
  });
});

describe("reducedSize", () => {
  it.each([
    [4000, 3000, 1600, 1200, true],
    [3000, 4000, 1200, 1600, true],
    [1600, 900, 1600, 900, false],
    [800, 600, 800, 600, false],
    [20000, 3, 1600, 1, true],
  ])("fits %i×%i in %i×%i", (width, height, w, h, resized) => {
    expect(reducedSize(width, height)).toEqual({ width: w, height: h, resized });
  });
});
