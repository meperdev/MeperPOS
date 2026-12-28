# Feature: pos-scanner-capture

Make the POS catch a barcode reader wherever the focus is, without losing or misplacing a scan.
Branch `fix/pos-scanner-capture` from `origin/master` 39cf2b5d. One PR for all the reader work, opened only when the user asks (S12).
Checks, in `frontend/`: `npx vitest run <files>`, `npm run lint:ci`, `npx tsc --noEmit`. E2E: `npm run smoke` in `e2e/` (isolated database).

## Specs

The reader is a USB/Bluetooth keyboard: it types the code in a fast burst and ends with Enter.

- S1 (reproduced): "Toca el producto A o el "+", y después escanea B: Suma otro A y B no entra". Expected: B is added once and A does not change.
- S2 (reproduced): "Toca la cantidad de una línea y escanea: La cantidad salta a todo el stock (48 unidades en mi prueba)". Expected: the line keeps its quantity and the scanned product is added.
- S3 (reproduced): "Escanea con el cobro en efectivo abierto: El código queda como efectivo recibido ($7.701.234.567.890) y "Confirmar pago" sigue habilitado". Expected: the amount keeps what it had, nothing is confirmed, nothing is added, and a warning toast says the scan was not added.
- S4 (reproduced): "Escanea al siguiente cliente con "Venta registrada" abierto: Solo cierra la ventana; ese producto se pierde". Expected: the dialog closes and the product starts the next cart.
- S5 (reproduced): "Escanea dos productos seguidos con red lenta (60 ms): El segundo se pierde, porque el campo se bloquea durante la consulta". Expected: both are added, in scan order.
- S6 (reproduced): "Escanea sin internet: El campo queda bloqueado sin aviso y el producto entra solo al volver la red". Expected: an immediate error naming the code; the field stays usable; nothing is added later by itself. A request that hangs on a dead Wi-Fi ends the same way after a bounded wait.
- S7 (transfers): "con sedes y una línea ya cargadas, escanear en "Buscar producto" despacha la transferencia". Expected: Enter in any input of the new-transfer form never dispatches; only the "Despachar transferencia" button does.
- S8 (user): "Sumaría una prueba por cada falla" (approved: "Si arranca por la 1").

Stage 2, guided flow. The user was offered "sonido, `3*código` y cobro por teclado" and answered the open question (S12):

- S9 (sound): a reader scan that adds a product sounds different from one that was refused, so the cashier does not have to look at the screen.
- S10 (`3*código`): "Cantidad rápida (`3*código`)". Typing `3*` and scanning, or typing `3*code` and Enter, adds 3 units at once.
- S11 (keyboard payment): scan, charge and confirm without the mouse, and the next scan starts the next sale (S4).
- S12 (user): "Sube la rama y aun no abras el Pr, se subira uno solo para lo del lectos. Y sobre la etapa 2, no creo que use un celular para escanear por ahora y no escaneo pesos tampoco por ahora". No camera, no scale barcodes, no decimal quantities.

Pending items, added at the user's request (S16):

- S13: "Un código de barras igual al SKU de otro producto puede traer el equivocado." Expected: a code always answers with the product that carries it as barcode; the SKU only answers when no barcode matches.
- S14: "En órdenes de compra, Enter puede agregar un producto de la búsqueda anterior." Expected: Enter only adds a result of the text on screen, and a scan adds the scanned product.
- S15: "La importación puede dañar códigos con ceros iniciales o en formato `7.70E+12`." Expected: zeros the file still shows are kept, and a code the spreadsheet already destroyed is reported, never stored.
- S16 (user): "Si, suma los pendientes".

Design decided by the parent:

- D1. New hook `frontend/src/hooks/useBarcodeScanner.ts`: one `window` `keydown` listener in the capture phase. A burst is a run of single printable characters, 50 ms apart on average and never more than 100 ms (`event.timeStamp`); a stall of up to 250 ms keeps the code whole and restarts the pace, without Ctrl/Alt/Meta, key repeat or IME composition; `Shift` neither adds nor breaks. Enter at the same pace, with at least 4 characters and no whitespace, makes it a scan. Characters are never blocked, so human typing is never touched.
- D2. On a scan: `preventDefault` + `stopPropagation` on that Enter; if the burst started in an `input`/`textarea`, restore the value it had before the first character (native value setter + bubbling `input` event, so React sees it); then call `onScan(code)`.
- D3. A burst inside an open dialog (`target.closest('[role="dialog"]')`) is left alone unless the page says the dialog is its own. The customer dialog and dialogs that are not the POS page's (command palette, alerts) stay native: scanning an ID card or searching there is legitimate.
- D4. POS policy: receipt dialog open → close it and take the scan. Payment, discount, paused sales or finance confirmation open → swallow the scan and `toast.warning`. Mobile cart drawer open → take the scan.
- D5. Scans go to a FIFO queue drained one lookup at a time. The scan field is never disabled by a pending lookup (only by the dialogs, as today). It is cleared when a compact code is taken, not when the answer arrives, so the next scan never mixes with it. Free text plus Enter by hand (with spaces) keeps today's behaviour: no match leaves the text and the filtered grid.
- D6. Checks run against `cartRef.current`, not a render's `cart`. `addToCart` returns whether the cart changed; the success message shows only when it did. A cart locked by a checkout says the product was not added.
- D7. Leaving the workspace (unmount, scope change) drops the queue and ignores a late answer (`scopeIsCurrent`).
- D8. Inline feedback keeps today's exact texts. A refused scan (not found, no stock, max stock, locked, network) that came from the reader also raises a toast with the code or product, because the next scan of the queue overwrites the inline line.
- D9. Focus returns to the scan field when the scan is taken, only where `shouldAutoFocusTextInput()` allows it (never opens a phone keyboard), and never later when the answer arrives.
- D10. `useQuickSearchProduct`: `networkMode: "always"` and an 8 s request timeout. Only this lookup; the global client does not change.

