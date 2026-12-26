---
date: 2026-12-23
layer: "02"
title: Four scroll locks overrode each other
source: "Verification of the Modal padding fix (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/lib/scroll-lock.ts
tests:
  - frontend/src/lib/scroll-lock.test.ts
  - frontend/src/components/ui/BottomSheet.test.tsx
  - frontend/src/hooks/useReceipt.test.ts
---

`Modal`, `BottomSheet`, the mobile drawer and the receipt sheet each wrote
`body.style.overflow` on their own. The page still moved behind a receipt, a
sheet closed after a dialog could leave the page locked, and a closed drawer
wrote `unset` over somebody else's lock.

`lockScroll()` is now the only writer: it counts holders, holds the scrollbar
width from before the first one, and gives the page back with the last release.
