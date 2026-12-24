---
date: 2026-12-23
layer: "02"
title: The page moved sideways behind every open dialog
source: "User report on the dashboard pilot (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/components/ui/Modal.tsx
tests:
  - frontend/src/components/ui/Modal.test.tsx
---

`Modal` locks the page with `overflow: hidden`, which removes a classic
scrollbar and widens the page by its width (15px), so everything behind the
dialog moved when it opened and again when it closed.

The first open dialog now holds that width as body padding and the last one
gives it back. The regression tests cover stacked dialogs and a page without a
scrollbar.
