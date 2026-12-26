---
date: 2026-12-26
layer: "02"
title: Await the product import lookup before handling a missing job
paths:
  - backend/src/imports/imports.controller.ts
tests:
  - backend/src/imports/imports.controller.spec.ts
---

A product row can belong to a product-only job or a multi-sheet job. Returning
the first service's promise directly let its asynchronous `NotFoundException`
escape the controller's `catch`. Await the result inside the `try`. On a 404,
check the job using the same user: an already corrected row also returns 404.
Only a missing job goes to the multi-sheet service with the caller's role.
Other errors must propagate without attempting a second write.
