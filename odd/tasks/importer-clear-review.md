# Importer: errors with evidence and an update screen people understand
Branch: feat/importer-clear-review. Worktree MeperPOS-worktrees/importador-cortes.
Checks, one at a time through /tmp/importer-phase2/capped.sh: backend/ `npx jest --maxWorkers=2 --testPathPatterns='imports'`, `npx tsc --noEmit -p tsconfig.json`, `npx eslint --quiet src/imports`; frontend/ `npx vitest run --maxWorkers=2 src/components/imports "src/app/settings/(data)" src/hooks/useImport.test.ts src/contexts`, `npx tsc --noEmit`.

## Specs
From the user, looking at the real screens:
«no hay nada de info o evidencia de que habia y cual le queria poner y por eso fallo.» (an error that says «Precio inválido / Fila 63 / Precio de venta inválido» and opens an empty field)
«no se que mierda estoy viendo, el actaulizador de productos se ve innentendible.» (the before/after list and its choices)

S1. Every row error, in the preview and in the result, says: the row, WHICH record it is (name and SKU; name and document; email), the column as the person knows it, WHAT the cell said, why it cannot be used, and what to write. Example: `Fila 63 · Producto con precio dudoso (X-1)` / `Precio venta dice «25 mil»` / `No es un número claro. Escríbelo completo, por ejemplo 25000.` An empty cell says it is empty.
S2. A duplicate says what it clashes with: `El SKU «ACE-001» ya está en la fila 2 (Aceite 20W50 referencia 1).`; the same for barcode, document and email, in the file or already stored (then it names the stored product, customer or supplier).
S3. A password is never shown: its error says what is wrong without the value, and its field opens empty. In the users sheet only what reads as an email or a role is echoed, because a password may be typed in the wrong column; a name cannot be told from one. An email registered in another organization reveals nothing else about it.
S4. «Editar» opens the field with the value of the file, selected, next to the rest of the row as read (name, SKU, price...), so the person corrects knowing what it is.
S5. The update part reads top to bottom as a decision:
  - A plain sentence first: `Tu archivo trae 29 productos que ya tienes.` and, when updating, what changes counted by column: `Cambia el precio de venta de 27 y la categoría de 1. El stock no se toca.`
  - Question 1 `¿Qué hacemos con ellos?` (Dejarlos como están / Actualizarlos). Question 2, only when updating and the file brings quantities: `¿Y con las cantidades del archivo?` (No tocar el stock / Sumarlas / Reemplazar), each option with a real example from the file: `Aceite 20W50 referencia 1: hay 1, el archivo trae 5 → quedan 6`.
  - Then `Así van a quedar`: a real table, one row per product, one column per field that changes with the current choice (and Stock when it applies), each cell with today's value muted and the new one prominent, with column headers. First 8 rows, `Ver los 20` to expand, and how many more there are. Nothing about fields that do not change.
  - Rows that will not be updated, with the evidence of S1, and rows without changes counted in one line.
S6. The confirm action is reachable at the end of what was just read, not only at the top, and says what it does. Zero counters are not shown (`0 filas que se crearán` in a price list).
S7. A price list that matches nothing says so instead of «Falta la columna obligatoria: «Nombre»»: `Ningún producto de tu inventario tiene estos códigos. Para actualizar, revisa los códigos; para crearlos, agrega la columna «Nombre».` (naming the missing columns).
S8. No rule of what is imported changes; only what is told and shown. Contract additions are optional fields.

## Tasks
- [x] T1 S1-S4 S7 — backend: evidence of each error (Risk: item 2, values of the file in responses).
- [x] T2 S1-S6 — screen.
- [x] T3 — screenshots of the real screens, review, PR.

## Log
L1. 2026-12-29, user's words quoted above, with screenshots of 1-tienda-nueva.xlsx and 2-lista-de-precios.xlsx.
L2. Seen in the real screens (dark, the user's two files, 1280 and 360 px) and corrected: the sentence said 28 and the button 27; the failing row came before the decision; a missing column showed only its name; a rejected sheet showed zero counters; a corrected row kept its error label; a dead button was repeated.
L3. Native review of the backend part found that a retry could bring back a password typed in the role column; reproduced, corrected and approved (review-b8754797de96ac45).