- D11. While a scan is still being looked up, "Finalizar venta", "Financiar" and "Pausar" answer with an info toast and do nothing: the product would otherwise be left out of the sale and land in the next cart. A cart locked by a checkout refuses a scan before looking it up.

- D12 (S9). `frontend/src/lib/scan-sound.ts`, built like `lib/haptics.ts`: fire and forget, never throws, no audio files. One lazily created Web Audio context, resumed when suspended. `added`: one short high beep. `refused`: two low beeps. Only for scans that came from the reader, including the ones refused by an open dialog or a locked cart; codes typed by hand stay silent.
- D13 (S10). The multiplier is `^[1-9]\d{0,3}\*`. A reader scan uses the one waiting in the search field (whatever has the focus), and the code the reader sent is taken literally. A hand-typed entry splits its own. The field is cleared when the scan is taken, as today, so a multiplier serves one scan. The grid search ignores the multiplier, so `3*` does not empty the grid and `3*arroz` filters by "arroz".
- D14 (S10). All or nothing: when fewer units are available than asked, counting the ones already in the cart, nothing is added and the refusal says how many are left: `Solo quedan {n} de {producto}. No se agregó.` ("Solo queda 1"). The existing "no tiene stock" and "stock máximo" texts still answer when nothing is left. Success with more than one: `{n} × {producto} agregados al carrito.`; with one, today's text.
- D15 (S11). `F2` does what "Finalizar venta" does, with the same disabled conditions, and nothing while any dialog is open. `F9` does what "Confirmar pago" does inside the payment dialog, with the same disabled conditions. Two keys on purpose: a double press must not charge a card sale. `event.repeat` is ignored. Enter never confirms: a reader too slow to be recognised would charge with a barcode as the amount.
- D16. The keys show on their buttons as an `aria-hidden` `<kbd>` (style of `AppHeader`) from `lg` up, with `aria-keyshortcuts`, so accessible names do not change. A muted line under the search field from `lg` up says `Escribe 3* antes de escanear para agregar 3 unidades.` It is not a live region.

- D17 (S13). `ProductsService.quickSearch` keeps one query with the same scope (`organizationId`, `active`, barcode or SKU, case-insensitive) but reads every candidate and picks in order: exact barcode, barcode ignoring case, exact SKU, SKU ignoring case. Prisma's insensitive `equals` may be an `ILIKE`: check on the real PostgreSQL whether `_` and `%` act as wildcards, and if they do, they must match literally.
- D18 (S14). In `PurchaseOrderItemEditor`, Enter adds nothing while the list on screen answers another text (`isPlaceholderData`); the list stays open. With fresh results and the highlight untouched, an exact barcode or SKU match wins over the first of the list.
- D19 (S14). The editor uses `useBarcodeScanner`, so a scan works wherever the focus is in that screen and never types into a quantity or a cost. Scans are looked up one at a time, in order, with the products list request (`quick-search` refuses the Bodega role), and only an exact barcode, else exact SKU, is accepted. A product already in the order gets one more unit. Not found or failed: a toast that names the code. The focus does not move to the quantity after a scan. A dialog is the editor's only when it contains the editor.
- D20 (S15). Reading a cell of a SKU or barcode column (no other column changes): a number whose format is only zeros (`0000000000000`) is read with the zeros it shows. A leading apostrophe is dropped from a barcode. A barcode in scientific notation (`7.70E+12`, `7,70E+12`) is a row error on `barcode` that says how to fix it, in both importers and in the row retry: its digits are gone, so nothing is guessed. Zeros lost in a cell without that format cannot be detected. The template's barcode and SKU columns are text, so a spreadsheet does not damage them.

Out of scope: camera, scale barcodes, Tab terminator.

## Tasks

