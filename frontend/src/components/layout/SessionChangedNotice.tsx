"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { hasSessionChanged, subscribeSessionChange } from "@/lib/session";

/**
 * Blocks the tab once another person signed in on this browser (S52). What was
 * being written stays on screen behind it, and the only way on is a full load,
 * which adopts the current session without signing anybody out.
 *
 * A native modal dialog rather than `Modal`: it has to sit above whatever is
 * open, sheets and portals included, and make all of it inert. A second focus
 * trap on top of a sheet's would fight it for the focus.
 */
export function SessionChangedNotice() {
  const changed = useSyncExternalStore(
    subscribeSessionChange,
    hasSessionChanged,
    () => false
  );
  return changed ? <Notice /> : null;
}

function Notice() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // The page behind keeps its shortcuts and its Escape to close a form.
    const holdKeys = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Escape") event.preventDefault();
    };
    dialog.addEventListener("keydown", holdKeys);
    // A back gesture asks to close it without a key, and some browsers insist:
    // without it the tab would have no way on.
    const refuse = (event: Event) => event.preventDefault();
    const reopen = () => dialog.showModal();
    dialog.addEventListener("cancel", refuse);
    dialog.addEventListener("close", reopen);
    dialog.showModal();
    buttonRef.current?.focus();
    return () => {
      dialog.removeEventListener("keydown", holdKeys);
      dialog.removeEventListener("cancel", refuse);
      dialog.removeEventListener("close", reopen);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-border bg-card p-6 text-foreground shadow-lg shadow-black/10 backdrop:bg-black/40 dark:backdrop:bg-black/60"
    >
      <h2 id={titleId} className="text-base font-semibold text-balance">
        Otra persona inició sesión en este navegador
      </h2>
      <p id={textId} className="mt-2 text-sm text-muted-foreground">
        Lo que estabas haciendo aquí ya no se puede guardar. Si necesitas algo de
        lo que escribiste, anótalo antes de continuar. Si acababas de cobrar,
        mira en Ventas si la venta quedó registrada antes de cobrarla otra vez.
      </p>
      <div className="mt-5 flex justify-end">
        <Button ref={buttonRef} onClick={() => window.location.reload()}>
          Continuar
        </Button>
      </div>
    </dialog>
  );
}
