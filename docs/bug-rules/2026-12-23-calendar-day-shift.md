---
date: 2026-12-23
layer: "02"
title: Calendar days read one day earlier in Bogotá
source: "UI review of employees, loans and tasks (odd/tasks/ui-mejoras.md)"
pr:
paths:
  - frontend/src/app/employees/page.tsx
  - frontend/src/app/employees/ShiftDialog.tsx
  - frontend/src/app/loans/page.tsx
  - frontend/src/app/tasks/task-due.ts
tests:
  - frontend/src/app/employees/page.test.tsx
  - frontend/src/app/loans/page.behavior.test.tsx
  - frontend/src/app/tasks/task-due.test.ts
---

A `@db.Date` column arrives as midnight UTC, which is still the previous day in
Bogotá. Employee start dates, shifts, the due date in the loan detail and task
due dates went through the local formatters, so 2024-12-23 read
"22 de diciembre de 2024".

They now use `formatCalendarDay` or `formatCalendarDayShort`. A task due date
with a real time keeps its local day. The employee tests run in Bogotá time,
because in UTC the mistake cannot be seen.
