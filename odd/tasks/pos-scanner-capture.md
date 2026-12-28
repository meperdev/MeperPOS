# Feature: pos-scanner-capture

Make the POS catch a barcode reader wherever the focus is, without losing or misplacing a scan.
Branch `fix/pos-scanner-capture` from `origin/master` 39cf2b5d. Push and PR only when the user asks.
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

Design decided by the parent:

- D1. New hook `frontend/src/hooks/useBarcodeScanner.ts`: one `window` `keydown` listener in the capture phase. A burst is a run of single printable characters, 50 ms apart on average and never more than 100 ms (`event.timeStamp`), without Ctrl/Alt/Meta, key repeat or IME composition; `Shift` neither adds nor breaks. Enter at the same pace, with at least 4 characters and no whitespace, makes it a scan. Characters are never blocked, so human typing is never touched.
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

Out of scope: sounds, `3*code`, payment hotkeys, camera, scale barcodes, Tab terminator, purchase-order search, barcode/SKU ambiguity, imports.

## Tasks

- [x] T1 (S1-S6, S8, D1-D10) scanner hook, queue and POS policy, with tests. Route: worker, D11 and the pace rule by the parent. Commit: 39bf6dda
- [x] T2 (S7, S8) new-transfer form ignores Enter, with test. Route: worker. Commit: d3943d34
- [x] T3 (S1-S5) E2E spec with real keystrokes and bug-rule entry. Route: worker writes, parent runs. Commit: the one that adds this file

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
