---
date: 2026-12-29
layer: "02"
title: An edit without a barcode keeps it, and an image that was not stored is an error
source: Importer phase 5, defects seen on the way (odd/tasks/importer-images.md, L3)
paths:
  - backend/src/products/products.service.ts
  - backend/src/cloudinary/cloudinary.service.ts
  - backend/src/products/products.controller.ts
tests:
  - backend/src/products/products.service.spec.ts
  - backend/src/cloudinary/cloudinary.upload-image.spec.ts
  - backend/src/common/guards/permission-matrix.spec.ts
---

`PUT /products/:id` normalized the barcode with `barcode?.trim() || null`, so a
request that did not mention it stored `null`. An absent barcode now keeps the
stored one; an empty one, which is what the form sends when the person clears
it, still erases it.

When Cloudinary failed, `uploadImage` wrote the file to the server's disk and
answered `/uploads/...`. Nothing serves that path to the browser, so a product
or an expense receipt looked saved and showed a broken image. A failure is now a
503 with a message, and only `CLOUDINARY_FALLBACK_LOCAL=true` writes locally.

`POST /products/:id/upload`, which no screen called, deleted from Cloudinary the
asset named by the product's stored address. That address is free text and the
`products` folder is shared, so it could delete another organization's photo.
The route is gone; `POST /products/images` replaces a photo safely.
