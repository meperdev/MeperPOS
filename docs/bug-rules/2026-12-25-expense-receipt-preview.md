---
date: 2026-12-25
layer: "02"
title: Keep the expense draft receipt in sync with its preview
paths:
  - frontend/src/components/expenses/ExpenseFormModal.tsx
tests:
  - frontend/src/components/expenses/expense-form-modal.test.tsx
---

Removing the preview previously left the selected file queued for upload.
The create form now passes the draft file to ImageUpload and locks the picker
during submission. ImageUpload owns the preview URL and revokes it when the
file changes, is removed or the picker unmounts. The modal tests check those
transitions, submission without a removed file and immediate upload in edit mode.
