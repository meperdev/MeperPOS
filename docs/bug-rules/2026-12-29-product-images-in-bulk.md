---
date: 2026-12-29
layer: "01+02"
title: Only a validated public https address reaches the Cloudinary SDK
source: "odd/tasks/importer-images.md S6, S9"
pr:
paths:
  - backend/src/cloudinary/image-source.ts
  - backend/src/cloudinary/cloudinary.service.ts
  - backend/src/products/product-images.service.ts
tests:
  - backend/src/cloudinary/cloudinary.store-image.spec.ts
  - backend/src/cloudinary/cloudinary.store-image.http.spec.ts
  - backend/src/products/product-images.int.spec.ts
  - backend/src/imports/import-images.int.spec.ts
---

The Cloudinary SDK reads any text it does not recognise as an address as a path
of the server, so a spreadsheet cell holding a file path would upload that file.
The older `uploadImage` also answers a failed upload with a local file, and
`PUT /products/:id` erases an absent barcode, so neither may serve photos in
bulk.

`CloudinaryService.storeImage` is the only way an address is handed over: it
takes bytes or an address that `toPublicImageUrl` accepted (normalized `https`,
public host name, no credentials), and it throws instead of writing locally.
`ProductImagesService` writes only the photo of an active product of the
organization.

The first version gave each product one asset, overwritten on every upload: two
uploads at once left the product pointing at the first photo with the bytes of
the second. Each upload is now a new asset
(`products/<organization>/<product>/<random>`); `point` reads the replaced
address under a row lock, and only an asset directly in that product's own folder
of the configured cloud (`CloudinaryService.assetUnder`) is deleted, after the
commit. A commit of unknown outcome deletes neither photo.
