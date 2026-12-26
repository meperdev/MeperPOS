---
date: 2026-12-23
layer: "02"
title: A failed suppliers request read as an empty list
source: "UI review of the list pages (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/app/suppliers/page.tsx
tests:
  - frontend/src/app/suppliers/page.list.test.tsx
---

`/suppliers` had no error branch, so a failed request said "No hay proveedores
registrados". It now shows `ErrorState` with retry, and an empty answer under a
search or filter says so instead of claiming that nothing is registered.