- [x] T1 (S1-S6, S8, D1-D10) scanner hook, queue and POS policy, with tests. Route: worker, D11 and the pace rule by the parent. Commit: 39bf6dda
- [x] T2 (S7, S8) new-transfer form ignores Enter, with test. Route: worker. Commit: d3943d34
- [x] T3 (S1-S5) E2E spec with real keystrokes and bug-rule entry. Route: worker writes, parent runs. Commit: the one that adds this file
- [x] T4 (S9, S10, D12-D14, D16) sound and quick quantity, with tests. Route: worker. Commit: 59f0dada (stalled reader) and the one that checks this box
- [x] T5 (S11, D15, D16) keyboard payment, with tests, and the keyboard-only sale in the E2E spec. Route: worker writes, parent runs the smoke. Commit: the one that checks this box
- [x] T6 (S13, D17) barcode before SKU. Route: worker. Commit: 0db999ff
- [x] T7 (S14, D18, D19) purchase-order search and scans. Route: worker. Commit: f8fe009a
- [x] T8 (S15, D20) codes in imports. Route: worker. Commit: 09f9032f

## Log

- L1 (user): "Quiero que bajes cambios para que estes actualizado y de paso revises todo lo que es lector de barras, ventas de produtos con un flujo mas guiado a codigos de barras y lector de barras. Quiero saber que todo ese tema esta bien cubierto para el pos."
- L2: audit on 39cf2b5d. S1-S6 reproduced with throwaway component tests; the S7 submit reproduced in Chromium with an equivalent form, not the real screen.
- L3 (user, on the proposal to fix failures 1 to 6 and transfers first): "Si arranca por la 1"
- L4 (evidence, worker): 20 of 23 page tests RED before the fix; S7 RED ("expected true to be false"). The hook and `useProducts` tests were not observed RED.
- L5 (parent review of the diff): a scan still pending when the cashier charged could reach the next customer's cart. Reproduced RED for "Finalizar venta" and "Pausar", then fixed (D11).
- L6 (evidence): first smoke run, 8 passed and 2 failed (S2, S3). Measured cause: `keyboard.type` waits for each key to be handled, so gaps reached 53-73 ms. The spec now sends the keys as hardware does and passes. Gaps still reached 43 ms from a 5 ms source, so D1 moved from "50 ms per gap" to "50 ms on average, 100 ms at most" (hook test RED, then GREEN).
- L7 (evidence): full frontend suite 3221 of 3223. One failure was a wrong setup in a new test (financing needs a customer), fixed; the other, `tasks/page.evidence.test.tsx`, timed out under parallel load and passes alone (8/8).
- L8 (evidence): 291 focused frontend tests, `tsc` and lint pass; full smoke 10 of 10 on the final code. The full frontend suite was not repeated after L7. No physical reader was used.
- L9: slices. T2 (76 lines), T1 (about 310 lines of code plus its tests) and T3 are separate commits. Follow-ups: the items listed out of scope.
- L10 (user): "Sube la rama y aun no abras el Pr, se subira uno solo para lo del lectos. Y sobre la etapa 2, no creo que use un celular para escanear por ahora y no escaneo pesos tampoco por ahora". Branch pushed at d0ae01a3; T4 and T5 opened.
- L11 (evidence): an existing test failed under load because a burst with a gap over 100 ms was read as its tail only (`34567890` for `7701234567890`). Reproduced 2 in 12 with the CPU busy; stage 1 introduced it. Fixed in the hook (RED, then GREEN).
- L12 (parent review of stage 2): a waiting `3*` survived a financed sale and would have multiplied the next customer's first scan. RED, then fixed. "Solo queda 1" in the singular.
- L13 (evidence): final code, full smoke 11 of 11, including a cash sale without the mouse; `tsc` and lint pass. Full frontend suite 3274 of 3275: the failure was a scan typed on the real clock in `page.behavior.test.tsx`, cut by a pause over 250 ms. That file now sets the pace of its keys.
- L14: layout seen in Chromium at 1440, 1024 and 390 px. Not verified: the sound by ear, a physical reader.
- L15 (user, on the proposal to add the three pending items to the same PR): "Si, suma los pendientes". While reading for T7: adding a product moves the focus to its quantity, which has no maximum, so the next scan would be typed there (D19).
- L16 (parent review of T6-T8): a spreadsheet that reopens `7.70E+12` saves the number 7700000000000 in scientific format; it is now read as damaged when it holds no more digits than it shows. A scan over a cost with cents rounded it; it keeps them. Both RED, then fixed. `INVALID_BARCODE` has its label.
- L17: `_`, `%` and `\` were wildcards in the scanner lookup on the real PostgreSQL (`A_1` also found `AB1`); escaped. The products list and the category lookup of the imports may have the same problem and were not checked.
- L18 (known limits): saving a purchase order while a scan is still being looked up leaves it out; zeros lost in a cell without a zero format cannot be detected.
- L19 (evidence): backend 5947 passed (214 skipped, they need their own database), frontend 3300 of 3300, smoke 11 of 11, lint and types clean. After that run, the cell formats were limited to SKU and barcode columns: a document stored as `12345` must not come back as `0012345`. Imports re-run: 199 of 199.
